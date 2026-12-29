'use strict';

const {DatabaseSync}=require('node:sqlite');
const {randomBytes}=require('node:crypto');
const {localHistoricalInvoice}=require('./credit-notes');
const {addDays,isValidISODate,todayISO}=require('./format');
const {vatQuarter}=require('./dashboard');
const {historicalSaleKey,listHistoricalSales}=require('./octopus-sales-bulk');

function compareAccountingPayments(rows,entries,journals) {
  const identities=new Map(), byRef=new Map(), byAmount=new Map(), bankRefs=new Map(), bankAmounts=new Map();
  const add=(m,key,value)=>{if(!m.has(key))m.set(key,[]);m.get(key).push(value);};
  const source=row=>row.cents>0?'V':'A';
  for(const entry of entries)add(identities,historicalSaleKey(entry),entry);
  for(const [key,items] of identities){
    if(items.length!==1)continue;
    const d=items[0],j=d.journal[0];
    if(d.hash)add(byRef,j+':'+d.hash,d);
    add(byAmount,j+':'+d.cents,d);
  }
  for(const row of rows) {
    if(row.done||row.category)continue;
    const j=source(row);
    if(row.sales_ref_hash)add(bankRefs,j+':'+row.sales_ref_hash,row);
    add(bankAmounts,j+':'+Math.abs(row.cents),row);
  }
  return rows.map(row=>{
    if(row.done)return {row,status:'linked'};
    if(row.category)return {row,status:'classified'};
    const j=source(row), amount=Math.abs(row.cents);
    if(!journals.some(k=>k[0]===j))return {row,status:'source'};
    const ref=row.sales_ref_hash?j+':'+row.sales_ref_hash:'';
    const docs=byRef.get(ref)||[];
    if(docs.length===1&&bankRefs.get(ref)?.length===1) {
      const doc=docs[0];
      return {row,doc,status:doc.cents===amount?'found':'difference'};
    }
    const key=j+':'+amount, candidates=byAmount.get(key)||[];
    if(candidates.length===1&&bankAmounts.get(key)?.length===1)
      return {row,doc:candidates[0],status:'possible'};
    return {row,status:docs.length||candidates.length?'possible':'unfound'};
  });
}

function normalizedParty(value) {
  const name=String(value||'').normalize('NFD').replace(/\p{M}/gu,'').toUpperCase()
    .replace(/[^A-Z0-9]+/g,' ').trim().split(/\s+/)
    .filter(x=>!['SA','SRL','SPRL','BV','NV','ASBL','SAS','SASU','LTD'].includes(x)).join(' ');
  return name.length>=4&&!/^(?:N A|CLIENTS?|CLIENTS? DIVERS|DIVERS|CLIENT NON ASSUJETTIS|FOURNISSEURS? DIVERS)$/.test(name)?name:'';
}
function exactAccountingMatches(rows,entries,usedKeys,local) {
  const docs=new Map(),payments=new Map();
  const add=(m,key,value)=>{if(!m.has(key))m.set(key,[]);m.get(key).push(value);};
  const key=(side,cents,party)=>side+':'+cents+':'+party;
  const ids=new Map();
  for(const d of entries) {
    const party=normalizedParty(d.partyName);
    add(ids,historicalSaleKey(d),d);
    if(party)add(docs,key(d.journal[0],d.cents,party),d);
  }
  for(const row of rows) {
    const party=normalizedParty(row.payee);
    if(party)add(payments,key(row.cents>0?'V':'A',Math.abs(row.cents),party),row);
  }
  const exact=[];
  for(const [k,bankRows] of payments){
    if(bankRows.length!==1||docs.get(k)?.length!==1)continue;
    const bank=bankRows[0],sale=docs.get(k)[0],docKey=historicalSaleKey(sale);
    if(bank.done||bank.category||ids.get(docKey).length!==1||usedKeys.has(docKey)||
      (sale.journal.startsWith('V')&&localHistoricalInvoice(sale,local))||
      sale.day>bank.day||sale.day<addDays(bank.day,-45)||
      (sale.hash&&bank.sales_ref_hash&&sale.hash!==bank.sales_ref_hash))continue;
    exact.push({bank,sale,key:docKey,method:'audit'});
  }
  return exact;
}
function sameOrigin(req) {
  const origin=req.get('origin'),site=req.get('sec-fetch-site');
  return site?site==='same-origin':Boolean(origin&&['http://','https://'].some(s=>origin===s+req.get('host')));
}

function installAccountingCheck(app,{file,render,salesConfig,credits,read=listHistoricalSales,now=Date.now}) {
  const endpoint='/banque/verification-comptable';
  let scanning=false,last=0;
  const previews=new Map();
  const periodOptions=today=>{
    const values=[vatQuarter(today)];
    while(values.length<5)values.push(vatQuarter(addDays(values.at(-1).from,-1)));
    return values;
  };
  function page(req,res,data={},status=200) {
    const periods=periodOptions(todayISO());
    return render(req,res.status(status).set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}),'accounting-check',{
      title:'Vérification factures comptable',periods,period:periods[0],backUrl:'/',available:Boolean(salesConfig()),
      report:null,errors:[],saved:false,...data,
    });
  }
  app.get(endpoint,(req,res)=>page(req,res));
  app.post(endpoint,async(req,res)=>{
    if(!sameOrigin(req))return res.sendStatus(403);
    const c=salesConfig(),today=todayISO();
    if(!c)return page(req,res,{errors:['Le dossier Octopus n’est pas reconnu.']},409);
    const period=periodOptions(today).find(p=>p.from===req.body?.period);
    if(!period||!isValidISODate(period.from))return page(req,res,{errors:['Choisis un trimestre.']},400);
    if(scanning||(last&&now()-last<30000))return page(req,res,{period,errors:['Une vérification vient d’être lancée. Réessaie dans un instant.']},429);
    scanning=true;last=now();
    try {
      const from=period.from,to=period.to<today?period.to:today;
      const sql=new DatabaseSync(file,{readOnly:true});let rows;
      try{
        sql.exec('PRAGMA busy_timeout=5000');
        rows=sql.prepare(`SELECT m.id,m.day,m.cents,m.payee,m.label,m.signature,m.sales_ref_hash,e.category,os.journal AS linkedJournal,os.sequence AS linkedSequence,
          (p.cents=m.cents OR os.bank_id IS NOT NULL OR r.invoice_id IS NOT NULL OR r.booking_id IS NOT NULL) AS done
          FROM cashflow_movements m
          LEFT JOIN bank_receipt_explanations e ON e.bank_id=m.id
          LEFT JOIN invoice_receipts p ON p.bank_id=m.id
          LEFT JOIN bank_octopus_sale_matches os ON os.bank_id=m.id
          LEFT JOIN bank_octopus_reviews r ON r.bank_id=m.id
          WHERE m.day BETWEEN ? AND ? AND m.cents<>0 ORDER BY m.day DESC,m.id DESC LIMIT 2001`).all(from,to);
      }finally{sql.close();}
      if(!rows.length)return page(req,res,{period,errors:['Aucun mouvement importé pour ce trimestre. Ajoute d’abord un extrait CSV dans Banque.']});
      if(rows.length>2000)return page(req,res,{period,errors:['Plus de 2 000 mouvements sur cette période. La vérification ne montre pas de résultat incomplet.']},409);
      const result=await read({...c,year:Number(period.from.slice(0,4)),before:addDays(today,1),
        allJournals:true,includePurchases:true,includeUnreferenced:true,
        nameAmounts:new Set(rows.filter(r=>!r.done&&!r.category&&r.payee).map(r=>r.cents))});
      if(result.error)return page(req,res,{period,errors:[result.error]},502);
      const reviewed=compareAccountingPayments(rows,result.sales,result.journalKeys);
      const counts={A:0,V:0};
      for(const doc of result.sales)if(doc.day>=from&&doc.day<=to)counts[doc.journal[0]]++;
      const exact=credits?exactAccountingMatches(rows,result.sales,credits.historicalKeys(),credits.historicalLocalInvoices()).slice(0,50):[];
      const token=exact.length?randomBytes(32).toString('hex'):'';
      for(const [id,p] of previews)if(p.expire<=now())previews.delete(id);
      const report={reviewed,counts,journals:result.journalKeys,exact,token,linked:0};
      if(token) {
        if(previews.size>=15)previews.delete(previews.keys().next().value);
        previews.set(token,{period,report,expectedDossier:c.expectedDossier,expire:now()+5*60000});
      }
      return page(req,res,{period,report});
    }catch{
      return page(req,res,{period,errors:['Impossible de comparer les extraits et Octopus. Aucune donnée n’a été modifiée.']},502);
    }finally{scanning=false;}
  });
  app.post(endpoint+'/confirmer',(req,res)=>{
    if(!sameOrigin(req))return res.sendStatus(403);
    const token=typeof req.body?.batch==='string'?req.body.batch:'';
    const p=previews.get(token);
    if(!p||p.expire<=now()||p.expectedDossier!==salesConfig()?.expectedDossier)
      return page(req,res,{errors:['Le résultat a expiré. Relance la vérification.']},409);
    previews.delete(token);
    try {
      if(!credits.matchHistoricalSales(p.report.exact))
        return page(req,res,{period:p.period,errors:['Un mouvement a changé. Aucun lien du lot n’a été enregistré.']},409);
      const confirmed=new Map(p.report.exact.map(x=>[x.bank.id,x.sale]));
      const reviewed=p.report.reviewed.map(e=>{
        const linked=confirmed.get(e.row.id);
        return linked?{...e,status:'linked',row:{...e.row,linkedJournal:linked.journal,linkedSequence:linked.sequence}}:e;
      });
      return page(req,res,{period:p.period,report:{...p.report,reviewed,exact:[],token:'',linked:confirmed.size}});
    }catch{
      return page(req,res,{period:p.period,errors:['Aucun lien du lot n’a été enregistré. Relance la vérification.']},409);
    }
  });
  app.post(endpoint+'/annuler',(req,res)=>{
    if(!sameOrigin(req))return res.sendStatus(403);
    const id=typeof req.body?.id==='string'&&/^[1-9]\d{0,14}$/.test(req.body.id)?Number(req.body.id):0;
    if(!id||!credits?.unlinkAccountingPurchase(id))return page(req,res,{errors:['Ce lien d’achat n’existe plus.']},404);
    return page(req,res,{saved:true});
  });
}
module.exports={installAccountingCheck,compareAccountingPayments,exactAccountingMatches};
