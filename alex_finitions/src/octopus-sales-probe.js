'use strict';

const REST='https://service.inaras.be/octopus-rest-api/v1';
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const dateOnly=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(v)?v.slice(0,10):'';

async function probeSalesJournal({fetchImpl=globalThis.fetch,clientId,user,password,expectedDossier,year,journal,sequence}) {
  if(!expectedDossier||!positive(expectedDossier)) return {status:'sales-no-dossier'};
  if(!Number.isInteger(year)||year<2000||year>2100||!positive(journal)||!positive(sequence))
    return {status:'sales-input'};
  const request=(path,headers={},method='GET',body)=>fetchImpl(REST+path,{
    method,body,redirect:'error',signal:AbortSignal.timeout(7000),headers:{Accept:'application/json',...headers},
  });
  const denied=r=>[401,403].includes(r.status);
  const apiResult=(r,step)=>({status:denied(r)?'sales-denied':'sales-error',step,http:r.status});
  try {
    const auth=await request('/authentication',{softwareHouseUuid:clientId,'Content-Type':'application/json'},'POST',JSON.stringify({user,password}));
    if(!auth.ok) return apiResult(auth,'connexion');
    const {token}=await auth.json();
    if(typeof token!=='string'||!token) return {status:'sales-error',step:'connexion'};
    const connection=await request('/dossiers?'+new URLSearchParams({dossierId:String(expectedDossier)}),{Token:token},'POST');
    if(!connection.ok) return apiResult(connection,'dossier');
    const session=await connection.json();
    const dossierToken=session.Dossiertoken??session.dossierToken;
    if(typeof dossierToken!=='string'||!dossierToken) return {status:'sales-error',step:'dossier'};
    const dossier='/dossiers/'+expectedDossier;
    const years=await request(dossier+'/bookyears',{dossierToken});
    if(!years.ok) return apiResult(years,'exercices');
    const list=await years.json();
    const matches=Array.isArray(list)?list.filter(y=>dateOnly(y.startDate).startsWith(year+'-')&&positive(y.bookyearKey?.id)):[];
    if(matches.length!==1) return {status:'sales-year'};
    const bookyearId=matches[0].bookyearKey.id;
    const journalResponse=await request(dossier+'/bookyears/'+bookyearId+'/journals/V/'+journal,{dossierToken});
    if(!journalResponse.ok) return apiResult(journalResponse,'journal des ventes');
    const data=await journalResponse.json();
    const key=data?.commonJournalServiceData?.journalKeyServiceData;
    if(key?.journalTypeCode!=='V'||key.sequenceNumber!==journal) return {status:'sales-error',step:'journal des ventes'};
    const query=new URLSearchParams({bookyearId:String(bookyearId),journalKey:'V'+journal,documentSeqNr:String(sequence)});
    const booking=await request(dossier+'/buysellbookings?'+query,{dossierToken});
    if(booking.status===404) return {status:'sales-booking-not-found',journal,sequence};
    if(!booking.ok) return {...apiResult(booking,'écriture de vente'),journal};
    const b=await booking.json();
    if(b.journalKey!=='V'+journal||b.documentSequenceNr!==sequence||!dateOnly(b.documentDate))
      return {status:'sales-error',step:'écriture de vente',journal};
    return {status:'sales-ready',journal,sequence,day:dateOnly(b.documentDate),
      amount:Number.isFinite(b.amount)&&Number.isSafeInteger(Math.round(b.amount*100))?Math.round(b.amount*100):null,
      currency:/^[A-Z]{3}$/.test(b.currencyCode||'')?b.currencyCode:''};
  } catch {
    return {status:'sales-error'};
  }
}

module.exports={probeSalesJournal};
