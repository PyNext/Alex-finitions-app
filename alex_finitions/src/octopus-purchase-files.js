'use strict';

const {listOctopus,downloadOctopus} = require('./octopus-direct');
const {readInvoice} = require('./octopus-ubl');
const {classify} = require('./octopus-purchases');
const {vatQuarter} = require('./dashboard');
const {todayISO} = require('./format');
const PAGE='/achats-peppol';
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
  if(!origin || origin==='null') return site==='same-origin';
  try {return new URL(origin).host===req.get('host');} catch {return false;}
}
function installPurchaseFiles(app,{config,store,render,redirect,fetchImpl=fetch,now=todayISO}) {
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
      canCorrect:false,values:null,...data});
  }
  app.get(PAGE+'/factures/:id',(req,res)=>{
    const key=fileId(req.params.id), {company}=config(), invoice=key&&store.invoice(company,key);
    if(!invoice) return errorPage(req,res,404);
    return renderFile(req,res,{invoice,fileId:invoice.file_id,sourceName:invoice.supplier,
      back:vatQuarter(invoice.day).from,category:invoice.credit?'avoirs':invoice.direction==='sale'?'ventes':'achats',originalAvailable:Boolean(invoice.file_id)});
  });
  const locate=(req)=>{
    const {company,credentials}=config(), key=fileId(req.params.id);
    return {company,credentials,file:key&&store.file(company,key)};
  };
  app.get(PAGE+'/documents/:id/original',async(req,res)=>{
    const {company,credentials,file}=locate(req);
    if(!file) return errorPage(req,res,404);
    const got=await original(company,credentials,file);
    if(!got.bytes) return errorPage(req,res,502);
    const filename=file.fileName.replace(/[^A-Za-z0-9._-]/g,'_').slice(-180)||'facture-peppol';
    res.set({'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+filename+'"',
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    return res.send(got.bytes);
  });
  const detail=async (req,res)=>{
    const {company,credentials,file}=locate(req);
    if(!file || ['imported','outgoing','duplicate','retry'].includes(file.state)) return errorPage(req,res,404);
    const posted=req.method==='POST';
    if(posted&&!sameSite(req)) return res.sendStatus(403);
    const got=await original(company,credentials,file);
    const document=got.bytes && readInvoice(got.bytes,{purchaseMode:true});
    const canCorrect=Boolean(document && file.state==='totals' && classify(document,company).state==='totals' && document.date<=now());
    const base={back:vatQuarter(document?.date||file.fileDate).from,category:'achats',sourceName:fileLabel(file.fileName),
      document,fileId:file.id,issue:file.state,canCorrect,originalAvailable:Boolean(got.bytes),originalName:file.fileName,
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
  app.get(PAGE+'/documents/:id',detail);
  app.post(PAGE+'/documents/:id',detail);
}
module.exports={fileLabel,installPurchaseFiles};
