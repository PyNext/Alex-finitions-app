'use strict';

const {createHash}=require('node:crypto');
const {listOctopus,downloadOctopus} = require('./octopus-direct');
const {remainingLines,toUnits,display,partCents}=require('./purchase-line-allocation');
const {readInvoice} = require('./octopus-ubl');
const {references,suggestFromReferences} = require('./purchase-chantier-match');
const {classify,invoiceIdentity} = require('./octopus-purchases');
const {vatQuarter} = require('./dashboard');
const {todayISO} = require('./format');
const PAGE='/achats-peppol';
const safeRoute=handler=>(req,res,next)=>Promise.resolve().then(()=>handler(req,res)).catch(next);
const fileId=raw=>/^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : null;

function fileLabel(name) {
  const match=String(name).match(/^\d{8}_(?:Invoice|CreditNote)_([^_]{5,32})_([^._@]{2,45})/i);
  if(match) return match[2].replace(/-/g,' ');
  const stem=String(name).replace(/\.[a-z0-9]{2,5}$/i,'');
  return stem.length>34 ? stem.slice(0,32)+'…' : stem;
}
function signedInput(raw) {
  if(typeof raw!=='string') return null;
  const normalized=raw.trim().replace(',','.');
  return /^\d{1,9}(?:\.\d{1,2})?$/.test(normalized) ? normalized : null;
}
function cents(raw) {
  const value=signedInput(raw);
  if(value===null) return null;
  const [whole,fraction='']=value.split('.');
  return Number(whole)*100+Number(fraction.padEnd(2,'0'));
}
function selectableLines(document,invoice) {
  if(!document?.lines?.length || document.lineCount!==document.lines.length || document.currency!=='EUR') return null;
  const lines=document.lines.map((l,i)=>({id:i,label:l.name||l.description||'Article '+(i+1),description:l.description,quantity:l.quantity,amount:cents(l.net?.replace(/(\.\d{2})0+$/,'$1'))}));
  if(lines.some(l=>!l.amount) || lines.reduce((sum,l)=>sum+l.amount,0)!==invoice.ht) return null;
  return {lines,digest:createHash('sha256').update(JSON.stringify(lines)).digest('hex')};
}
function sameSite(req) {
  const origin=req.get('origin'), site=req.get('sec-fetch-site');
  if(site==='cross-site') return false;
  if(site==='same-origin') return true;
  if(!origin || origin==='null') return false;
  try {return new URL(origin).host===req.get('host');} catch {return false;}
}
function installPurchaseFiles(app,{config,store,render,redirect,fetchImpl=fetch,now=todayISO,pdfJsPath='',projects=()=>[]}) {
  const original=async (company,credentials,file) => {
    const saved=store.sync(company);
    if(!credentials||!saved) return {status:'not-connected'};
    try {
      const session=await listOctopus({fetchImpl,...credentials,expectedDossier:saved.dossier,connectOnly:true});
      if(session.status!=='direct-verified') return {status:'not-connected'};
      return await downloadOctopus({fetchImpl,dossier:session.dossier,dossierToken:session.dossierToken,file,purchaseMode:true});
    } catch {return {status:'preview-unavailable'};}
  };
  const errorPage=(req,res,status)=>res.status(status).type('text').send(status===404?'Document Peppol introuvable.':'Original indisponible. Retrouve-le dans le portail Octopus.');
  function renderFile(req,res,data,status=200) {
    res.set('Cache-Control','no-store');
    return render(req,res.status(status),'octopus-purchase-file',{title:'Facture Peppol',error:'',originalAvailable:false,
      canCorrect:false,proposalProject:null,values:null,refs:[],pdfHref:'',pdfJsPath,...data});
  }
  function linkedDocument(bytes,company,invoice) {
    const doc=bytes && readInvoice(bytes,{purchaseMode:true,details:true});
    if(!doc || invoiceIdentity(doc)!==invoice.identity) return null;
    const state=classify(doc,company,true);
    return ((state.state==='imported' && state.direction===invoice.direction) || (invoice.corrected && state.state==='totals')) ? doc : null;
  }
  const route=PAGE+'/factures/:id';
  const locateInvoice=req=>{
    const configResult=config(), key=fileId(req.params.id);
    return {...configResult,invoice:key&&store.invoice(configResult.company,key)};
  };
  const projectRoute='/chantiers/:chantier/achats-peppol/:id';
  function proposalFor(req,invoice) {
    const id=fileId(req.params.chantier);
    if(!id || !invoice || invoice.direction!=='purchase' || invoice.credit || invoice.day>now()
      || invoice.project_ignored || store.existingProject(invoice)) return null;
    const active=projects().filter(p=>!p.archived);
    const matches=suggestFromReferences(references(invoice.job_refs),active);
    return matches.some(m=>m.id===id && m.score===matches[0].score) ? active.find(p=>p.id===id) : null;
  }
  async function showInvoice(req,res,notice='',status=200,fetchDocument=true) {
    const {company,credentials,invoice}=locateInvoice(req);
    if(!invoice) return errorPage(req,res,404);
    const proposalProject=proposalFor(req,invoice);
    const allocations=store.allocations(company,invoice.id);
    if(req.params.chantier && (!proposalProject || allocations.length)) {
      const id=fileId(req.params.chantier);
      return id ? redirect(req,res,'/chantiers/'+id+'?achat=indisponible#depenses') : errorPage(req,res,404);
    }
    const file=invoice.file_id&&store.file(company,invoice.file_id);
    const got=fetchDocument&&file&&await original(company,credentials,file);
    const document=linkedDocument(got?.bytes,company,invoice);
    if(document && invoice.job_refs===null) store.rememberRefs(company,invoice.id,document);
    const refs=document?.jobRefs||references(invoice.job_refs);
    const candidates=invoice.direction==='purchase'&&!invoice.credit ? projects() : [];
    const existingProject=candidates.length ? store.existingProject(invoice) : null;
    const remaining=invoice.ht-allocations.reduce((sum,l)=>sum+l.amount,0);
    const linePicker=selectableLines(document,invoice);
    const matches=allocations.length || invoice.project_ignored || existingProject ? [] : suggestFromReferences(refs,candidates);
    const checkedLines=req.method==='POST' && req.body.mode==='lines'
      ? new Set(req.body.digest===linePicker?.digest ? [req.body.line].flat() : []) : null;
    const qtyInput=checkedLines && req.body.digest===linePicker?.digest ? req.body : {};
    const availableLines=remainingLines(linePicker,allocations);
    return renderFile(req,res,{invoice,document,refs,matches,allocations,remaining,linePicker,proposalProject,checkedLines,qtyInput,availableLines,display,partCents,toUnits,splitSaved:req.query.reparti==='1',existingProject,candidates,notice,fileId:invoice.file_id,sourceName:invoice.supplier,
      back:vatQuarter(invoice.day).from,category:invoice.credit?'avoirs':invoice.direction==='sale'?'ventes':'achats',
      pdfHref:document?.pdf ? PAGE+'/factures/'+invoice.id+'/pdf' : '',pdfJsPath,originalAvailable:Boolean(invoice.file_id)},status);
  }
  app.get(route,safeRoute((req,res)=>showInvoice(req,res)));
  app.get(projectRoute,safeRoute((req,res)=>showInvoice(req,res)));
  app.post([route+'/chantier',projectRoute],safeRoute(async(req,res)=>{
    if(!sameSite(req)) return res.sendStatus(403);
    const {company,credentials,invoice}=locateInvoice(req);
    const inProject=Boolean(req.params.chantier);
    const proposalProject=inProject ? proposalFor(req,invoice) : null;
    const project=inProject ? proposalProject?.id : fileId(req.body?.project);
    if(!invoice || invoice.credit || invoice.direction!=='purchase') return errorPage(req,res,404);
    if(!inProject && ['ignore','restore'].includes(req.body?.action) && !invoice.project_id) {
      store.ignoreProject(company,invoice.id,req.body.action==='ignore');
      return redirect(req,res,PAGE+'/factures/'+invoice.id+'#chantier-peppol');
    }
    if(!inProject && req.body?.action==='detach' && project && store.allocations(company,invoice.id).some(l=>l.project_id===project)) {
      store.detachProject(company,invoice.id,project);
      return redirect(req,res,PAGE+'/factures/'+invoice.id+'#chantier-peppol');
    }
    if(inProject && !project) return showInvoice(req,res,'Cette proposition n’est plus disponible.',409,false);
    if(req.body?.action!=='attach'||!project||!projects().some(p=>p.id===project)) return res.sendStatus(400);
    const mode=req.body.mode||'full';
    let split=null;
    if(mode==='amount') {
      split={amount:cents(req.body.amount)};
    } else if(mode==='lines') {
      const file=invoice.file_id&&store.file(company,invoice.file_id);
      const got=file&&await original(company,credentials,file);
      const picker=selectableLines(linkedDocument(got?.bytes,company,invoice),invoice);
      const requested=[req.body.line].flat();
      if(!picker || req.body.digest!==picker.digest || !requested.length || requested.length>100
        || requested.some(x=>typeof x!=='string'||!/^(0|[1-9]\d?)$/.test(x)||!picker.lines[Number(x)])
        || new Set(requested).size!==requested.length)
        return showInvoice(req,res,'Vérifie les articles : choisis au moins une ligne de la facture actuelle.',409);
      const ids=requested.map(Number).sort((a,b)=>a-b);
      const quantities=ids.map(id=>{
        const line=picker.lines[id];
        const total=toUnits(line.quantity);
        const field=req.body['qty_'+id];
        return [id,total && field!==undefined ? toUnits(field) : total];
      });
      if(quantities.some(([id,units])=>{
        const max=toUnits(picker.lines[id].quantity);
        return max && (units===null || units>max);
      })) return showInvoice(req,res,'Vérifie les quantités : elles doivent être positives et ne pas dépasser la quantité disponible.',409);
      const whole=inProject && ids.length===picker.lines.length && quantities.every(([id,units])=>units===toUnits(picker.lines[id].quantity));
      if(!whole) split={picker,quantities};
    } else if(mode!=='full') return res.sendStatus(400);
    const state=store.attachProject(company,invoice.id,project,split,inProject);
    if(state==='ok') {
      if(inProject) return redirect(req,res,'/chantiers/'+project+'?achat=ajoute#depenses');
      if(split) return redirect(req,res,PAGE+'/factures/'+invoice.id+'?reparti=1#chantier-peppol');
      const period={...vatQuarter(invoice.day),today:now()};
      const pending=store.projectProposals(company,period,projects()).length>0;
      return redirect(req,res,PAGE+'?trimestre='+period.from+'&type=achats'+(pending?'&chantiers=1':'')+'&rattache=1');
    }
    return showInvoice(req,res,state==='duplicate'?'Cette facture existe déjà dans les dépenses d’un chantier. Aucun doublon ajouté.'
      :state==='amount'?'Saisis un montant HTVA positif qui ne dépasse pas le montant encore disponible.'
      :state==='lines'?'Quantité disponible dépassée, facture modifiée ou répartition incompatible. Vérifie les articles et le solde.'
      :'Cette facture est déjà liée à un chantier ou le chantier a changé.',409);
  }));
  const replyPdf=(res,pdf)=>res.set({
    'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="facture.pdf"',
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'",
  }).send(pdf);
  app.get(route+'/pdf',safeRoute(async(req,res)=>{
    const {company,credentials,invoice}=locateInvoice(req);
    const file=invoice?.file_id&&store.file(company,invoice.file_id);
    if(!file) return errorPage(req,res,404);
    const got=await original(company,credentials,file);
    const doc=linkedDocument(got.bytes,company,invoice);
    return doc?.pdf ? replyPdf(res,doc.pdf) : errorPage(req,res,404);
  }));
  const locate=(req)=>{
    const {company,credentials}=config(), key=fileId(req.params.id);
    return {company,credentials,file:key&&store.file(company,key)};
  };
  app.get(PAGE+'/documents/:id/original',safeRoute(async(req,res)=>{
    const {company,credentials,file}=locate(req);
    if(!file) return errorPage(req,res,404);
    const got=await original(company,credentials,file);
    if(!got.bytes) return errorPage(req,res,502);
    const filename=file.fileName.replace(/[^A-Za-z0-9._-]/g,'_').slice(-180)||'facture-peppol';
    res.set({'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+filename+'"',
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    return res.send(got.bytes);
  }));
  const detail=async (req,res)=>{
    const {company,credentials,file}=locate(req);
    if(!file || ['imported','outgoing','duplicate','retry'].includes(file.state)) return errorPage(req,res,404);
    const posted=req.method==='POST';
    if(posted&&!sameSite(req)) return res.sendStatus(403);
    const got=await original(company,credentials,file);
    const document=got.bytes && readInvoice(got.bytes,{purchaseMode:true,details:true});
    const canCorrect=Boolean(document && file.state==='totals' && classify(document,company).state==='totals' && document.date<=now());
    const base={back:vatQuarter(document?.date||file.fileDate).from,category:'achats',sourceName:fileLabel(file.fileName),
      document,fileId:file.id,issue:file.state,canCorrect,originalAvailable:Boolean(got.bytes),originalName:file.fileName,
      pdfHref:canCorrect && document?.pdf ? PAGE+'/documents/'+file.id+'/pdf' : '',pdfJsPath,
      ...(canCorrect ? {refs:document.jobRefs} : {}),
      values:document&&{ht:document.excludingTax,tax:document.tax,gross:document.includingTax}};
    if(!posted) return renderFile(req,res,base);
    if(!canCorrect) return renderFile(req,res,{...base,error:'Ce document ne peut pas être corrigé ici.'},409);
    const fields = {ht:signedInput(req.body?.ht),tax:signedInput(req.body?.tax),gross:signedInput(req.body?.gross)};
    const adjusted={...document,excludingTax:fields.ht,tax:fields.tax,includingTax:fields.gross};
    const values=classify(adjusted,company);
    if(values.state!=='imported') return renderFile(req,res,{...base,values:fields,
      error:'Renseigne HTVA, TVA et TVAC. Le total doit correspondre à HTVA + TVA.'},400);
    try {store.record(company,file,'imported',1,document,values,true);}
    catch(error) {
      if(!['ineligible','duplicate'].includes(error.message)) throw error;
      return renderFile(req,res,{...base,error:'Cette facture est déjà reprise ou a changé. Recharge la liste.'},409);
    }
    return redirect(req,res,PAGE+'?trimestre='+base.back);
  };
  app.get(PAGE+'/documents/:id/pdf',safeRoute(async(req,res)=>{
    const {company,credentials,file}=locate(req);
    if(!file || file.state!=='totals') return errorPage(req,res,404);
    const got=await original(company,credentials,file);
    const doc=got.bytes&&readInvoice(got.bytes,{purchaseMode:true,details:true});
    return doc?.pdf && doc.date<=now() && classify(doc,company).state==='totals' ? replyPdf(res,doc.pdf) : errorPage(req,res,404);
  }));
  app.get(PAGE+'/documents/:id',safeRoute(detail));
  app.post(PAGE+'/documents/:id',safeRoute(detail));
}
module.exports={fileLabel,installPurchaseFiles};
