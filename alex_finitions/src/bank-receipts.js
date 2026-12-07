'use strict';

const multer=require('multer');
const {createHash}=require('node:crypto');

const receiptUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:2*1024*1024,files:1,fields:3,fieldSize:2048,parts:5}}).single('document');
const pageSize=50;

function findMime(bytes) {
  if(!bytes||bytes.length<12) return '';
  if(bytes.subarray(0,5).toString('ascii')==='%PDF-') return 'application/pdf';
  if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png';
  if(bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))&&bytes.at(-2)===255&&bytes.at(-1)===217) return 'image/jpeg';
  return '';
}

function installBankReceiptRoutes(app,{credits,db,render,redirect,octopusDeposit,bankOctopus}) {
  const root='/banque/encaissements';
  function purchaseId(raw) { return /^[1-9]\d{0,14}$/.test(String(raw)) ? Number(raw) : 0; }
  function notFound(res) { return res.status(404).send('Entrée bancaire introuvable.'); }
  function detail(req,res,error='',status=200) {
    const row=credits.bankDetail(purchaseId(req.params.id));
    if(!row) return notFound(res);
    const options=!row.invoice_id&&!row.category ? credits.suggestions(row,db.listInvoices()) : [];
    const exact=options.filter(i=>i.match);
    const selected=purchaseId(req.query.facture);
    const choice=(selected?options.find(i=>i.id===selected):null)||(exact.length===1?exact[0]:null);
    const amount=choice?Math.min(row.cents,choice.due):0;
    const octopusLink=row.category==='remboursement' ? bankOctopus?.link(row.id) : null;
    const document=row.category==='remboursement'&&row.mime==='application/pdf'&&!octopusLink&&!row.invoice_id
      ? credits.document(row.id) : null;
    const depositState=octopusDeposit?.status(document);
    const depositDigest=depositState==='ready'?createHash('sha256').update(document.document).digest('hex'):'';
    return render(req,res.status(status),'bank-receipt',{octopusLink,depositState,depositDigest,
      title:'Entrée bancaire',row,options,choice,amount,categories:credits.categories,
      errors:error?[error]:[],saved:req.query.ok==='1',backUrl:root,
    });
  }
  app.get(root,(req,res)=>{
    const done=req.query.etat==='traite';
    const page=Math.min(10000,Math.max(1,purchaseId(req.query.page)||1));
    const rows=credits.bankList({offset:(page-1)*pageSize,done});
    const options=db.listInvoices();
    const refCounts=new Map();
    const open=options.filter(i=>i.status==='validee'&&i.number);
    // Exact references get a preview; the actual balance is rechecked on the detail page and on confirmation.
    const {invoiceBankHash}=require('./bank-references');
    for(const i of open) refCounts.set(invoiceBankHash(i.number),i);
    for(const row of rows) {
      const match=row.invoice_ref_hash ? refCounts.get(row.invoice_ref_hash) : null;
      if(match&&match.date<=row.day&&!row.invoice_id&&!row.category) row.suggestion=match.number;
    }
    return render(req,res,'bank-receipts',{title:'Paiements clients à rapprocher',rows:rows.slice(0,pageSize),hasNext:rows.length>pageSize,done,page,
      backUrl:'/banque',categories:credits.categories,errors:[],receiptCount:credits.bankCount()});
  });
  app.get(root+'/:id',(req,res)=>detail(req,res));
  app.post(root+'/:id/lier',(req,res)=>{
    const id=purchaseId(req.params.id);
    const invoiceId=purchaseId(req.body.invoice_id);
    const expected=Number(req.body.expected_due);
    if(!invoiceId||!Number.isSafeInteger(expected)||expected<=0) return detail(req,res,'Choisis puis vérifie la facture avant de confirmer.',400);
    const result=credits.allocations(id,invoiceId,expected);
    if(result.missing) return notFound(res);
    if(result.error) return detail(req,res,result.error,400);
    return redirect(req,res,root+'/'+id+'?ok=1');
  });
  app.post(root+'/:id/delier',(req,res)=>{
    const id=purchaseId(req.params.id);
    if(req.body.confirm!=='oui') return detail(req,res,'Confirme la suppression du lien.',400);
    const result=credits.unlink(id);
    if(result.missing) return notFound(res);
    if(result.error) return detail(req,res,result.error,400);
    return redirect(req,res,root+'/'+id+'?ok=1');
  });
  app.post(root+'/:id/classer',(req,res)=>{
    receiptUpload(req,res,error=>{
      if(error) return detail(req,res,'Choisis un seul justificatif de 2 Mo maximum.',400);
      const bytes=req.file?.buffer;
      const mime=findMime(bytes);
      if(bytes&&!mime) return detail(req,res,'Formats acceptés : PDF, JPG et PNG.',400);
      const id=purchaseId(req.params.id);
      const result=credits.explain(id,{category:req.body.category,note:req.body.note||''},mime?{mime,bytes}:null);
      if(result.missing) return notFound(res);
      if(result.error) return detail(req,res,result.error,400);
      return redirect(req,res,root+'/'+id+'?ok=1');
    });
  });
  app.post(root+'/:id/deposer-octopus',(req,res,next)=>{
    const id=purchaseId(req.params.id), row=credits.bankDetail(id);
    if(!row) return notFound(res);
    if(row.invoice_id||row.category!=='remboursement'||bankOctopus?.link(id)||!octopusDeposit)
      return detail(req,res,'Le dépôt n’est pas disponible pour ce mouvement.',409);
    const document=credits.document(id);
    if(req.body?.confirmer==='oui'&&(!document||req.body.pdf_version!==createHash('sha256').update(document.document).digest('hex')))
      return detail(req,res,'Le justificatif a changé. Vérifie le PDF avant de confirmer.',409);
    return octopusDeposit.submitStored(req,res,document,id,{
      reply:({status,error})=>detail(req,res,error,status),
      success:()=>redirect(req,res,root+'/'+id),
    }).catch(next);
  });
  app.get(root+'/:id/justificatif',(req,res)=>{
    const id=purchaseId(req.params.id);
    const doc=credits.document(id);
    if(!doc) return notFound(res);
    const ext={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png'}[doc.mime];
    if(!ext) return notFound(res);
    res.set({'Content-Type':doc.mime,'Content-Disposition':`attachment; filename="justificatif-${id}.${ext}"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
    return res.send(Buffer.from(doc.document));
  });
}

module.exports={installBankReceiptRoutes};
