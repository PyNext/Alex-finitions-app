'use strict';

const { fixedCostImportKey: normalize } = require('./fixed-cost-import');
const stop = new Set(('chantier travaux client cliente devis facture bon commande projet project site job reference ref livraison adresse route rue avenue boulevard chemin place allee belgique belgium belgien belgium livraison gestion numero nr nom de du des le la les un une pour batiment maison renovation srl sa nv bv').split(' '));
const words = value => normalize(value).split(' ').filter(x => x && !stop.has(x));
const phrase = (text, query) => query && (' '+text+' ').includes(' '+query+' ');

function distance(a,b) {
  let prev=Array.from({length:b.length+1},(_,i)=>i), before;
  for(let i=1;i<=a.length;i++) {
    const next=[i];
    for(let j=1;j<=b.length;j++) {
      next[j]=Math.min(next[j-1]+1,prev[j]+1,prev[j-1]+Number(a[i-1]!==b[j-1]));
      if(before&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1]) next[j]=Math.min(next[j],before[j-2]+1);
    }
    before=prev;prev=next;
  }
  return prev[b.length];
}

function suggestChantiers(raw,projects) {
  if(typeof raw!=='string'||raw.length>200) return [];
  const input=normalize(raw);
  const tokens=words(input);
  if(!tokens.length) return [];
  const rows=[];
  for(const p of projects) {
    const label=normalize(p.name), customer=normalize(p.client_name);
    const address=normalize(p.address);
    const names=[...new Set([...words(label),...words(customer)])].filter(x=>x.length>=3&&!/^\d+$/.test(x));
    const places=words(address).filter(x=>x.length>=4||/^\d{4}$/.test(x));
    const quote=normalize(p.quote_number);
    let score=0,reason='';
    const projectRef=normalize(p.reference);
    if(p.id&&/^c[0-9]{4,}$/.test(projectRef)&&phrase(input,projectRef)) {score=110;reason='Référence du chantier';}
    else if(quote&&quote.length>=4&&phrase(input,quote)) {score=100;reason='Numéro du devis';}
    else if([label,customer].some(x=>x.length>=3&&words(x).length&&phrase(input,x))) {score=85;reason='Nom du chantier ou du client';}
    else if(tokens.some(t=>names.includes(t))) {score=72;reason='Mot du nom du chantier ou du client';}
    else if(tokens.some(t=>places.includes(t))) {score=60 + Math.min(7,tokens.filter(t=>places.includes(t)).length);reason='Adresse du chantier';}
    else if(tokens.some(t=>t.length>=5&&/^[a-z]+$/.test(t)&&names.some(n=>n.length>=5&&/^[a-z]+$/.test(n)
      && Math.abs(n.length-t.length)<=1&&distance(n,t)<= (Math.max(n.length,t.length)>=7?2:1)))) {
      score=48;reason='Nom proche à confirmer';
    }
    if(score) rows.push({id:p.id,draftQuoteId:p.draftQuoteId||null,name:p.name,address:p.address,client:p.client_name,quote:p.quote_number,score,reason});
  }
  return rows.sort((a,b)=>b.score-a.score||Number(Boolean(a.draftQuoteId))-Number(Boolean(b.draftQuoteId))||a.name.localeCompare(b.name,'fr')||(a.id||a.draftQuoteId)-(b.id||b.draftQuoteId)).slice(0,12);
}

function buyerReference(text) {
  const values=new Set();
  for(const line of String(text||'').split(/\r?\n/).slice(0,350)) {
    const match=/^\s*(?:(?:réf(?:érence)?\.?|reference)\s+(?:client|acheteur|chantier|projet)|buyer\s+reference|project\s+reference|klantreferentie|projectreferentie)(?:\s*[:#-]\s*|\s+)(.{2,200})\s*$/iu.exec(line);
    if(match&&normalize(match[1])) values.add(match[1].trim());
  }
  return values.size===1?[...values][0]:'';
}
function references(value) {
  try {
    const parsed=JSON.parse(value);
    return Array.isArray(parsed)?parsed.filter(ref=>typeof ref==='string').slice(0,8):[];
  } catch{return [];}
}
function suggestFromReferences(refs,projects) {
  const ranked=new Map();
  for(const ref of refs) for(const match of suggestChantiers(ref,projects)) {
    if(!ranked.has(match.id)||ranked.get(match.id).score<match.score) ranked.set(match.id,match);
  }
  return [...ranked.values()].sort((a,b)=>b.score-a.score).slice(0,12);
}
module.exports={suggestChantiers,buyerReference,references,suggestFromReferences};
