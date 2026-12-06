'use strict';

const {divRound}=require('./format');
const words=(s)=>String(s||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const generic=new Set('facture telecom internet abonnement mensuel individuel annuel assurance virement paiement belgique belgium sa srl bv nv services service'.split(' '));
const key=s=>s.split(' ').filter(token=>token.length>3&&!generic.has(token)).join(' ');
const matches=(a,b)=>a&&b&&(a===b||(' '+a+' ').includes(' '+b+' ')||(a.length>=5&&(' '+b+' ').includes(' '+a+' '))||(key(a).length>=5&&key(a)===key(b)));

function groupReview(rows,costs,decisions) {
  return rows.map(row=>{
    const decision=decisions.get(row.hash);
    const name=words(row.payee), tag=words(row.label), clue=name+' '+tag;
    const recurring=costs.filter(c=>matches(name,words(c.title)));
    const fixed=recurring.length===1 ? recurring[0] : null;
    const abroad=/^[A-Z]{2}$/.test(row.countryHint||'')&&row.countryHint!=='BE';
    const special=abroad||/\b(amazon|amzn|marketplace|intracommunautaire|autoliquidation|reverse charge|btw verlegd|nederland|netherlands|pays bas|european union|douane|importation|aliexpress|temu)\b/.test(clue);
    const nonPurchase=/\b(salaire|salaires|precompte|cotisations? sociales?|virement interne)\b/.test(clue);
    const reason=abroad?'Indice bancaire : '+row.countryHint+' · le pays du compte ne détermine pas la TVA.':special?'Vendeur ou mention à contrôler : achats locaux et étrangers possibles.':nonPurchase?'Peut ne pas être un achat : vérifie la nature du débit.':'';
    const group=decision?'done':fixed?'fixed':special||nonPurchase?'special':'usual';
    return {...row,decision,fixed,group,reason,defaultRate:group==='usual'?21:null};
  });
}
function demoVat(rows,demoDay) {
  const values=rows.filter(r=>r.cents>0).map(r=>({cents:r.cents,day:r.day}));
  const observed=values.length>0;
  if(!observed) values.push({cents:10600,day:demoDay},{cents:6360,day:demoDay});
  const invoices=values.map((row,i)=>{
    const rate=6;
    return {number:'DEMO-'+String(i+1).padStart(3,'0'),day:row.day,gross:row.cents,rate,vat:divRound(row.cents*rate,100+rate)};
  });
  return {invoices,observed,total:invoices.reduce((s,n)=>s+n.vat,0)};
}
module.exports={groupReview,demoVat};
