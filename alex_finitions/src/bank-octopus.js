'use strict';

const {DatabaseSync}=require('node:sqlite');
const {addDays,todayISO,isValidISODate}=require('./format');
const {vatQuarter}=require('./dashboard');
const route='/banque/justificatifs';
const idOf=x=>/^[1-9]\d{0,14}$/.test(String(x))?Number(x):0;
const normalize=x=>String(x||'').normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
const companyName=x=>normalize(x).replace(/(?:\s+(?:SRL|SA|BV|NV|SPRL|GMBH|SAS|SARL|LTD|S A|B V))+$/,'');
const refundHint=row=>/\b(REMBOURSEMENT|REFUND|TERUGBETALING|AVOIR)\b/.test(normalize(row.label+' '+row.memo));

function documentCandidates(row,documents) {
  const payer=companyName(row.payee), labels=' '+normalize(row.label+' '+row.memo)+' ';
  const earliest=addDays(row.day,-90), latest=addDays(row.day,7);
  return documents.filter(doc=>doc.direction==='purchase'&&Boolean(doc.credit)===(row.cents>0)
    &&doc.day>=earliest&&doc.day<=latest&&Number(doc.gross)===-row.cents)
    .map(doc=>{
      const supplier=companyName(doc.supplier), reference=normalize(doc.reference);
      const ref=reference.replaceAll(' ','').length>=5&&/\d/.test(reference)&&labels.includes(' '+reference+' ');
      const vendor=payer.length>=4&&payer===supplier;
      return {...doc,score:Number(ref)*2+Number(vendor),reason:ref?'Référence et montant':vendor?'Fournisseur et montant':'Montant identique seulement'};
    }).sort((a,b)=>b.score-a.score||b.day.localeCompare(a.day)||b.id-a.id).slice(0,8);
}

// Informational only: a plausible supplier invoice is not a recorded payment.
function amountWarnings(row,documents) {
  const payer=companyName(row.payee), paid=-row.cents;
  if(paid<=0||payer.length<4) return [];
  const earliest=addDays(row.day,-15), latest=addDays(row.day,3);
  return documents.filter(doc=>doc.direction==='purchase'&&!doc.credit&&companyName(doc.supplier)===payer&&
    doc.day>=earliest&&doc.day<=latest&&doc.gross>0&&doc.gross!==paid)
    .map(doc=>({...doc,gap:doc.gross-paid,days:Math.abs(Date.parse(row.day)-Date.parse(doc.day))/86400000}))
    .filter(doc=>Math.abs(doc.gap)<=Math.min(50000,Math.round(doc.gross/4)))
    .sort((a,b)=>a.days-b.days||Math.abs(a.gap)-Math.abs(b.gap)||b.id-a.id).slice(0,3);
}

function installBankOctopus(app,{file,credits,store,config,render,redirect,now=todayISO}) {
  function dbUse(fn){
    const db=new DatabaseSync(file);
    try{db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000');return fn(db);}
    finally{db.close();}
  }
  credits.bankCount(); // Initialise the existing bank explanation schema first.
  dbUse(db=>db.exec(`CREATE TABLE IF NOT EXISTS bank_octopus_reviews (
    bank_id INTEGER PRIMARY KEY REFERENCES cashflow_movements(id) ON DELETE CASCADE,
    buyer TEXT NOT NULL, invoice_id INTEGER REFERENCES peppol_purchase_invoices(id) ON DELETE CASCADE,
    UNIQUE(buyer,invoice_id)
  );`));
  function entries(buyer,{from,to},id) {
    return dbUse(db=>db.prepare(`SELECT m.id,m.day,m.cents,m.payee,m.label,m.memo,e.category,e.mime,r.invoice_id,
      r.bank_id IS NOT NULL AND r.invoice_id IS NULL AS ignored,(p.invoice_id IS NOT NULL OR os.bank_id IS NOT NULL) AS client_payment
      FROM cashflow_movements m
      LEFT JOIN bank_receipt_explanations e ON e.bank_id=m.id
      LEFT JOIN invoice_receipts p ON p.bank_id=m.id
      LEFT JOIN bank_octopus_sale_matches os ON os.bank_id=m.id
      LEFT JOIN bank_octopus_reviews r ON r.bank_id=m.id AND r.buyer=?
      WHERE m.day BETWEEN ? AND ? AND (?=0 OR m.id=?) AND m.cents<>0
      ORDER BY m.day DESC,m.id DESC`).all(buyer,from,to,id||0,id||0));
  }
  function scope(req) {
    const company=config().company;
    const day=isValidISODate(req.query.periode) && req.query.periode<=now()?req.query.periode:now();
    const period=vatQuarter(day);
    return {period,buyer:company||'',ready:Boolean(company&&store.sync(company)?.cursor)};
  }
  function candidates(buyer,period) {
    const rows=dbUse(db=>db.prepare(`SELECT id,reference,supplier,day,gross,credit,direction FROM peppol_purchase_invoices d
      WHERE buyer=? AND direction='purchase' AND day BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM bank_octopus_reviews r WHERE r.buyer=d.buyer AND r.invoice_id=d.id)`)
      .all(buyer,addDays(period.from,-90),addDays(period.to,7)));
    const byAmount=new Map(), byVendor=new Map();
    for(const doc of rows) {
      const key=-doc.gross;
      if(!byAmount.has(key))byAmount.set(key,[]);
      byAmount.get(key).push(doc);
      if(!doc.credit){
        const supplier=companyName(doc.supplier);
        if(!byVendor.has(supplier))byVendor.set(supplier,[]);
        byVendor.get(supplier).push(doc);
      }
    }
    const exact=row=>documentCandidates(row,byAmount.get(row.cents)||[]);
    return {exact,warnings:row=>amountWarnings(row,byVendor.get(companyName(row.payee))||[])};

  }
  function show(req,res,error='',status=200) {
    const {buyer,period,ready}=scope(req);
    const id=idOf(req.params.id), find=candidates(buyer,period);
    let all=entries(buyer,period,id).map(row=>{
      const eligible=!row.ignored&&!row.invoice_id&&!row.client_payment&&
        !(row.cents>0&&row.category&&row.category!=='remboursement');
      const choices=eligible?find.exact(row):[];
      const amountGaps=eligible&&!choices.some(doc=>doc.score>0)?find.warnings(row):[];
      return {...row,choices,amountGaps};
    });
    if(id&&!all.length) return res.sendStatus(404);
    const row=id?all[0]:null, done=req.query.etat==='traite';
    const page=Math.min(10000,idOf(req.query.page)||1);
    all=all.filter(r=>!r.client_payment&&(r.cents<0||r.category==='remboursement'||r.invoice_id||r.ignored||
      (!r.category&&(refundHint(r)||r.choices.length))) && Boolean(r.ignored||r.invoice_id)===done);
    const link=row?.invoice_id?store.invoice(buyer,row.invoice_id):null;
    return render(req,res.status(status),'bank-octopus',{title:'Justificatifs bancaires',period,ready,rows:all.slice((page-1)*50,page*50),row,link,
      page,done,hasNext:all.length>page*50,previous:addDays(period.from,-1),next:period.to<now()?addDays(period.to,1):null,
      basePath:route,saved:false,errors:error?[error]:[]});
  }
  app.get(route,(req,res)=>show(req,res));
  app.get(route+'/:id',(req,res)=>show(req,res));
  app.post(route+'/:id',(req,res)=>{
    const site=req.get('sec-fetch-site');
    let same=site==='same-origin';
    try{same ||= new URL(req.get('origin')).host===req.get('host');}catch{}
    if(site==='cross-site'||!same) return res.sendStatus(403);
    const {buyer,period}=scope(req), id=idOf(req.params.id);
    const row=entries(buyer,period,id)[0];
    if(!id||!row) return res.sendStatus(404);
    if(!buyer||row.client_payment||(row.cents>0&&row.category&&row.category!=='remboursement')) return show(req,res,'Ce mouvement ne peut pas être associé ici.',409);
    const back=route+'?periode='+period.from;
    if(req.body?.action==='annuler') {
      dbUse(db=>db.prepare('DELETE FROM bank_octopus_reviews WHERE buyer=? AND bank_id=?').run(buyer,id));
      return redirect(req,res,back);
    }
    const invoiceId=idOf(req.body?.document);
    const ignore=req.body?.action==='sans_document';
    if(row.invoice_id||row.ignored||(!ignore&&(req.body?.action!=='lier'||!candidates(buyer,period).exact(row).some(d=>d.id===invoiceId))))
      return show(req,res,'Ce rapprochement n’est plus disponible. Recharge le mouvement.',409);
    const changed=dbUse(db=>{
      db.exec('BEGIN IMMEDIATE');
      try {
        const conflict=db.prepare(`SELECT 1 FROM invoice_receipts WHERE bank_id=?
          UNION ALL SELECT 1 FROM bank_receipt_explanations WHERE bank_id=? AND category<>'remboursement'
          UNION ALL SELECT 1 FROM bank_octopus_sale_matches WHERE bank_id=?`).get(id,id,id);
        const stillValid=ignore||db.prepare(`SELECT 1 FROM peppol_purchase_invoices
          WHERE id=? AND buyer=? AND gross=? AND credit=? AND direction='purchase' AND day BETWEEN ? AND ?`)
          .get(invoiceId,buyer,-row.cents,Number(row.cents>0),addDays(row.day,-90),addDays(row.day,7));
        const count=(!conflict||row.cents<0)&&stillValid ? db.prepare(`INSERT OR IGNORE INTO bank_octopus_reviews (bank_id,buyer,invoice_id)
          SELECT id,?,? FROM cashflow_movements WHERE id=? AND cents=?`).run(buyer,ignore?null:invoiceId,id,row.cents).changes : 0;
        if(count&&!ignore&&row.cents>0) db.prepare(`INSERT OR IGNORE INTO bank_receipt_explanations (bank_id,category,note)
          VALUES (?,'remboursement','')`).run(id);
        db.exec('COMMIT');
        return count;
      } catch(error) {db.exec('ROLLBACK');throw error;}
    });
    if(!changed) return show(req,res,'Ce document ou mouvement est déjà traité.',409);
    return redirect(req,res,back);
  });
  return {link:(id)=>dbUse(db=>db.prepare('SELECT invoice_id FROM bank_octopus_reviews WHERE bank_id=? AND buyer=?').get(id,config().company||'')?.invoice_id)};
}

module.exports={documentCandidates,amountWarnings,installBankOctopus};
