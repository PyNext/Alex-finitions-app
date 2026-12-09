'use strict';

const {createHash}=require('node:crypto');
const {addDays,isValidISODate,todayISO}=require('./format');
const {vatQuarter}=require('./dashboard');
const {listHistoricalSales}=require('./octopus-sales-bulk');
const {listImportFiles}=require('./octopus-direct');
const PATH='/documents-octopus';
const modes={tous:'Tout',achats:'Achats',ventes:'Ventes',avoirs:'Notes de crédit'};
const portal='https://portal.octopus.be/portal/documents/overview';
const countLimit=50;

const folded=x=>String(x||'').normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase();
const partyKey=x=>folded(x).match(/[A-Z0-9]+/g)?.filter(x=>!['SA','NV','SRL','BV','SPRL','BVBA','ASBL'].includes(x)).join(' ')||'';
const refKey=x=>folded(x).trim().replace(/\s+/gu,' ').replace(/^(?:FACTURE|INVOICE|FACTUUR|REF\.?\s*:?)\s+/u,'');
const category=(direction,credit)=>credit?'avoirs':direction==='purchase'?'achats':'ventes';
function matchKey(row,reference) {
  const name=partyKey(row.partyName), ref=refKey(reference), cents=Math.round(row.amount*100);
  if(!name||ref.length<3||row.currency!=='EUR'||!Number.isFinite(row.amount)||!Number.isSafeInteger(cents))return '';
  return JSON.stringify([row.direction,row.day,name,ref,cents]);
}
function combinedRows(bookings,invoices,files,fileLabel) {
  const books=new Map();
  for(const b of bookings){
    const direction=b.journal.startsWith('A')?'purchase':'sale', id=b.journal+'/'+b.sequence;
    if(!books.has(id))books.set(id,{
      ...b, direction, category:category(direction,b.inventoryAmount<0), amount:b.inventoryAmount, status:'Comptabilisé',
    });
  }
  const peppol=invoices.map(p=>({
    day:p.day,partyName:p.supplier,reference:p.reference,currency:'EUR',amount:p.gross/100,direction:p.direction,
    category:category(p.direction,p.credit),status:'Peppol',href:'/achats-peppol/factures/'+p.id,project:p.project_id,
  }));
  const byBook=new Map();
  for(const book of books.values()){
    const keys=new Set([matchKey(book,book.reference),matchKey(book,book.comment)].filter(Boolean));
    for(const k of keys)byBook.set(k,[...(byBook.get(k)||[]),book]);
  }
  const proposed=new Map(), reverse=new Map();
  for(const p of peppol){
    const matches=byBook.get(matchKey(p,p.reference))||[];
    proposed.set(p,matches);
    for(const b of matches)reverse.set(b,(reverse.get(b)||0)+1);
  }
  const merged=new Set();
  for(const [p,matches] of proposed){
    if(matches.length!==1||reverse.get(matches[0])!==1)continue;
    const [b]=matches;
    Object.assign(b,{status:'Peppol · Comptabilisé',href:p.href,project:p.project,partyName:p.partyName,reference:p.reference});
    merged.add(p);
  }
  const raw=files.map(f=>({
    day:f.day,partyName:fileLabel(f.name),category:'fichier',status:'Fichier Peppol · non repris',
    amount:null,href:'/achats-peppol/documents/'+f.id,
  }));
  return [...books.values(),...peppol.filter(p=>!merged.has(p)),...raw].sort((a,b)=>
    b.day.localeCompare(a.day)||(a.partyName||'').localeCompare(b.partyName||'','fr')||(b.sequence||0)-(a.sequence||0));
}

function installOctopusDocuments(app,{salesConfig,render,read=listHistoricalSales,readImports=listImportFiles,
  readPeppol=()=>null,fileLabel=x=>x,today=todayISO,now=Date.now}) {
  const cache=new Map();
  let active=0, nextRequest=0;
  app.get(PATH,async(req,res)=>{
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
    const day=today(), current=vatQuarter(day), p=req.query?.trimestre;
    const period=typeof p==='string'&&isValidISODate(p)&&p<=day&&p>='2000-01-01' ? vatQuarter(p) : current;
    const currentPeriod=period.from===current.from;
    const end=period.to<day?period.to:day;
    const mode=typeof req.query?.type==='string'&&Object.hasOwn(modes,req.query.type)?req.query.type:'tous';
    const pageRaw=req.query?.page;
    const page=typeof pageRaw==='string'&&/^[1-9]\d{0,3}$/.test(pageRaw)?Number(pageRaw):1;
    const c=salesConfig();
    let data=null, imports=null, error='';
    const renderPage=status=>{
      const peppol=readPeppol(period.from,end,c?.expectedDossier);
      const rows=combinedRows(data?.sales||[],peppol?.invoices||[],peppol?.files||[],fileLabel)
        .filter(x=>mode==='tous'||x.category===mode);
      const importNames=imports?.names||[];
      return render(req,res.status(status),'octopus-documents',{
        title:'Documents Octopus',mode,modes,period,current,page,data,error,countLimit,portal,rows,
        importNames,importsChecked:currentPeriod,importComplete:imports&&!imports.partial,peppolAvailable:Boolean(peppol),
        previous:vatQuarter(addDays(period.from,-1)).from,
        next:currentPeriod ? '' : vatQuarter(addDays(period.to,1)).from,
        formatOctopusAmount:row=>{
          if(!Number.isFinite(row.amount)||!row.currency)return 'Montant non disponible';
          const value=row.direction==='purchase'?-row.amount:row.amount;
          return new Intl.NumberFormat('fr-BE',{style:'currency',currency:row.currency,signDisplay:'exceptZero'}).format(value);
        },
      });
    };
    if(!c) {error='Les journaux Octopus ne sont pas encore accessibles depuis Batibot.';return renderPage(200);}
    const authenticatedIdentity=createHash('sha256').update(JSON.stringify([c.expectedDossier,c.clientId,c.user,c.password])).digest('hex');
    const key=authenticatedIdentity+':'+period.from+':'+Number(currentPeriod);
    const at=now();
    for(const [k,v] of cache)if(v.until<=at&&!v.pending)cache.delete(k);
    let known=cache.get(key);
    if(!known) {
      if(active>=2||at<nextRequest){error='Une lecture Octopus vient d’être lancée. Réessaie dans quelques secondes.';return renderPage(429);}
      nextRequest=at+3000;
      active++;
      const args={...c,year:Number(period.from.slice(0,4)),
        before:addDays(end,1),inventoryFrom:period.from,allJournals:true,includePurchases:true,includeUnreferenced:true};
      if(cache.size>=8)for(const [k,v] of cache) {if(!v.pending){cache.delete(k);break;}}
      known={until:at+10*60_000,pending:true};
      known.promise=Promise.all([
        Promise.resolve().then(()=>read(args)).catch(()=>null),
        currentPeriod?Promise.resolve().then(()=>readImports({...c,since:period.from})).catch(()=>null):null,
      ]).finally(()=>{active--;known.pending=false;});
      cache.set(key,known);
    }
    const [result,importResult]=await known.promise;
    imports=importResult;
    if(!result||result.error||!Array.isArray(result.sales)){
      known.until=Math.min(known.until,at+30_000);
      error='Impossible de lire les journaux d’achats et de ventes Octopus pour cette période.';
    }else{
      data=result;
      if(currentPeriod&&!imports)known.until=Math.min(known.until,at+60_000);
    }
    return renderPage(200);
  });
}
module.exports={installOctopusDocuments,combinedRows};
