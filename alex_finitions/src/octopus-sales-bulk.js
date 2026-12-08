'use strict';

const { bankSalesReference, invoiceNumberKeys, invoiceBankHash }=require('./bank-references');
const { isValidISODate }=require('./format');
const REST='https://service.inaras.be/octopus-rest-api/v1';
const MAX_BYTES=6*1024*1024;
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const dateOnly=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(v)?v.slice(0,10):'';

async function readJson(response) {
  if(!response.body)throw Error('Réponse vide.');
  if(Number(response.headers.get('content-length'))>MAX_BYTES)throw Error('Réponse trop longue.');
  const buffers=[];let n=0;
  for await(const chunk of response.body) {
    n+=chunk.length;
    if(n>MAX_BYTES) throw Error('Réponse trop longue.');
    buffers.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(buffers).toString('utf8'));
}

async function listHistoricalSales({fetchImpl=globalThis.fetch,clientId,user,password,expectedDossier,year,journal,before}) {
  if(!positive(expectedDossier)||!positive(journal)||!Number.isInteger(year)||year<2000||year>2100||!isValidISODate(before))
    return {error:'Choisis un exercice, un journal et une date de démarrage valides.'};
  const call=async(path,headers={},method='GET',body)=>{
    const res=await fetchImpl(REST+path,{method,body,redirect:'error',signal:AbortSignal.timeout(10000),headers:{Accept:'application/json',...headers}});
    if(!res.ok) throw Error('Octopus a refusé la lecture ou la connexion (HTTP '+res.status+').');
    return readJson(res);
  };
  try {
    const auth=await call('/authentication',{softwareHouseUuid:clientId,'Content-Type':'application/json'},'POST',JSON.stringify({user,password}));
    if(typeof auth.token!=='string'||!auth.token) return {error:'Connexion Octopus non confirmée.'};
    const sess=await call('/dossiers?'+new URLSearchParams({dossierId:String(expectedDossier)}),{Token:auth.token},'POST');
    const dossierToken=sess.Dossiertoken??sess.dossierToken;
    if(typeof dossierToken!=='string'||!dossierToken) return {error:'Accès au dossier Octopus non confirmé.'};
    const base='/dossiers/'+expectedDossier;
    const years=await call(base+'/bookyears',{dossierToken});
    const selected=Array.isArray(years)?years.filter(y=>dateOnly(y.startDate).startsWith(year+'-')&&positive(y.bookyearKey?.id)):[];
    if(selected.length!==1)return {error:'Impossible d’identifier un exercice Octopus unique pour cette année.'};
    const bookyear=selected[0].bookyearKey.id,journalKey='V'+journal;
    const raw=await call(base+'/buysellbookings/modified?'+new URLSearchParams({
      bookyearId:String(bookyear),journalKey,modifiedTimeStamp:'1980-01-01 00:00:00.000',
    }),{dossierToken});
    if(!Array.isArray(raw))return {error:'Octopus n’a pas renvoyé une liste de ventes exploitable.'};
    const sales=[];
    for (const r of raw) {
      if(!r||r.journalKey!==journalKey||r.bookyearKey?.id!==bookyear||!positive(r.documentSequenceNr))continue;
      const day=dateOnly(r.documentDate), amount=typeof r.amount==='number'?r.amount:NaN;
      const cents=Math.round(amount*100);
      if(!isValidISODate(day)||day>=before||r.currencyCode!=='EUR'||!Number.isSafeInteger(cents)||cents<=0||Math.abs(cents-amount*100)>1e-5)continue;
      const reference=String(r.reference||'').slice(0,180);
      // The reference and comment sometimes repeat the same invoice number.
      const refs=[reference,String(r.comment||'').slice(0,180)];
      const hash=bankSalesReference(refs.join(' '));
      const numberKeys=invoiceNumberKeys(refs.join(' '));
      if(hash)sales.push({dossier:expectedDossier,bookyear,journal:journalKey,sequence:r.documentSequenceNr,day,cents,hash,numberKeys});
    }
    return {sales};
  } catch(e) {
    return {error:/^Octopus a refusé la lecture/.test(e?.message||'')?e.message:'Impossible de lire la liste des anciennes ventes Octopus.'};
  }
}

function proposeHistoricalSales(rows,sales,localNumbers,priorKeys) {
  const local=new Set(localNumbers.flatMap(invoiceNumberKeys));
  const keyed=s=>[s.dossier,s.bookyear,s.journal,s.sequence].join(':');
  const add=(map,key,row)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(row);};
  const byBank=new Map(),bySale=new Map(),ids=new Map();
  for(const row of rows) if(row.sales_ref_hash) add(byBank,row.sales_ref_hash,row);
  for(const sale of sales){add(bySale,sale.hash,sale);add(ids,keyed(sale),sale);}
  const proposals=[];
  for(const [hash,entries] of byBank) {
    const choices=bySale.get(hash);
    if(entries.length!==1||choices?.length!==1)continue;
    const [row]=entries,[sale]=choices;
    const key=keyed(sale);
    if(ids.get(key).length!==1||priorKeys.has(key)||sale.numberKeys.some(n=>local.has(n))||row.cents!==sale.cents||row.day<sale.day)continue;
    if(row.invoice_ref_hash&&localNumbers.some(n=>invoiceBankHash(n)===row.invoice_ref_hash))continue;
    proposals.push({bank:row,sale,key});
  }
  return proposals;
}

module.exports={listHistoricalSales,proposeHistoricalSales};
