'use strict';

const {listOctopus,downloadOctopus} = require('./octopus-direct');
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
      canCorrect:false,values:null,refs:[],pdfHref:'',pdfJsPath,...data});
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
  async function showInvoice(req,res,notice='',status=200,fetchDocument=true) {
    const {company,credentials,invoice}=locateInvoice(req);
    if(!invoice) return errorPage(req,res,404);
    const file=invoice.file_id&&store.file(company,invoice.file_id);
    const got=fetchDocument&&file&&await original(company,credentials,file);
    const document=linkedDocument(got?.bytes,company,invoice);
    if(document && invoice.job_refs===null) store.rememberRefs(company,invoice.id,document);
    const refs=document?.jobRefs||references(invoice.job_refs);
    const candidates=invoice.direction==='purchase'&&!invoice.credit ? projects() : [];
    const existingProject=candidates.length ? store.existingProject(invoice) : null;
    const matches=invoice.project_ignored || existingProject ? [] : suggestFromReferences(refs,candidates);
    const assigned=candidates.find(p=>p.id===invoice.project_id);
    return renderFile(req,res,{invoice,document,refs,matches,assigned,existingProject,candidates,notice,fileId:invoice.file_id,sourceName:invoice.supplier,
      back:vatQuarter(invoice.day).from,category:invoice.credit?'avoirs':invoice.direction==='sale'?'ventes':'achats',
      pdfHref:document?.pdf ? PAGE+'/factures/'+invoice.id+'/pdf' : '',pdfJsPath,originalAvailable:Boolean(invoice.file_id)},status);
  }
  app.get(route,safeRoute((req,res)=>showInvoice(req,res)));
  app.post(route+'/chantier',safeRoute((req,res)=>{
    if(!sameSite(req)) return res.sendStatus(403);
    const {company,invoice}=locateInvoice(req), project=fileId(req.body?.project);
    if(!invoice || invoice.credit || invoice.direction!=='purchase') return errorPage(req,res,404);
    if(['ignore','restore'].includes(req.body?.action) && !invoice.project_id) {
      store.ignoreProject(company,invoice.id,req.body.action==='ignore');
      return redirect(req,res,PAGE+'/factures/'+invoice.id+'#chantier-peppol');
    }
    if(req.body?.action==='detach' && project && project===invoice.project_id) {
      store.detachProject(company,invoice.id,project);
      return redirect(req,res,PAGE+'/factures/'+invoice.id+'#chantier-peppol');
    }
    if(req.body?.action!=='attach'||!project||!projects().some(p=>p.id===project)) return res.sendStatus(400);
    const state=store.attachProject(company,invoice.id,project);
    if(state==='ok') {
      const period={...vatQuarter(invoice.day),today:now()};
      const pending=store.projectProposals(company,period,projects()).length>0;
      return redirect(req,res,PAGE+'?trimestre='+period.from+'&type=achats'+(pending?'&chantiers=1':'')+'&rattache=1');
    }
    return showInvoice(req,res,state==='duplicate'?'Cette facture existe déjà dans les dépenses d’un chantier. Aucun doublon ajouté.'
      :'Cette facture est déjà liée à un chantier ou le chantier a changé.',409,false);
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
