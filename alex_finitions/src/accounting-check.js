'use strict';

const {DatabaseSync}=require('node:sqlite');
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

function installAccountingCheck(app,{file,render,salesConfig,read=listHistoricalSales,now=Date.now}) {
  const endpoint='/banque/verification-comptable';
  let scanning=false,last=0;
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
    const origin=req.get('origin'),site=req.get('sec-fetch-site');
    if(site?site!=='same-origin':!origin||!['http://','https://'].some(s=>origin===s+req.get('host')))return res.sendStatus(403);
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
        rows=sql.prepare(`SELECT m.id,m.day,m.cents,m.payee,m.label,m.sales_ref_hash,e.category,
          (p.cents=m.cents OR os.bank_id IS NOT NULL OR r.invoice_id IS NOT NULL) AS done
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
        allJournals:true,includePurchases:true,includeUnreferenced:true});
      if(result.error)return page(req,res,{period,errors:[result.error]},502);
      const reviewed=compareAccountingPayments(rows,result.sales,result.journalKeys);
      const counts={A:0,V:0};
      for(const doc of result.sales)if(doc.day>=from&&doc.day<=to)counts[doc.journal[0]]++;
      return page(req,res,{period,report:{reviewed,counts,journals:result.journalKeys}});
    }catch{
      return page(req,res,{period,errors:['Impossible de comparer les extraits et Octopus. Aucune donnée n’a été modifiée.']},502);
    }finally{scanning=false;}
  });
}
module.exports={installAccountingCheck,compareAccountingPayments};
