'use strict';

const {createHash}=require('node:crypto');
const {addDays,isValidISODate,todayISO}=require('./format');
const {vatQuarter}=require('./dashboard');
const {listHistoricalSales}=require('./octopus-sales-bulk');
const PATH='/documents-octopus';
const modes={tous:'Tout',achats:'Achats',ventes:'Ventes'};
const portal='https://portal.octopus.be/portal/documents/overview';
const countLimit=50;

function installOctopusDocuments(app,{salesConfig,render,read=listHistoricalSales,today=todayISO,now=Date.now}) {
  const cache=new Map();
  let active=0, nextRequest=0;
  const notReadMessage='Le dossier Octopus n’est pas encore accessible depuis Batibot.';
  app.get(PATH,async(req,res)=>{
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
    const day=today(), current=vatQuarter(day), p=req.query?.trimestre;
    const period=typeof p==='string'&&isValidISODate(p)&&p<=day&&p>='2000-01-01' ? vatQuarter(p) : current;
    const mode=typeof req.query?.type==='string'&&Object.hasOwn(modes,req.query.type)?req.query.type:'tous';
    const pageRaw=req.query?.page;
    const page=typeof pageRaw==='string'&&/^[1-9]\d{0,3}$/.test(pageRaw)?Number(pageRaw):1;
    const c=salesConfig();
    let data=null, error='';
    const renderPage=status=>render(req,res.status(status),'octopus-documents',{
      title:'Documents Octopus',mode,modes,period,current,page,data,error,countLimit,portal,
      rows:data ? data.sales.filter(x=>mode==='tous'||x.journal.startsWith(mode==='achats'?'A':'V')) : [],
      previous:vatQuarter(addDays(period.from,-1)).from,
      next:period.from<current.from ? vatQuarter(addDays(period.to,1)).from : '',
      formatOctopusAmount:row=>{
        if(row.inventoryAmount===null||!row.currency)return 'Montant non disponible';
        return new Intl.NumberFormat('fr-BE',{style:'currency',currency:row.currency}).format(row.inventoryAmount);
      },
    });
    if(!c) {error=notReadMessage;return renderPage(200);}
    const authenticatedIdentity=createHash('sha256').update(JSON.stringify([c.expectedDossier,c.clientId,c.user,c.password])).digest('hex');
    const key=authenticatedIdentity+':'+period.from;
    const at=now();
    for(const [k,v] of cache)if(v.until<=at&&!v.pending)cache.delete(k);
    let known=cache.get(key);
    if(!known) {
      if(active>=2||at<nextRequest){error='Une lecture Octopus vient d’être lancée. Réessaie dans quelques secondes.';return renderPage(429);}
      nextRequest=at+3000;
      active++;
      const args={...c,year:Number(period.from.slice(0,4)),
        before:addDays(period.to<day?period.to:day,1),inventoryFrom:period.from,
        allJournals:true,includePurchases:true,includeUnreferenced:true};
      if(cache.size>=8)for(const [k,v] of cache) {if(!v.pending){cache.delete(k);break;}}
      known={until:at+10*60_000,pending:true};
      known.promise=Promise.resolve().then(()=>read(args)).catch(()=>null).finally(()=>{active--;known.pending=false;});
      cache.set(key,known);
    }
    const result=await known.promise;
    if(!result||result.error||!Array.isArray(result.sales)){
      cache.delete(key);
      error='Impossible de lire les journaux d’achats et de ventes Octopus pour cette période.';
      return renderPage(502);
    }
    const seen=new Set(), ordered=[...result.sales].filter(r=>{
      const id=r.journal+'/'+r.sequence;
      if(seen.has(id))return false;
      seen.add(id);return true;
    }).sort((a,b)=>b.day.localeCompare(a.day)||a.journal.localeCompare(b.journal)||b.sequence-a.sequence);
    data={...result,sales:ordered};
    return renderPage(200);
  });
}
module.exports={installOctopusDocuments};
