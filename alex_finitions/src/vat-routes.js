'use strict';
const multer = require('multer');
const { Worker } = require('node:worker_threads');
const path = require('node:path');
const { formatFixed, isValidISODate, todayISO, addDays } = require('./format');
const { vatQuarter, readPurchaseVat } = require('./dashboard');
const { selectPeriod, previousQuarter, computeVat, readPurchase, checkBank, bankSuggestions, vatStore } = require('./vat-register');
const { readReceiptPhoto, readRegisteredReceipt } = require('./receipt-ocr');
const { suggestChantiers } = require('./purchase-chantier-match');
const { groupReview,demoVat }=require('./vat-bank-review');
const { photoType } = require('./receipt-photos');

const bankFiles = multer({storage:multer.memoryStorage(),limits:{fileSize:1048576,files:5,fields:1,fieldSize:20,parts:7},
  fileFilter: (_req,file,cb) => /\.csv$/i.test(file.originalname) ? cb(null,true) : cb(new Error('Format CSV attendu.'))}).array('statements',5);
const receipt = multer({storage:multer.memoryStorage(),limits:{fileSize:8388608,files:1,fields:16,fieldSize:800,parts:19}}).single('document');
let activeReads = 0;
const decimal = (n) => n == null ? '' : formatFixed(n,2);
const idOf = (v) => typeof v === 'string' && /^[1-9][0-9]{0,14}$/.test(v) ? Number(v) : null;
const supported = (file) => !file ? null : file.buffer.subarray(0,5).toString('ascii') === '%PDF-' ?
  {mime:'application/pdf',buffer:file.buffer} : photoType(file.buffer) ? {mime:photoType(file.buffer),buffer:file.buffer} : false;
const pdfText = (buffer) => new Promise(resolve => {
  const worker = new Worker(path.join(__dirname,'vat-pdf.js'),{workerData:Uint8Array.from(buffer),resourceLimits:{maxOldGenerationSizeMb:96}});
  const stop = setTimeout(() => { resolve(''); worker.terminate(); },12000);
  const done = (text) => { clearTimeout(stop); resolve(text); worker.terminate(); };
  worker.once('message',done); worker.once('error',() => done('')); worker.once('exit',() => done(''));
});

const buckets = {a_classer:'À classer',chantier:'Chantier',frais_fixe:'Frais fixe',stock:'Achat de stock',autre:'Autre'};
const cleanReference = (text) => typeof text === 'string' ? text.trim().slice(0,200) : '';
function installVatRoutes(app,{file,db,fixedCostStore,render,redirect,invoiceTotal,bankRows=()=>[],creditVatCount=()=>0}) {
  const store = vatStore(file);
  const periodFor = (from) => selectPeriod(todayISO(),from);
  const link = (p) => '/tva-estimee?periode=' + p.from;
  const overview = (period,invoices=db.listInvoices(),total=invoiceTotal,costs=fixedCostStore.listFixedCosts()) => {
    const purchases=store.list(period);
    const vat=computeVat(invoices,period,total,db.getDashboardPurchaseVat(period.from),costs,purchases,store.matched(period));
    const excludedCredits=creditVatCount(period);
    const reverse=purchases.filter(p=>p.vat_regime==='autoliquidation').length;
    const pending=bankPending(period);
    return {...vat,balance:excludedCredits?null:vat.balance,excludedCredits,reverse,pending};
  };
  const bankReview = (period) => groupReview(bankSuggestions(bankRows(period.from,period.today),
    store.list({...period,from:addDays(period.from,-90)}),store.reviews(period.from)),fixedCostStore.listFixedCosts(),store.decisions(period.from));
  const bankPending = (period) => {
    const decisions=store.decisions(period.from);
    return bankRows(period.from,period.today).filter(row=>row.cents<0&&!decisions.has(row.reviewKey)).length;
  };
  const flowHref=(period)=>link(period)+'#controle';
  const oneBankRow=(period,hash)=>{
    if(typeof hash!=='string'||!/^([a-f0-9]{64})$/.test(hash)) return null;
    return bankReview(period).find(row=>row.hash===hash)||null;
  };
  function display(req,res,period,options={}) {
    const current=periodFor();
    const purchases=store.list(period), costs=fixedCostStore.listFixedCosts();
    const vat=overview(period,undefined,undefined,costs);
    const sales = db.listInvoices().filter(i=>['validee','payee'].includes(i.status)&&i.date>=period.from&&i.date<=period.today)
      .map(i=>{const t=invoiceTotal(i.id);return {...i,vatCents:t.vat6+t.vat21};});
    return render(req,res.status(options.status||200),'vat-estimate',{
      title:'TVA estimée',vat,purchases,sales,closed:period.from<current.from,completed:store.completed(period.from),
      previous:previousQuarter(period),current:current.from, amount:options.amount??decimal(vat.legacy),
      chantier:store.chantier(period),
      bankRows:options.bankRows?groupReview(options.bankRows,costs,store.decisions(period.from)):bankReview(period),
      saved:options.saved??false,errors:options.errors??[],
    });
  }
  app.get('/tva-estimee',(req,res)=>display(req,res,periodFor(req.query.periode),{saved:req.query.ok==='1'}));
  app.post('/tva-estimee',(req,res)=>{
    const period=periodFor();
    if(req.body?.period!==period.from) return display(req,res,period,{status:409,errors:['La période a changé. Vérifie le trimestre.']});
    const {cents,error}=readPurchaseVat(req.body?.amount);
    if(error) return display(req,res,period,{status:400,errors:[error],amount:String(req.body?.amount??'').slice(0,20)});
    db.setDashboardPurchaseVat(period.from,cents);
    return redirect(req,res,'/tva-estimee?ok=1');
  });
  function projectLookup(existing = db.chantiers().list()) {
    const linked = new Set(existing.map(p=>p.quote_id));
    return [...existing,...db.listQuotes().filter(q=>q.client_id && !linked.has(q.id) && q.status!=='refuse' && q.jobsite_address)
      .map(q=>({id:null,draftQuoteId:q.id,name:q.reference||q.client_name,address:q.jobsite_address,client_name:q.client_name,quote_number:q.number}))];
  }
  app.get('/tva-estimee/achats-a-classer',(req,res)=>{
    const projects=projectLookup();
    const pending=store.pending().map(row=>({...row,matches:suggestChantiers(row.job_reference,projects)}));
    return render(req,res,'vat-inbox',{title:'Factures à classer',pending});
  });
  app.post('/tva-estimee/suggestions-chantier',(req,res)=>{
    res.set('Cache-Control','no-store');
    return res.json({matches:suggestChantiers(cleanReference(req.body?.job_reference),projectLookup())});
  });
  app.post('/tva-estimee/controle',(req,res)=>{
    const period=periodFor(req.body.period);
    if(req.body.period!==period.from||period.from===periodFor().from) return res.status(400).send('Ce trimestre n’est pas terminé.');
    if(req.body.reopen==='1') store.reopen(period.from);
    else if(req.body.checked==='1') {
      if(bankPending(period)) return display(req,res,period,{status:409,errors:['Il reste des débits à traiter avant de clôturer le contrôle.']});
      store.finish(period.from);
    }
    else return res.status(400).send('Confirme avoir terminé le contrôle.');
    return redirect(req,res,link(period));
  });
  app.post('/tva-estimee/banque',(req,res)=>{
    bankFiles(req,res,(err)=>{
      const period=periodFor(req.body?.period);
      if(err||!req.files?.length) return display(req,res,period,{status:400,errors:['Choisis jusqu’à cinq exports CSV Belfius de 1 Mo maximum.']});
      if(req.body.period!==period.from) return res.status(400).send('Trimestre invalide.');
      try {
        const first=addDays(period.from,-90);
        const allPurchases=store.list({...period,from:first});
        const rows=checkBank(req.files.map(f=>f.buffer),period,allPurchases,store.reviews(period.from));
        return display(req,res,period,{bankRows:rows});
      } catch(err) { return display(req,res,period,{status:400,errors:[err.message]}); }
    });
  });
  app.get('/tva-estimee/demo',(req,res)=>{
    const period=periodFor(req.query.periode);
    const vat=overview(period);
    const demo=demoVat(bankRows(period.from,period.today),period.today);
    const pageSize=50, count=demo.invoices.length;
    const page=Math.min(Math.max(1,Math.ceil(count/pageSize)),idOf(req.query.page)||1);
    return render(req,res,'vat-demo',{title:'Bac à sable TVA',period,demo,vat,demoNet:demo.total-vat.deductible,
      page,count,pageItems:demo.invoices.slice((page-1)*pageSize,page*pageSize),hasNext:count>page*pageSize});
  });
  app.post('/tva-estimee/banque/classer',(req,res)=>{
    const period=periodFor(req.body.period);
    const row=req.body.period===period.from&&oneBankRow(period,req.body.hash);
    if(!row) return res.sendStatus(404);
    const action=req.body.action;
    if(action==='undo') store.undoDecision(period.from,row.hash);
    else if(action==='not_purchase'&&!row.decision) store.decide(period.from,row.hash,'not_purchase');
    else if(action==='link'&&!row.decision&&row.candidate?.id===idOf(String(req.body.purchase))) store.decide(period.from,row.hash,'purchase',row.candidate.id);
    else return res.status(409).send('Ce rapprochement a changé. Recharge le contrôle TVA.');
    if(period.from!==periodFor().from) store.reopen(period.from);
    return redirect(req,res,flowHref(period));
  });
  app.post('/tva-estimee/banque/verifier',(req,res)=>{
    const period=periodFor(req.body.period);
    if(req.body.period!==period.from||typeof req.body.hash!=='string'||!/^([a-f0-9]{64})$/.test(req.body.hash)) return res.status(400).json({ok:false});
    store.review(period.from,req.body.hash);
    return res.json({ok:true});
  });
  function form(req,res,period,fields={},existing=null,errors=[]) {
    const bankRow=fields.bank_hash ? oneBankRow(period,fields.bank_hash) : null;
    const costs=fixedCostStore.listFixedCosts().map(c=>({...c,selected:Number(fields.fixed_id)===c.id}));
    const inventory=db.chantiers().list();
    const projects=inventory.map(p=>({id:p.id,name:p.name,address:p.address,client:p.client_name,quote:p.quote_number}));
    const matches=suggestChantiers(cleanReference(fields.job_reference),projectLookup(inventory));
    return render(req,res.status(errors.length?400:200),'vat-purchase',{
      title:existing?'Modifier un achat':'Ajouter une facture d’achat',period,fields,existing,costs,errors,projects,matches,buckets,bankRow,
      sourcePhotos: store.expensePhotos(idOf(String(fields.chantier_id||''))),
    });
  }
  app.get('/tva-estimee/achats/nouveau',(req,res)=>{
    const period=periodFor(req.query.periode);
    const expense=idOf(req.query.chantier);
    const source=expense&&store.chantier(period).find(row=>row.id===expense);
    const bank=oneBankRow(period,req.query.mouvement);
    if(req.query.mouvement&&(!bank||bank.decision)) return res.status(409).send('Ce débit est introuvable ou déjà traité.');
    form(req,res,period,source?{day:source.day,supplier:source.supplier,reference:source.invoice_number,chantier_id:source.id,bucket:'chantier'}:{
      day:'',bucket:idOf(req.query.frais)||bank?.fixed?'frais_fixe':'a_classer',fixed_id:idOf(req.query.frais)||bank?.fixed?.id,
      fixed_month:typeof req.query.mois==='string'&&/^\d{4}-\d{2}$/.test(req.query.mois)?req.query.mois:'',
      ...(bank?{bank_hash:bank.hash,supplier:bank.payee}:{}),
    });
  });
  app.get('/tva-estimee/achats/chantier/:expense',(req,res)=>{
    const expense=idOf(req.params.expense), row=store.expensePeriod(expense);
    if(!row||!isValidISODate(row.day)||row.day>todayISO()) return res.sendStatus(404);
    return redirect(req,res,row.purchase_id ? '/tva-estimee/achats/'+row.purchase_id :
      '/tva-estimee/achats/nouveau?periode='+vatQuarter(row.day).from+'&chantier='+expense);
  });
  app.get('/tva-estimee/achats/:id',(req,res)=>{
    const row=store.get(idOf(req.params.id));
    if(!row) return res.sendStatus(404);
    return form(req,res,periodFor(vatQuarter(row.day).from),{...row,gross:decimal(row.gross),vat:decimal(row.vat),deductible:decimal(row.vat_deductible),chantier_id:row.chantier_expense_id},row);
  });
  app.get('/tva-estimee/achats/:id/document',(req,res)=>{
    const row=store.get(idOf(req.params.id));
    if(!row?.document) return res.sendStatus(404);
    res.set({'Content-Type':row.mime,'Content-Disposition':'attachment','X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
    return res.send(Buffer.from(row.document));
  });
  app.post('/tva-estimee/achats/lire',(req,res)=>{
    receipt(req,res,async err=>{
      const ids = !err && !req.file && req.body ? [idOf(req.body.expense),idOf(req.body.photo)] : [];
      const existing = ids.length === 2 && ids.every(Boolean) ? store.expensePhoto(...ids) : null;
      const doc=!err&&(existing ? {mime:existing.mime,buffer:Buffer.from(existing.data)} : supported(req.file));
      if(!doc) return res.status(400).json({error:'Choisis un PDF ou une photo JPG, PNG, WebP ou HEIC de 8 Mo maximum.'});
      if(activeReads) return res.status(429).json({error:'Une lecture est déjà en cours. Réessaie dans un instant.'});
      activeReads++;
      try {
        const company=db.getSettings().company_name;
        const result=doc.mime==='application/pdf' ? readRegisteredReceipt(await pdfText(doc.buffer),company) : await readReceiptPhoto(doc,company,true);
        const {fields,gross,vat,jobReference}=result;
        return res.json({supplier:fields.supplier,reference:fields.invoice,day:fields.day,gross,vat,job_reference:jobReference});
      } catch { return res.status(422).json({error:'Lecture impossible. Saisis les montants de la facture.'}); }
      finally { activeReads--; }
    });
  });
  const save = (req,res,next)=>{
    receipt(req,res,err=>{
      const existing=req.params.id?store.get(idOf(req.params.id)):null;
      if(req.params.id&&!existing) return res.sendStatus(404);
      const fields=req.body??{};
      const period=periodFor(fields.period);
      const values=readPurchase(fields,period);
      let doc=err?false:supported(req.file);
      const errors=values.errors;
      const bank=fields.bank_hash ? oneBankRow(period,fields.bank_hash) : null;
      if(fields.bank_hash&&(!bank||bank.decision||existing)) errors.push('Ce débit ne peut plus être rapproché.');
      if(bank&&fields.vat_confirmed!=='oui') errors.push('Confirme avoir vérifié le régime et les montants sur la facture.');
      if(bank&&values.gross<bank.cents) errors.push('Le total de la facture est inférieur au débit : vérifie si le paiement couvre plusieurs achats.');
      if(fields.period!==period.from||existing&&vatQuarter(existing.day).from!==period.from) errors.push('Trimestre non valide.');
      if(doc===false) errors.push('Choisis un PDF ou une photo de 8 Mo maximum.');
      const fixedId=idOf(fields.fixed_id);
      const month=typeof fields.fixed_month==='string'&&fields.fixed_month ? fields.fixed_month : values.day.slice(0,7);
      if(fixedId&&((!fixedCostStore.getFixedCost(fixedId)&&existing?.fixed_id!==fixedId)||!isValidISODate(month+'-01')
        ||!isValidISODate(values.day)||month<addDays(values.day,-366).slice(0,7)||month>addDays(values.day,366).slice(0,7))) {
        errors.push('Choisis une échéance dans l’année qui précède ou suit la facture.');
      }
      const chantierId=idOf(fields.chantier_id);
      const projectId=idOf(fields.project_id);
      const jobReference=cleanReference(fields.job_reference);
      const requestedBucket=fields.bucket===undefined?'a_classer':fields.bucket;
      const bucket=chantierId||projectId?'chantier':fixedId?'frais_fixe':requestedBucket;
      if(typeof requestedBucket!=='string'||!Object.hasOwn(buckets,requestedBucket)
        || fields.project_id && !projectId
        || projectId && !db.chantiers().get(projectId)
        || chantierId && projectId || fixedId && (chantierId || projectId)
        || bucket==='chantier' && !chantierId && !projectId) errors.push('Choisis un chantier valide ou une autre catégorie.');
      if(existing?.chantier_expense_id && existing.chantier_expense_id!==chantierId) errors.push('Cet achat est déjà lié à une dépense de chantier.');
      if(chantierId&&chantierId!==existing?.chantier_expense_id&&!store.chantier(period).some(e=>e.id===chantierId)) errors.push('Dépense de chantier introuvable ou déjà ajoutée.');
      if(!doc && doc!==false && fields.source_photo) {
        const source = chantierId && store.expensePhoto(chantierId,idOf(fields.source_photo));
        if(!source) errors.push('Le justificatif choisi n’est plus disponible.');
        else doc={mime:source.mime,buffer:Buffer.from(source.data)};
      }
      if(errors.length) return form(req,res,period,fields,existing,errors);
      try {store.save({...values,fixedId,fixedMonth:fixedId?month:null,chantierId,projectId,jobReference,bucket},doc,existing?.id,bank?{period:period.from,hash:bank.hash}:null);}
      catch(error) {
        if(error.code==='PEPPOL_ALREADY_ASSIGNED') return form(req,res,period,fields,existing,['Cette facture est déjà rattachée à un chantier dans Documents Peppol. Modifie sa répartition depuis la facture d’origine.']);
        if(!/UNIQUE constraint/.test(error.message)) return next(error);
        return form(req,res,period,fields,existing,['Cette facture ou échéance est déjà enregistrée.']);
      }
      if(period.from!==periodFor().from) store.reopen(period.from);
      return redirect(req,res,bank?flowHref(period):link(period)+'&ok=1');
    });
  };
  app.post('/tva-estimee/achats',save);
  app.post('/tva-estimee/achats/:id',save);
  app.post('/tva-estimee/achats/:id/supprimer',(req,res)=>{
    const row=store.get(idOf(req.params.id));
    if(!row) return res.sendStatus(404);
    const p=periodFor(vatQuarter(row.day).from);
    store.remove(row.id);store.reopen(p.from);
    return redirect(req,res,link(p));
  });
  return {overview, bankPending, pendingCount:store.pendingCount, projectPurchases:store.projectPurchases, projectBookedTotal:store.projectBookedTotal, reminder(today) {
    const from=previousQuarter(vatQuarter(today));
    let pending = null;
    for (let quarter = from; quarter >= '2026-10-01'; quarter = previousQuarter(vatQuarter(quarter))) {
      if (!store.completed(quarter)) pending ||= selectPeriod(today,quarter);
    }
    return pending;
  }};
}
module.exports={installVatRoutes};
