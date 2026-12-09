'use strict';

const multer=require('multer');
const {createHash,randomBytes}=require('node:crypto');
const {isValidISODate,todayISO}=require('./format');
const {listHistoricalSales,proposeHistoricalSales,historicalSaleKey}=require('./octopus-sales-bulk');
const {invoiceNumberKeys,invoiceBankHash}=require('./bank-references');

const receiptUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:2*1024*1024,files:1,fields:3,fieldSize:2048,parts:5}}).single('document');
const pageSize=50;

function findMime(bytes) {
  if(!bytes||bytes.length<12) return '';
  if(bytes.subarray(0,5).toString('ascii')==='%PDF-') return 'application/pdf';
  if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png';
  if(bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))&&bytes.at(-2)===255&&bytes.at(-1)===217) return 'image/jpeg';
  return '';
}

function installBankReceiptRoutes(app,{credits,db,render,redirect,octopusDeposit,bankOctopus,salesConfig=()=>null,salesRead=listHistoricalSales,now=Date.now}) {
  const root='/banque/encaissements';
  const previews=new Map(), manualPreviews=new Map(), journalCache=new Map();
  const manualSize=25;
  let manualReadKey='';
  let scanning=false,lastScan=0;
  const noCache=res=>res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  function sameSite(req) {
    const site=req.get('sec-fetch-site');
    if(site)return site==='same-origin';
    try{return new URL(req.get('origin')).host===req.get('host');}catch{return false;}
  }
  const credentialsScope=c=>c?String(c.expectedDossier):'';
  const review=(req,res,data={})=>render(req,noCache(res),'bank-sales-bulk',{
    title:'Rapprocher des ventes Octopus',scan:null,errors:[],saved:false,backUrl:root,...data,
  });
  const cleanPreviews=()=>{for(const [token,p] of previews)if(p.expire<=now())previews.delete(token);};
  app.get(root+'/ventes-octopus',(req,res)=>review(req,res,{available:Boolean(salesConfig())}));
  app.post(root+'/ventes-octopus',(req,res)=>{
    if(!sameSite(req)) return res.sendStatus(403);
    return scanSales(req,res);
  });
  async function scanSales(req,res) {
    const c=salesConfig();
    if(!c) return review(req,res.status(409),{available:false});
    const before=req.body?.before,year=Number(req.body?.year),journal=Number(req.body?.journal);
    const names=req.body?.names==='oui';
    const input={before,year,journal,names};
    if(!isValidISODate(before)||before>todayISO()||!/^\d{4}$/.test(req.body?.year)||year<2000||year>2100||!/^\d{1,4}$/.test(req.body?.journal)||journal<1)
      return review(req,res.status(400),{available:true,input,errors:['Renseigne l’exercice, le journal et une date de démarrage passée ou aujourd’hui.']});
    const rows=credits.historicalRows({includeUnreferenced:names});
    if(rows.length>2000) return review(req,res.status(409),{available:true,input,errors:['Plus de 2 000 entrées bancaires à comparer. Réduis le nombre d’entrées à traiter avant de lancer ce test.']});
    if(!rows.length)return review(req,res,{available:true,input,scan:{items:[],token:'',needsCsv:true}});
    if(scanning||manualReadKey||(lastScan&&now()-lastScan<30000)) return review(req,res.status(429),{available:true,input,errors:['Une recherche vient d’être lancée. Attends 30 secondes avant de recommencer.']});
    scanning=true;lastScan=now();
    try {
      const result=await salesRead({...c,year,journal,before,...(names?{includeUnreferenced:true}:{})});
      if(result.error) return review(req,res.status(502),{available:true,input,errors:[result.error]});
      const localNumbers=db.listInvoices().map(i=>i.number).filter(Boolean);
      const candidates=proposeHistoricalSales(rows,result.sales,localNumbers,credits.historicalKeys(),{names});
      cleanPreviews();
      if(previews.size>=20)previews.delete(previews.keys().next().value);
      const token=candidates.length?randomBytes(32).toString('hex'):'';
      const items=candidates.slice(0,50);
      if(token)previews.set(token,{items,expire:now()+5*60000,scope:credentialsScope(c)});
      return review(req,res,{available:true,input,scan:{items,token,needsCsv:false,limited:candidates.length>items.length}});
    } catch {
      return review(req,res.status(502),{available:true,input,errors:['La recherche des ventes a échoué. Aucun rapprochement n’a été enregistré.']});
    } finally {scanning=false;}
  }
  app.post(root+'/ventes-octopus/confirmer',(req,res)=>{
    if(!sameSite(req))return res.sendStatus(403);
    const token=typeof req.body?.batch==='string'?req.body.batch:'';
    cleanPreviews();
    const p=previews.get(token);
    const c=salesConfig();
    if(!p||p.scope!==credentialsScope(c)) return review(req,res.status(409),{available:Boolean(c),errors:['La proposition a expiré. Relance la recherche.']});
    const raw=[req.body?.selected].flat();
    const selected=new Set(raw.map(purchaseId));
    if(selected.has(0)||selected.size!==raw.length||!selected.size||[...selected].some(id=>!p.items.some(r=>r.bank.id===id)))
      return review(req,res.status(400),{available:true,scan:{items:p.items,token},errors:['Choisis au moins un rapprochement proposé.']});
    previews.delete(token);
    if(!credits.matchHistoricalSales(p.items.filter(row=>selected.has(row.bank.id))))
      return review(req,res.status(409),{available:true,errors:['Les données ont changé. Aucun lien du lot n’a été enregistré. Relance la recherche.']});
    return redirect(req,res,root+'?ventes_liees='+selected.size);
  });
  function renderManual(req,res,row,data={},status=200) {
    return render(req,noCache(res).status(status),'bank-sale-picker',{title:'Ventes Octopus',row,
      backUrl:req.query.depuis==='detail'?root+'/'+row.id:root,
      errors:[],saved:false,sales:[],token:'',hasNext:false,page:1,year:Number(row.day.slice(0,4)),journal:0,
      ...data,
    });
  }
  app.get(root+'/:id/ventes-octopus',async(req,res)=>{
    const row=credits.historicalRow(purchaseId(req.params.id));
    if(!row)return notFound(res);
    const defaultYear=row.day.slice(0,4), rawYear=req.query.year??defaultYear, rawJournal=req.query.journal??'';
    const year=purchaseId(rawYear),journal=purchaseId(rawJournal);
    const opts={year,journal};
    if(year<2000||year>2100||(rawJournal!==''&&!journal)||journal>9999)
      return renderManual(req,res,row,errorsFor({},'Indique un exercice et un journal de ventes valides.'),400);
    const c=salesConfig();
    if(!c) return renderManual(req,res,row,errorsFor(opts,'Batibot doit d’abord reconnaître ton dossier Octopus.'),409);
    const scope=credentialsScope(c), today=new Date(todayISO()+'T00:00:00Z');
    today.setUTCDate(today.getUTCDate()+1);
    const before=today.toISOString().slice(0,10),cacheKey=JSON.stringify([scope,year,journal,before]);
    try {
      let entry=journalCache.get(cacheKey);
      if(!entry||entry.expire<=now()) {
        if(manualReadKey||scanning)return renderManual(req,res,row,errorsFor(opts,'Une autre lecture Octopus est en cours. Réessaie dans un instant.'),429);
        manualReadKey=cacheKey;
        try{
          const result=await salesRead({...c,year,journal,before,includeUnreferenced:true,allJournals:!journal});
          if(result.error)return renderManual(req,res,row,errorsFor(opts,result.error),502);
          entry={sales:result.sales,expire:now()+5*60000};
          if(journalCache.size>=8)journalCache.delete(journalCache.keys().next().value);
          journalCache.set(cacheKey,entry);
        }finally{manualReadKey='';}
      }
      const localNumbers=db.listInvoices().map(i=>i.number).filter(Boolean);
      const local=new Set(localNumbers.flatMap(invoiceNumberKeys)),balances=credits.historicalBalances(),counts=new Map();
      for(const sale of entry.sales) {
        const key=historicalSaleKey(sale);
        counts.set(key,(counts.get(key)||0)+1);
      }
      const localPayment=Boolean(row.invoice_ref_hash&&localNumbers.some(n=>invoiceBankHash(n)===row.invoice_ref_hash));
      if(localPayment)return renderManual(req,res,row,errorsFor(opts,'Ce paiement référence déjà une facture Batibot. Rapproche-le depuis son détail.'),409);
      const seen=new Set();
      const candidates=entry.sales.flatMap(sale=>{
        const key=historicalSaleKey(sale);
        if(seen.has(key))return [];
        seen.add(key);
        const balance=balances.get(key),alreadyLinked=balance?.linked??0;
        const remaining=sale.cents-alreadyLinked;
        const balanceChanged=Boolean(balance&&(balance.total!==sale.cents||balance.max_total!==sale.cents||balance.day!==sale.day||balance.last_day!==sale.day));
        if(remaining<=0&&!balanceChanged)return [];
        let unavailable='';
        if(counts.get(key)!==1||balanceChanged) unavailable='Vente à vérifier';
        else if(sale.numberKeys.some(n=>local.has(n)))unavailable='Facture déjà dans Batibot';
        else if(sale.day>row.day)unavailable='Facture datée après le virement';
        else if(remaining<row.cents)unavailable='Montant restant inférieur au virement';
        return [{bank:row,sale,key,method:'manual',alreadyLinked,remaining,unavailable}];
      });
      candidates.sort((a,b)=>a.sale.cents-b.sale.cents||b.sale.day.localeCompare(a.sale.day)||a.sale.sequence-b.sale.sequence);
      const pageCount=Math.max(1,Math.ceil(candidates.length/manualSize));
      const page=Math.min(Math.max(1,purchaseId(req.query.page)),pageCount);
      const sales=candidates.slice((page-1)*manualSize,page*manualSize);
      const eligible=sales.filter(p=>!p.unavailable);
      for(const [key,p] of manualPreviews) if(p.expire<=now()) manualPreviews.delete(key);
      const token=eligible.length?randomBytes(32).toString('hex'):'';
      if(token){
        if(manualPreviews.size>=50)manualPreviews.delete(manualPreviews.keys().next().value);
        manualPreviews.set(token,{scope,items:eligible,bankId:row.id,expire:now()+5*60000});
      }
      return renderManual(req,res,row,{...opts,sales,page,pageCount,totalSales:candidates.length,token,hasNext:page<pageCount});
    } catch {
      return renderManual(req,res,row,errorsFor(opts,'Impossible de lire les ventes Octopus. Aucun lien n’a été créé.'),502);
    }
  });
  const errorsFor=(data,error)=>({...data,errors:[error]});
  app.post(root+'/:id/ventes-octopus/confirmer',(req,res)=>{
    if(!sameSite(req))return res.sendStatus(403);
    const id=purchaseId(req.params.id),row=credits.historicalRow(id);
    if(!row)return res.status(409).send('Ce paiement n’est plus disponible pour un rapprochement.');
    const token=typeof req.body?.batch==='string'?req.body.batch:'';
    const p=manualPreviews.get(token);
    const proposal=p?.items.find(i=>i.key===req.body?.vente);
    if(!p||p.bankId!==id||p.scope!==credentialsScope(salesConfig())||p.expire<=now()||!proposal)
      return renderManual(req,res,row,errorsFor({},'Choix invalide ou expiré. Rouvre la liste des ventes.'),409);
    manualPreviews.delete(token);
    if(!credits.matchHistoricalSales([proposal]))
      return renderManual(req,res,row,errorsFor({},'Le paiement ou la vente a changé. Aucun lien n’a été enregistré.'),409);
    return redirect(req,res,root+'?ventes_liees=1');
  });
  app.post(root+'/:id/annuler-vente-octopus',(req,res)=>{
    if(!sameSite(req)) return res.sendStatus(403);
    if(req.body?.confirm!=='oui')return res.sendStatus(400);
    if(!credits.unlinkHistoricalSale(purchaseId(req.params.id)))return notFound(res);
    return redirect(req,res,root+'/'+purchaseId(req.params.id)+'?ok=1');
  });
  function purchaseId(raw) { return /^[1-9]\d{0,14}$/.test(String(raw)) ? Number(raw) : 0; }
  function notFound(res) { return res.status(404).send('Entrée bancaire introuvable.'); }
  function detail(req,res,error='',status=200) {
    const row=credits.bankDetail(purchaseId(req.params.id));
    if(!row) return notFound(res);
    const options=!row.invoice_id&&!row.category&&!row.sale_journal ? credits.suggestions(row,db.listInvoices()) : [];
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
      saleBalance:row.sale_key?credits.historicalBalances(row.sale_key):null,
      title:'Entrée bancaire',row,options,choice,amount,categories:credits.categories,
      errors:error?[error]:[],saved:req.query.ok==='1',backUrl:root,salesAvailable:Boolean(salesConfig()),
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
    for(const i of open) refCounts.set(invoiceBankHash(i.number),i);
    for(const row of rows) {
      const match=row.invoice_ref_hash ? refCounts.get(row.invoice_ref_hash) : null;
      if(match&&match.date<=row.day&&!row.invoice_id&&!row.category&&!row.sale_journal) row.suggestion=match.number;
    }
    return render(req,res,'bank-receipts',{title:'Paiements clients à rapprocher',rows:rows.slice(0,pageSize),hasNext:rows.length>pageSize,done,page,
      backUrl:'/banque',categories:credits.categories,errors:[],receiptCount:credits.bankCount(),
      salesAvailable:Boolean(salesConfig()),salesLinked:Math.min(50,purchaseId(req.query.ventes_liees))});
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
