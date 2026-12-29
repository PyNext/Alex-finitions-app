'use strict';

const {DatabaseSync}=require('node:sqlite');
const {addDays,todayISO,isValidISODate}=require('./format');
const {vatQuarter}=require('./dashboard');
const {listPurchaseBookings}=require('./octopus-purchase-bookings');
const route='/banque/justificatifs';
const REFRESH_MS=30*60*1000;
const idOf=x=>/^[1-9]\d{0,14}$/.test(String(x))?Number(x):0;
const documentKey=x=>{
  const value=String(x||'');
  if(/^b[1-9]\d{0,14}$/.test(value))return {booking:Number(value.slice(1))};
  const id=idOf(value);
  return id?{invoice:id}:null;
};
const normalize=x=>String(x||'').normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
const companyName=x=>normalize(x).replace(/(?:\s+(?:SRL|SA|BV|NV|SPRL|GMBH|SAS|SARL|LTD|S A|B V))+$/,'');
const refundHint=row=>/\b(REMBOURSEMENT|REFUND|TERUGBETALING|AVOIR)\b/.test(normalize(row.label+' '+row.memo));
const refsOf=doc=>[doc.reference,doc.comment].map(x=>normalize(x).replaceAll(' ','')).filter(x=>x.length>=5&&/\d/.test(x));

function samePurchaseDocument(a,b) {
  if(!a||!b||Number(a.gross)!==Number(b.gross)||Boolean(a.credit)!==Boolean(b.credit))return false;
  const left=refsOf(a), right=refsOf(b);
  if(left.some(x=>right.includes(x)))return true;
  const supplier=companyName(a.supplier);
  return supplier.length>=4&&supplier===companyName(b.supplier)&&a.day===b.day;
}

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

function installBankOctopus(app,{file,credits,store,config,render,redirect,now=todayISO,salesConfig=()=>null,
  readBookings=listPurchaseBookings,fetchImpl=fetch,clock=Date.now}) {
  function dbUse(fn){
    const db=new DatabaseSync(file);
    try{db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000');return fn(db);}
    finally{db.close();}
  }
  credits.bankCount(); // Initialise the existing bank explanation schema first.
  dbUse(db=>{
    db.exec(`CREATE TABLE IF NOT EXISTS octopus_purchase_bookings (
      id INTEGER PRIMARY KEY, buyer TEXT NOT NULL, dossier INTEGER NOT NULL, bookyear INTEGER NOT NULL,
      journal TEXT NOT NULL, sequence INTEGER NOT NULL, reference TEXT NOT NULL, comment TEXT NOT NULL DEFAULT '',
      supplier TEXT NOT NULL, relation_id INTEGER, day TEXT NOT NULL, gross INTEGER NOT NULL, credit INTEGER NOT NULL,
      UNIQUE(buyer,dossier,bookyear,journal,sequence)
    );
    CREATE INDEX IF NOT EXISTS octopus_purchase_bookings_day ON octopus_purchase_bookings(buyer,day);
    CREATE TABLE IF NOT EXISTS octopus_purchase_booking_sync (
      buyer TEXT PRIMARY KEY, dossier INTEGER NOT NULL, cursor TEXT, loaded TEXT NOT NULL DEFAULT '[]',
      fetched_at INTEGER NOT NULL DEFAULT 0, from_day TEXT, to_day TEXT
    );
    CREATE TABLE IF NOT EXISTS bank_octopus_reviews (
      bank_id INTEGER PRIMARY KEY REFERENCES cashflow_movements(id) ON DELETE CASCADE,
      buyer TEXT NOT NULL, invoice_id INTEGER REFERENCES peppol_purchase_invoices(id) ON DELETE CASCADE,
      booking_id INTEGER REFERENCES octopus_purchase_bookings(id) ON DELETE SET NULL,
      UNIQUE(buyer,invoice_id)
    );`);
    if(!db.prepare('PRAGMA table_info(bank_octopus_reviews)').all().some(col=>col.name==='booking_id')) {
      db.exec('ALTER TABLE bank_octopus_reviews ADD COLUMN booking_id INTEGER REFERENCES octopus_purchase_bookings(id) ON DELETE SET NULL');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS bank_octopus_reviews_booking ON bank_octopus_reviews(buyer,booking_id) WHERE booking_id IS NOT NULL');
    const syncCols=db.prepare('PRAGMA table_info(octopus_purchase_booking_sync)').all();
    if(!syncCols.some(col=>col.name==='from_day')) db.exec('ALTER TABLE octopus_purchase_booking_sync ADD COLUMN from_day TEXT');
    if(!syncCols.some(col=>col.name==='to_day')) db.exec('ALTER TABLE octopus_purchase_booking_sync ADD COLUMN to_day TEXT');
  });
  function entries(buyer,{from,to},id) {
    return dbUse(db=>db.prepare(`SELECT m.id,m.day,m.cents,m.payee,m.label,m.memo,e.category,e.mime,r.invoice_id,r.booking_id,
      r.bank_id IS NOT NULL AND r.invoice_id IS NULL AND r.booking_id IS NULL AS ignored,(p.invoice_id IS NOT NULL OR os.bank_id IS NOT NULL) AS client_payment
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
  const peppolDoc=row=>({...row,direction:'purchase',key:String(row.id),booking:false});
  const bookingDoc=row=>({id:row.id,reference:row.reference,comment:row.comment,supplier:row.supplier,day:row.day,
    gross:row.gross,credit:row.credit,direction:'purchase',key:'b'+row.id,booking:true});
  function candidates(buyer,period) {
    const from=addDays(period.from,-90), to=addDays(period.to,7);
    const peppol=dbUse(db=>db.prepare(`SELECT id,reference,supplier,day,gross,credit,direction FROM peppol_purchase_invoices d
      WHERE buyer=? AND direction='purchase' AND day BETWEEN ? AND ?`).all(buyer,from,to)).map(peppolDoc);
    const bookings=dbUse(db=>db.prepare(`SELECT id,reference,comment,supplier,day,gross,credit FROM octopus_purchase_bookings
      WHERE buyer=? AND day BETWEEN ? AND ?`).all(buyer,from,to)).map(bookingDoc);
    const linked=dbUse(db=>db.prepare(`SELECT invoice_id,booking_id FROM bank_octopus_reviews WHERE buyer=?`).all(buyer));
    const usedPeppol=new Set(linked.map(r=>r.invoice_id).filter(Boolean));
    const usedBooking=new Set(linked.map(r=>r.booking_id).filter(Boolean));
    const linkedBookings=bookings.filter(b=>usedBooking.has(b.id));
    const peppolOpen=peppol.filter(d=>!usedPeppol.has(d.id)&&!linkedBookings.some(b=>samePurchaseDocument(d,b)));
    const bookingOpen=bookings.filter(b=>!usedBooking.has(b.id)&&!peppol.some(d=>samePurchaseDocument(d,b)));
    const rows=[...peppolOpen,...bookingOpen];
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
  let pending=null;
  async function refresh(period) {
    const buyer=config().company, remote=salesConfig();
    if(!buyer||!remote)return;
    const from=addDays(period.from,-90), to=addDays(period.to,7);
    const state=dbUse(db=>db.prepare('SELECT * FROM octopus_purchase_booking_sync WHERE buyer=?').get(buyer));
    let loaded=[];
    try{loaded=JSON.parse(state?.loaded||'[]');}catch{loaded=[];}
    if(state?.dossier===remote.expectedDossier&&state.fetched_at&&clock()-state.fetched_at<REFRESH_MS
      &&state.from_day&&state.to_day&&state.from_day<=from&&state.to_day>=to) return;
    if(pending)return pending;
    pending=(async()=>{
      const knownRelations=new Map(dbUse(db=>db.prepare(`SELECT relation_id,supplier FROM octopus_purchase_bookings
        WHERE buyer=? AND relation_id IS NOT NULL AND supplier<>''`).all(buyer)).map(r=>[r.relation_id,r.supplier]));
      const result=await readBookings({...remote,fetchImpl,from,to,cursor:state?.dossier===remote.expectedDossier?state.cursor:null,
        loadedBookyears:state?.dossier===remote.expectedDossier?loaded:[],knownRelations});
      if(result.error||!Array.isArray(result.bookings)||result.inventoryErrors?.length)return;
      dbUse(db=>{
        db.exec('BEGIN IMMEDIATE');
        try {
          const upsert=db.prepare(`INSERT INTO octopus_purchase_bookings
            (buyer,dossier,bookyear,journal,sequence,reference,comment,supplier,relation_id,day,gross,credit)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(buyer,dossier,bookyear,journal,sequence) DO UPDATE SET
              reference=excluded.reference,comment=excluded.comment,
              supplier=CASE WHEN excluded.supplier<>'' THEN excluded.supplier ELSE octopus_purchase_bookings.supplier END,
              relation_id=COALESCE(excluded.relation_id,octopus_purchase_bookings.relation_id),
              day=excluded.day,gross=excluded.gross,credit=excluded.credit`);
          for(const booking of result.bookings) upsert.run(buyer,booking.dossier,booking.bookyear,booking.journal,booking.sequence,
            booking.reference,booking.comment||'',booking.supplier||'',booking.relationId||null,booking.day,booking.gross,booking.credit);
          db.prepare(`INSERT INTO octopus_purchase_booking_sync(buyer,dossier,cursor,loaded,fetched_at,from_day,to_day) VALUES (?,?,?,?,?,?,?)
            ON CONFLICT(buyer) DO UPDATE SET dossier=excluded.dossier,cursor=excluded.cursor,loaded=excluded.loaded,
              fetched_at=excluded.fetched_at,from_day=excluded.from_day,to_day=excluded.to_day`)
            .run(buyer,remote.expectedDossier,result.cursor||state?.cursor||null,JSON.stringify(result.loadedBookyears||loaded),clock(),from,to);
          db.exec('COMMIT');
        } catch(error) {db.exec('ROLLBACK');throw error;}
      });
    })().catch(()=>{}).finally(()=>{pending=null;});
    return pending;
  }
  function linkedDocument(buyer,row) {
    if(row?.invoice_id)return store.invoice(buyer,row.invoice_id);
    if(!row?.booking_id)return null;
    const booking=dbUse(db=>db.prepare('SELECT id,reference,supplier,day,gross FROM octopus_purchase_bookings WHERE buyer=? AND id=?').get(buyer,row.booking_id));
    return booking?{...booking,booking:true}:null;
  }
  async function show(req,res,error='',status=200) {
    const {buyer,period,ready}=scope(req);
    await refresh(period);
    const id=idOf(req.params.id), find=candidates(buyer,period);
    let all=entries(buyer,period,id).map(row=>{
      const eligible=!row.ignored&&!row.invoice_id&&!row.booking_id&&!row.client_payment&&
        !(row.cents>0&&row.category&&row.category!=='remboursement');
      const choices=eligible?find.exact(row):[];
      const amountGaps=eligible&&!choices.some(doc=>doc.score>0)?find.warnings(row):[];
      return {...row,choices,amountGaps};
    });
    if(id&&!all.length) return res.sendStatus(404);
    const row=id?all[0]:null, done=req.query.etat==='traite';
    const page=Math.min(10000,idOf(req.query.page)||1);
    all=all.filter(r=>!r.client_payment&&(r.cents<0||r.category==='remboursement'||r.invoice_id||r.booking_id||r.ignored||
      (!r.category&&(refundHint(r)||r.choices.length))) && Boolean(r.ignored||r.invoice_id||r.booking_id)===done);
    const link=linkedDocument(buyer,row);
    return render(req,res.status(status),'bank-octopus',{title:'Justificatifs bancaires',period,ready,rows:all.slice((page-1)*50,page*50),row,link,
      page,done,hasNext:all.length>page*50,previous:addDays(period.from,-1),next:period.to<now()?addDays(period.to,1):null,
      basePath:route,saved:false,errors:error?[error]:[]});
  }
  app.get(route,(req,res)=>show(req,res));
  app.get(route+'/:id',(req,res)=>show(req,res));
  app.post(route+'/:id',async(req,res)=>{
    const site=req.get('sec-fetch-site');
    let same=site==='same-origin';
    try{same ||= new URL(req.get('origin')).host===req.get('host');}catch{}
    if(site==='cross-site'||!same) return res.sendStatus(403);
    const {buyer,period}=scope(req), id=idOf(req.params.id);
    await refresh(period);
    const row=entries(buyer,period,id)[0];
    if(!id||!row) return res.sendStatus(404);
    if(!buyer||row.client_payment||(row.cents>0&&row.category&&row.category!=='remboursement')) return show(req,res,'Ce mouvement ne peut pas être associé ici.',409);
    const back=route+'?periode='+period.from;
    if(req.body?.action==='annuler') {
      dbUse(db=>db.prepare('DELETE FROM bank_octopus_reviews WHERE buyer=? AND bank_id=?').run(buyer,id));
      return redirect(req,res,back);
    }
    const chosen=documentKey(req.body?.document);
    const ignore=req.body?.action==='sans_document';
    const available=chosen&&candidates(buyer,period).exact(row).some(d=>chosen.booking?d.booking&&d.id===chosen.booking:!d.booking&&d.id===chosen.invoice);
    if(row.invoice_id||row.booking_id||row.ignored||(!ignore&&(req.body?.action!=='lier'||!available)))
      return show(req,res,'Ce rapprochement n’est plus disponible. Recharge le mouvement.',409);
    const changed=dbUse(db=>{
      db.exec('BEGIN IMMEDIATE');
      try {
        const conflict=db.prepare(`SELECT 1 FROM invoice_receipts WHERE bank_id=?
          UNION ALL SELECT 1 FROM bank_receipt_explanations WHERE bank_id=? AND category<>'remboursement'
          UNION ALL SELECT 1 FROM bank_octopus_sale_matches WHERE bank_id=?`).get(id,id,id);
        const stillValid=ignore||(chosen.invoice
          ? db.prepare(`SELECT 1 FROM peppol_purchase_invoices
            WHERE id=? AND buyer=? AND gross=? AND credit=? AND direction='purchase' AND day BETWEEN ? AND ?`)
            .get(chosen.invoice,buyer,-row.cents,Number(row.cents>0),addDays(row.day,-90),addDays(row.day,7))
          : db.prepare(`SELECT 1 FROM octopus_purchase_bookings
            WHERE id=? AND buyer=? AND gross=? AND credit=? AND day BETWEEN ? AND ?`)
            .get(chosen.booking,buyer,-row.cents,Number(row.cents>0),addDays(row.day,-90),addDays(row.day,7)));
        const count=(!conflict||row.cents<0)&&stillValid ? db.prepare(`INSERT OR IGNORE INTO bank_octopus_reviews (bank_id,buyer,invoice_id,booking_id)
          SELECT id,?,?,? FROM cashflow_movements WHERE id=? AND cents=?`)
          .run(buyer,ignore?null:chosen?.invoice||null,ignore?null:chosen?.booking||null,id,row.cents).changes : 0;
        if(count&&!ignore&&row.cents>0) db.prepare(`INSERT OR IGNORE INTO bank_receipt_explanations (bank_id,category,note)
          VALUES (?,'remboursement','')`).run(id);
        db.exec('COMMIT');
        return count;
      } catch(error) {db.exec('ROLLBACK');throw error;}
    });
    if(!changed) return show(req,res,'Ce document ou mouvement est déjà traité.',409);
    return redirect(req,res,back);
  });
  return {link:(id)=>dbUse(db=>{
    const row=db.prepare('SELECT invoice_id,booking_id FROM bank_octopus_reviews WHERE bank_id=? AND buyer=?').get(id,config().company||'');
    if(row?.invoice_id)return row.invoice_id;
    if(!row?.booking_id)return;
    const booking=db.prepare('SELECT reference FROM octopus_purchase_bookings WHERE id=?').get(row.booking_id);
    return booking?{booking:true,reference:booking.reference}:undefined;
  })};
}

module.exports={documentCandidates,amountWarnings,samePurchaseDocument,installBankOctopus};
