'use strict';

const {isValidISODate}=require('./format');

const REST='https://service.inaras.be/octopus-rest-api/v1';
const MAX_BYTES=6*1024*1024;
const relationNames=new Map();
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const dateOnly=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(v)?v.slice(0,10):'';
const purchaseJournal=key=>/^A[0-9]+$/.test(key);

function stamp(date=new Date()) {
  return date.toISOString().replace('T',' ').replace('Z','');
}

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

function bookingFrom(row,expectedDossier,bookyear,journalKey) {
  if(!row||row.journalKey!==journalKey||row.bookyearKey?.id!==bookyear||!positive(row.documentSequenceNr))return null;
  const day=dateOnly(row.documentDate), amount=typeof row.amount==='number'?row.amount:NaN;
  const cents=Math.round(amount*100);
  if(!isValidISODate(day)||row.currencyCode!=='EUR'||!Number.isSafeInteger(cents)||!cents||Math.abs(cents-amount*100)>1e-5)return null;
  const id=row.relationIdentificationServiceData?.relationKey?.id;
  const reference=typeof row.reference==='string'?row.reference.trim().slice(0,120):'';
  const comment=typeof row.comment==='string'?row.comment.trim().slice(0,120):'';
  return {
    dossier:expectedDossier,bookyear,journal:journalKey,sequence:row.documentSequenceNr,day,
    reference:reference||comment||journalKey+'/'+row.documentSequenceNr,comment,
    gross:cents,credit:cents<0?1:0,relationId:positive(id)?id:null,supplier:'',
  };
}

async function listPurchaseBookings({
  fetchImpl=globalThis.fetch,clientId,user,password,expectedDossier,
  from,to,cursor=null,loadedBookyears=[],knownRelations=new Map(),
}={}) {
  if(!positive(expectedDossier)||!isValidISODate(from)||!isValidISODate(to)||from>to)
    return {error:'Période ou dossier Octopus invalide.'};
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
    const base='/dossiers/'+expectedDossier, headers={dossierToken};
    const years=await call(base+'/bookyears',headers);
    if(!Array.isArray(years)) return {error:'Octopus n’a pas renvoyé une liste d’exercices exploitable.'};
    const overlapping=years.filter(y=>positive(y?.bookyearKey?.id)&&isValidISODate(dateOnly(y.startDate))
      &&dateOnly(y.startDate)<=to&&(!isValidISODate(dateOnly(y.endDate))||dateOnly(y.endDate)>=from));
    const loaded=new Set((loadedBookyears||[]).map(Number).filter(positive));
    const missing=overlapping.filter(y=>!loaded.has(y.bookyearKey.id));
    const bookings=[], journalKeys=[], inventoryErrors=[];
    const nextCursor=stamp();
    const modified=async(bookyearId,journalKey,since,allow404)=>{
      const query=new URLSearchParams({bookyearId:String(bookyearId),modifiedTimeStamp:since});
      if(journalKey)query.set('journalKey',journalKey);
      const raw=await call(base+'/buysellbookings/modified?'+query,headers,'GET',undefined,allow404);
      if(!Array.isArray(raw))throw Error('Liste Octopus non exploitable.');
      return raw;
    };
    if(cursor&&!missing.length) {
      const raw=await modified(-1,null,cursor,true);
      for(const row of raw) {
        const journalKey=typeof row?.journalKey==='string'?row.journalKey:'';
        const bookyear=row?.bookyearKey?.id;
        if(!purchaseJournal(journalKey)||!positive(bookyear))continue;
        const booking=bookingFrom(row,expectedDossier,bookyear,journalKey);
        if(booking)bookings.push(booking);
      }
    } else {
      for(const year of missing.length?missing:overlapping) {
        const bookyear=year.bookyearKey.id;
        const journals=await call(base+'/bookyears/'+bookyear+'/journals',headers,'GET',undefined,true);
        if(!Array.isArray(journals)||journals.some(j=>!j||typeof j.journalKey!=='string'||j.bookyearKey?.id!==bookyear))
          return {error:'Octopus n’a pas renvoyé une liste de journaux exploitable.'};
        const keys=[...new Set(journals.map(j=>j.journalKey).filter(purchaseJournal))];
        if(keys.length>8)return {error:'Trop de journaux d’achats Octopus pour une seule lecture.'};
        journalKeys.push(...keys);
        for(const journalKey of keys) {
          let raw;
          try { raw=await modified(bookyear,journalKey,'1980-01-01 00:00:00.000',true); }
          catch { inventoryErrors.push(journalKey); continue; }
          for(const row of raw) {
            const booking=bookingFrom(row,expectedDossier,bookyear,journalKey);
            if(booking)bookings.push(booking);
          }
        }
        loaded.add(bookyear);
      }
      if(cursor) {
        const raw=await modified(-1,null,cursor,true);
        for(const row of raw) {
          const journalKey=typeof row?.journalKey==='string'?row.journalKey:'';
          const bookyear=row?.bookyearKey?.id;
          if(!purchaseJournal(journalKey)||!positive(bookyear)||!loaded.has(bookyear))continue;
          const booking=bookingFrom(row,expectedDossier,bookyear,journalKey);
          if(booking)bookings.push(booking);
        }
      }
    }
    const ids=[...new Set(bookings.map(b=>b.relationId).filter(Boolean))];
    for(let i=0;i<Math.min(ids.length,80);i+=6)await Promise.all(ids.slice(i,i+6).map(async id=>{
      const cached=knownRelations.get(id)||relationNames.get(expectedDossier+':'+id);
      if(typeof cached==='string'&&cached)return;
      if(cached?.until>Date.now())return;
      try{
        const data=await call(base+'/relations?'+new URLSearchParams({relationId:String(id)}),headers,'GET',undefined,true,3000);
        const exact=Array.isArray(data)?data.filter(r=>r?.relationIdentificationServiceData?.relationKey?.id===id):[];
        const r=exact.length===1?exact[0]:null;
        const name=r&&typeof r.name==='string'?[r.name,r.firstName].filter(s=>typeof s==='string'&&s.trim()).join(' ').trim().slice(0,120):'';
        if(relationNames.size>=500)relationNames.delete(relationNames.keys().next().value);
        relationNames.set(expectedDossier+':'+id,{name,until:Date.now()+3600000});
      }catch{/* Le nom manquant laisse le rapprochement sur le montant. */}
    }));
    for(const booking of bookings) {
      const known=knownRelations.get(booking.relationId);
      const cached=relationNames.get(expectedDossier+':'+booking.relationId);
      booking.supplier=(typeof known==='string'&&known)||(cached?.until>Date.now()&&cached.name)||'';
    }
    return {bookings,journalKeys,inventoryErrors,cursor:nextCursor,loadedBookyears:[...loaded],incremental:Boolean(cursor&&!missing.length)};
  } catch(e) {
    return {error:/^Octopus a refusé la lecture/.test(e?.message||'')?e.message:'Impossible de lire les journaux d’achats Octopus.'};
  }
}

module.exports={listPurchaseBookings,stamp};
