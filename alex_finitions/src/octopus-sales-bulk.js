'use strict';

const { bankSalesReference, invoiceNumberKeys, invoiceBankHash }=require('./bank-references');
const { isValidISODate }=require('./format');
const ignoredNames=new Set('monsieur madame client clients assujetti assujettis divers facture factures invoice paiement acompte solde virement communication reference srl sprl sa asbl bv nv sas sasu sc se ltd compagnie'.split(' '));
function nameParts(value) {
  return String(value||'').slice(0,200).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    .match(/[a-z]+/g)?.filter(word=>word.length>=4&&!ignoredNames.has(word))||[];
}
function oneEdit(a,b) {
  if(Math.abs(a.length-b.length)>1)return false;
  if(a.length>b.length)[a,b]=[b,a];
  let i=0,j=0,edits=0;
  while(i<a.length&&j<b.length) {
    if(a[i]===b[j]){i++;j++;continue;}
    if(++edits>1)return false;
    if(a.length===b.length)i++;
    j++;
  }
  return edits+(b.length-j)<=1;
}
function similarName(a,b) {
  const x=nameParts(a),y=nameParts(b);
  return x.some(i=>y.some(j=>i===j||(i.length>=5&&j.length>=5&&oneEdit(i,j))));
}
const REST='https://service.inaras.be/octopus-rest-api/v1';
const MAX_BYTES=6*1024*1024;
const relationNames=new Map();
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

async function listHistoricalSales({fetchImpl=globalThis.fetch,clientId,user,password,expectedDossier,year,journal,before,includeUnreferenced=false,allJournals=false,includePurchases=false,nameAmounts=null,inventoryFrom=null}) {
  if(!positive(expectedDossier)||(!allJournals&&!positive(journal))||!Number.isInteger(year)||year<2000||year>2100||!isValidISODate(before))
    return {error:'Choisis un exercice, un journal et une date de démarrage valides.'};
  const call=async(path,headers={},method='GET',body,emptyOn404=false,timeout=10000)=>{
    const res=await fetchImpl(REST+path,{method,body,redirect:'error',signal:AbortSignal.timeout(timeout),headers:{Accept:'application/json',...headers}});
    if(res.status===404&&emptyOn404)return [];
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
    const bookyear=selected[0].bookyearKey.id;
    let journalKeys=['V'+journal];
    if(allJournals) {
      const journals=await call(base+'/bookyears/'+bookyear+'/journals',{dossierToken},'GET',undefined,true);
      if(!Array.isArray(journals)||journals.some(j=>!j||typeof j.journalKey!=='string'||j.bookyearKey?.id!==bookyear))
        return {error:'Octopus n’a pas renvoyé une liste de journaux exploitable.'};
      journalKeys=[...new Set(journals.map(j=>j.journalKey).filter(key=>(includePurchases?/^[AV][0-9]+$/:/^V[0-9]+$/).test(key)))];
      if(journalKeys.length>16)return {error:'Trop de journaux Octopus pour une seule lecture. Choisis un journal précis.'};
    }
    const sales=[], inventoryErrors=[];
    for(const journalKey of journalKeys) {
      let raw;
      try {
        raw=await call(base+'/buysellbookings/modified?'+new URLSearchParams({
          bookyearId:String(bookyear),journalKey,modifiedTimeStamp:'1980-01-01 00:00:00.000',
        }),{dossierToken},'GET',undefined,allJournals);
        if(!Array.isArray(raw))throw Error('Liste Octopus non exploitable.');
      } catch(error) {
        if(!inventoryFrom)throw error;
        inventoryErrors.push(journalKey);
        continue;
      }
      for (const r of raw) {
        if(!r||r.journalKey!==journalKey||r.bookyearKey?.id!==bookyear||!positive(r.documentSequenceNr))continue;
        const day=dateOnly(r.documentDate), amount=typeof r.amount==='number'?r.amount:NaN;
        const cents=Math.round(amount*100);
        if(inventoryFrom) {
          if(!isValidISODate(day)||day<inventoryFrom||day>=before)continue;
          const id=r.relationIdentificationServiceData?.relationKey?.id;
          sales.push({dossier:expectedDossier,bookyear,journal:journalKey,sequence:r.documentSequenceNr,day,
            reference:typeof r.reference==='string'?r.reference.trim().slice(0,120):'',
            comment:typeof r.comment==='string'?r.comment.trim().slice(0,120):'',
            currency:typeof r.currencyCode==='string'&&/^[A-Z]{3}$/.test(r.currencyCode)?r.currencyCode:'',
            inventoryAmount:Number.isFinite(amount)&&Math.abs(amount)<=999999999 ? amount : null,
            relationId:positive(id)?id:null});
          continue;
        }
        if(!isValidISODate(day)||day>=before||r.currencyCode!=='EUR'||!Number.isSafeInteger(cents)||cents<=0||Math.abs(cents-amount*100)>1e-5)continue;
        const reference=String(r.reference||'').slice(0,180);
        // The reference and comment sometimes repeat the same invoice number.
        const refs=[reference,String(r.comment||'').slice(0,180)];
        const hash=bankSalesReference(refs.join(' '));
        const numberKeys=invoiceNumberKeys(refs.join(' '));
        if(hash||includeUnreferenced) {
          const sale={dossier:expectedDossier,bookyear,journal:journalKey,sequence:r.documentSequenceNr,day,cents,hash,numberKeys};
          if(includeUnreferenced) sale.label=(refs[1].trim()||reference.trim()).slice(0,120);
          if(nameAmounts?.has(journalKey.startsWith('A')?-cents:cents)) {
            const id=r.relationIdentificationServiceData?.relationKey?.id;
            if(positive(id))sale.relationId=id;
          }
          sales.push(sale);
        }
      }
    }
    if(nameAmounts||inventoryFrom) {
      const ids=[...new Set(sales.map(s=>s.relationId).filter(Boolean))];
      // Targeted reads only. An unavailable name leaves an item for manual review.
      for(let i=0;i<Math.min(ids.length,60);i+=6)await Promise.all(ids.slice(i,i+6).map(async id=>{
        const key=expectedDossier+':'+id,cached=relationNames.get(key);
        if(cached?.until>Date.now())return;
        try{
          const data=await call(base+'/relations?'+new URLSearchParams({relationId:String(id)}),{dossierToken},'GET',undefined,true,3000);
          const exact=Array.isArray(data)?data.filter(r=>r?.relationIdentificationServiceData?.relationKey?.id===id):[];
          const r=exact.length===1?exact[0]:null;
          const name=r&&typeof r.name==='string'?[r.name,r.firstName].filter(s=>typeof s==='string'&&s.trim()).join(' ').trim().slice(0,120):'';
          if(relationNames.size>=500)relationNames.delete(relationNames.keys().next().value);
          relationNames.set(key,{name,until:Date.now()+3600000});
        }catch{/* Leave the document unconfirmed. */}
      }));
      for(const doc of sales) {
        const name=relationNames.get(expectedDossier+':'+doc.relationId);
        if(name?.until>Date.now()&&name.name)doc.partyName=name.name;
        delete doc.relationId;
      }
    }
    return inventoryFrom?{sales,journalKeys,inventoryErrors}:includePurchases?{sales,journalKeys}:{sales};
  } catch(e) {
    return {error:/^Octopus a refusé la lecture/.test(e?.message||'')?e.message:'Impossible de lire la liste des anciennes ventes Octopus.'};
  }
}

const historicalSaleKey=s=>[s.dossier,s.bookyear,s.journal,s.sequence].join(':');

function proposeHistoricalSales(rows,sales,localNumbers,priorKeys,{names=false}={}) {
  const local=new Set(localNumbers.flatMap(invoiceNumberKeys));
  const add=(map,key,row)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(row);};
  const byBank=new Map(),bySale=new Map(),ids=new Map();
  for(const row of rows) if(row.sales_ref_hash) add(byBank,row.sales_ref_hash,row);
  for(const sale of sales){if(sale.hash)add(bySale,sale.hash,sale);add(ids,historicalSaleKey(sale),sale);}
  const proposals=[];
  for(const [hash,entries] of byBank) {
    const choices=bySale.get(hash);
    if(entries.length!==1||choices?.length!==1)continue;
    const [row]=entries,[sale]=choices;
    const key=historicalSaleKey(sale);
    if(ids.get(key).length!==1||priorKeys.has(key)||sale.numberKeys.some(n=>local.has(n))||row.cents!==sale.cents||row.day<sale.day)continue;
    if(row.invoice_ref_hash&&localNumbers.some(n=>invoiceBankHash(n)===row.invoice_ref_hash))continue;
    proposals.push({bank:row,sale,key});
  }
  if(names) {
    const usedRows=new Set(proposals.map(p=>p.bank.id)), usedSales=new Set(proposals.map(p=>p.key));
    const bankMatches=new Map(),saleMatches=new Map(),amounts=new Map();
    for(const sale of sales) {
      const key=historicalSaleKey(sale);
      if(usedSales.has(key)||ids.get(key).length!==1||priorKeys.has(key)||sale.numberKeys.some(n=>local.has(n))||!sale.label
        ||(sale.hash&&byBank.has(sale.hash)))continue;
      add(amounts,sale.cents,sale);
    }
    for(const bank of rows) {
      if(usedRows.has(bank.id)||bySale.has(bank.sales_ref_hash)||
        (bank.invoice_ref_hash&&localNumbers.some(n=>invoiceBankHash(n)===bank.invoice_ref_hash)))continue;
      for(const sale of amounts.get(bank.cents)||[]) {
        if(bank.day<sale.day||!similarName(bank.payee,sale.label))continue;
        const key=historicalSaleKey(sale),candidate={bank,sale,key,method:'name'};
        add(bankMatches,bank.id,candidate);
        add(saleMatches,key,candidate);
      }
    }
    for(const choices of bankMatches.values())
      if(choices.length===1&&saleMatches.get(choices[0].key).length===1) proposals.push(choices[0]);
  }
  return proposals;
}

module.exports={listHistoricalSales,proposeHistoricalSales,historicalSaleKey};
