'use strict';

const { isValidISODate }=require('./format');
const {previewCoda}=require('./coda-preview');
const REST='https://service.inaras.be/octopus-rest-api/v1';
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const day=value=>typeof value==='string'?value.slice(0,10):'';

async function probeFinancialJournal({fetchImpl=globalThis.fetch,clientId,user,password,expectedDossier,today,bankRows}) {
  if(!positive(expectedDossier)||!isValidISODate(today))return {status:'bank-no-dossier'};
  let step='connexion';
  const limit=6*1024*1024;
  async function get(url,headers={},method='GET',body) {
    const res=await fetchImpl(REST+url,{method,headers:{Accept:'application/json',...headers},body,redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!res.ok) throw Object.assign(new Error('Lecture indisponible'),{http:res.status});
    if(!res.body || Number(res.headers.get('content-length'))>limit)throw Error('Réponse indisponible');
    const parts=[];let size=0;
    for await(const b of res.body){size+=b.length;if(size>limit)throw Error('Réponse trop longue');parts.push(Buffer.from(b));}
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  }
  try {
    const auth=await get('/authentication',{softwareHouseUuid:clientId,'Content-Type':'application/json'},'POST',JSON.stringify({user,password}));
    if(typeof auth?.token!=='string'||!auth.token)throw Error('Connexion inconnue');
    step='dossier';
    const ses=await get('/dossiers?'+new URLSearchParams({dossierId:String(expectedDossier)}),{Token:auth.token},'POST');
    const token=ses?.Dossiertoken??ses?.dossierToken;
    if(typeof token!=='string'||!token)throw Error('Dossier inconnu');
    const base='/dossiers/'+expectedDossier, headers={dossierToken:token};
    step='exercice';
    const fiscal=await get(base+'/bookyears',headers);
    if(!Array.isArray(fiscal))throw Error('Exercices inconnus');
    const matches=fiscal.filter(x=>x&&isValidISODate(day(x.startDate))&&day(x.startDate)<=today
      &&(isValidISODate(day(x.endDate))?today<=day(x.endDate):day(x.startDate).slice(0,4)===today.slice(0,4))&&positive(x.bookyearKey?.id));
    if(matches.length!==1)return {status:'bank-year'};
    const bookyear=matches[0].bookyearKey.id;
    step='journaux financiers';
    const journals=await get(base+'/bookyears/'+bookyear+'/journals',headers);
    if(!Array.isArray(journals))throw Error('Journaux inconnus');
    const keys=[...new Set(journals.filter(j=>j?.bookyearKey?.id===bookyear&&/^F[1-9]\d{0,8}$/.test(j.journalKey)).map(j=>j.journalKey))];
    if(!keys.length)return {status:'bank-no-journal'};
    if(keys.length>4)return {status:'bank-too-many'};
    const reports=[];
    for(const journalKey of keys) {
      step='écritures du journal '+journalKey;
      // The first read for a financial journal is an exercise-level snapshot per Octopus.
      let rows;
      try {
        rows=await get(base+'/financialdiversbookings/modified?'+new URLSearchParams({
          bookyearId:String(bookyear),journalKey,modifiedTimeStamp:'1980-01-01 00:00:00.000',
        }),headers);
        if(!Array.isArray(rows))throw Error('Écritures inconnues');
      } catch(e) {
        // This endpoint documents 404 as "No bookings found". Continue with every
        // other known financial journal, and never turn a denied read into a zero.
        reports.push(e?.http===404 ? {journal:journalKey,state:'empty'} :
          {journal:journalKey,state:'error',http:Number.isInteger(e?.http)?e.http:null});
        continue;
      }
      let last='',lastWithCoda='',count=0,coda=0;
      const verifiedRows=[];
      for(const row of rows) {
        const d=day(row?.documentDate);
        if(row?.bookyearKey?.id!==bookyear||row.journalKey!==journalKey||!isValidISODate(d)||d>today||!Array.isArray(row.bookingLines))continue;
        count++; if(d>last)last=d;
        if(bankRows)verifiedRows.push(row);
        if(row.bookingLines.some(l=>positive(l?.codaInfo?.codaVersion?.codaVersion)&&Array.isArray(l.codaInfo.codaMoveLineData)
          &&l.codaInfo.codaMoveLineData.some(s=>typeof s==='string'&&s.trim()))) { coda++; if(d>lastWithCoda)lastWithCoda=d; }
      }
      const report={journal:journalKey,last,lastWithCoda,count,coda};
      if(bankRows&&coda) {
        try {
          const info=await get(base+'/bookyears/'+bookyear+'/journals/F/'+journalKey.slice(1),headers);
          const key=info?.commonJournalServiceData?.journalKeyServiceData;
          if(key?.bookyearKey?.id!==bookyear||key?.journalTypeCode!=='F'
            ||key.sequenceNumber!==Number(journalKey.slice(1)))throw Error('Journal non vérifié');
          report.preview=previewCoda(verifiedRows,bankRows,{
            iban:info?.bankAccountServiceData?.bankAccountIban,currency:info?.currency,today,
          });
        } catch {report.preview={state:'account-unverified'};}
      }
      reports.push(report);
    }
    return {status:'bank-ready',reports};
  } catch(e) { return {status:'bank-error',step,http:Number.isInteger(e?.http)?e.http:null}; }
}
module.exports={probeFinancialJournal};
