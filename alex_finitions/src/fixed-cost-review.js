'use strict';

const {createHash,createHmac,randomBytes,timingSafeEqual}=require('node:crypto');
const {isValidISODate}=require('./format');
const {fixedCostVatCents}=require('./fixed-costs');

const key=(value)=>String(value||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^a-z0-9]+/g,' ').trim();
const generic=new Set('abonnement abonnements facture facturation frais licence assurance assurances logiciel logiciels telecom telephonie telephone internet mensuel annuel trimestriel services service espace paiement sepa prelevement domiciliatie domiciliation belgique belgium sa srl bv nv spa ltd sas'.split(' '));
const words=s=>key(s).split(' ').filter(x=>x.length>2&&!generic.has(x));
const contains=(hay,needle)=>needle.length>=4&&(' '+hay+' ').includes(' '+needle+' ');
const monthNum=d=>Number(d.slice(0,4))*12+Number(d.slice(5,7))-1;
const steps={mois:1,trimestre:3,an:12};
const amountFromBank=cost=>cost.vat_basis==='htva' ? (fixedCostVatCents(cost)===null ? null : cost.amount_cents+fixedCostVatCents(cost)) : cost.amount_cents;

function similarity(cost,row) {
  const title=key(cost.title), payee=key(row.payee), note=key(row.memo);
  if(!title||!words(title).length)return 0;
  if(payee && title===payee)return 4;
  if(payee && (contains(payee,title)||contains(title,payee)) && words(payee).length)return 3;
  const a=words(title).join(' '), b=words(payee).join(' ');
  if(a.length>=5 && a===b)return 3;
  if(a.length>=5 && contains(note,a))return 2;
  return 0;
}

function makeDate(index,day) {
  const year=Math.floor(index/12), month=index%12+1;
  return String(year).padStart(4,'0')+'-'+String(month).padStart(2,'0')+'-'+String(Math.min(day,new Date(Date.UTC(year,month,0)).getUTCDate())).padStart(2,'0');
}

function nextBankDate(cost,today) {
  const {bank_day:day,bank_latest_date:anchor,frequency}=cost;
  if(!isValidISODate(anchor)||!isValidISODate(today)||!Number.isInteger(day)||day<1||day>31||!Object.hasOwn(steps,frequency))return null;
  const start=monthNum(anchor), current=monthNum(today), step=steps[frequency];
  let at=start+Math.max(1,Math.floor((current-start)/step))*step;
  while(makeDate(at,day)<today)at+=step;
  return makeDate(at,day);
}

function normalDay(rows,frequency) {
  if(rows.length===1)return frequency==='an' ? Number(rows[0].day.slice(8,10)) : null;
  const slice=rows.slice(-8);
  const days=slice.map(r=>Number(r.day.slice(8,10))).sort((a,b)=>a-b);
  if(slice.every(r=>makeDate(monthNum(r.day),31)===r.day))return 31;
  if(days.at(-1)-days[0]>5)return null;
  const occurrences=new Map();
  for(const n of days)occurrences.set(n,(occurrences.get(n)||0)+1);
  const top=Math.max(...occurrences.values());
  const modes=[...occurrences].filter(([,n])=>n===top).map(([v])=>v);
  return modes.length===1?modes[0]:days[Math.floor((days.length-1)/2)];
}

function reviewExisting(transactions,costs,cadence,today) {
  const matches=new Map(), reserved=new Set(), uncertain=new Set();
  for(const row of transactions) {
    if(row.currency!=='EUR'||row.cents>=0||row.cents<-999999999||row.day>today)continue;
    const all=costs.map(cost=>({cost,score:similarity(cost,row)})).filter(c=>c.score);
    if(!all.length)continue;
    if(row.payee)reserved.add(key(row.payee));
    const max=Math.max(...all.map(x=>x.score));
    let choices=all.filter(x=>x.score===max);
    const credible=all.filter(x=>x.score>=3);
    if(credible.length>1)choices=credible.filter(x=>amountFromBank(x.cost)===-row.cents);
    else if(choices.length>1)choices=choices.filter(x=>amountFromBank(x.cost)===-row.cents);
    if(choices.length!==1) { for(const {cost} of all) uncertain.add(cost.title); continue; }
    const {cost,score}=choices[0];
    const items=matches.get(cost.id)||[];
    items.push({day:row.day,cents:-row.cents,score,payee:words(row.payee).join(' ')});
    matches.set(cost.id,items);
  }
  const updates=[], unresolved=[...uncertain];
  for(const cost of costs) {
    let rows=matches.get(cost.id)||[];
    if(!rows.length)continue;
    rows.sort((a,b)=>a.day.localeCompare(b.day));
    if(new Set(rows.map(r=>r.payee).filter(Boolean)).size>1||new Set(rows.map(r=>r.day.slice(0,7))).size!==rows.length) {
      // The bank label alone cannot distinguish multiple contracts from the same supplier.
      rows=rows.filter(r=>r.cents===amountFromBank(cost));
      if(!rows.length||new Set(rows.map(r=>r.day.slice(0,7))).size!==rows.length||new Set(rows.map(r=>r.payee).filter(Boolean)).size>1) {
        unresolved.push(cost.title);continue;
      }
    }
    const last=rows.at(-1);
    if(cost.bank_latest_date && last.day<cost.bank_latest_date)continue;
    const observed=cadence(rows);
    const frequency=rows.length>=3&&last.score>=3&&observed&&observed!==cost.frequency ? observed : null;
    const lastTwo=rows.slice(-2);
    const sameSeries=observed===cost.frequency || observed===frequency;
    const delta=Math.abs(cost.amount_cents-last.cents);
    const repeated=lastTwo.length===2&&sameSeries&&lastTwo.every(r=>r.cents===last.cents&&r.score>=3);
    const annual=cost.frequency==='an'&&(rows.length===1||observed==='an')&&last.score>=3
      &&delta<=Math.max(1000,Math.round(cost.amount_cents*.25));
    const small=last.score>=3 && delta<=Math.max(500,Math.round(cost.amount_cents*.04))
      && (rows.length===1||observed===cost.frequency);
    const recent=rows.slice(-4);
    const irregular=cost.frequency!=='an'&&observed===cost.frequency&&recent.length>=3&&new Set(recent.map(r=>r.cents)).size>=3;
    const variable=cost.variable_amount===1||irregular;
    const variableAverage=variable&&recent.length>=2?Math.round(recent.reduce((sum,r)=>sum+r.cents,0)/recent.length):null;
    const canChangeAmount=delta>0&&['tvac','sans_tva'].includes(cost.vat_basis)&&cost.variable_amount!==1
      &&(!irregular||repeated)&&(!cost.bank_amount_date||last.day>=cost.bank_amount_date) && (!cost.peppol_amount_date||last.day>cost.peppol_amount_date);
    const amountReason=canChangeAmount?(repeated?'repeated':annual?'annual':small?'small':''):'';
    const amount=amountReason ? last.cents : null;
    // Do not infer a usual day from a single monthly debit or a cluster of irregular expenses.
    const habitual=(rows.length===1 && cost.frequency==='an' && last.score>=3 || sameSeries&&observed)
      ? normalDay(rows,frequency||cost.frequency) : null;
    const step=steps[frequency||cost.frequency]||1;
    const phaseChanged=Boolean(cost.bank_latest_date&&(monthNum(last.day)-monthNum(cost.bank_latest_date))%step!==0);
    const schedule=habitual!==null&&(!cost.bank_day||!cost.bank_latest_date||Math.abs(cost.bank_day-habitual)>2||phaseChanged)
      ? {day:habitual,latest:last.day}:null;
    updates.push({cost,latest:last.day,observedAmount:last.cents,observedCount:rows.length,amount,amountReason,frequency,schedule,variable,variableAverage,
      priorAnnualAmount:cost.frequency==='an'&&observed==='an'?rows.at(-2)?.cents:null,
      upcoming:schedule?nextBankDate({...cost,bank_day:schedule.day,bank_latest_date:schedule.latest,frequency:frequency||cost.frequency},today):null});
  }
  return {updates:updates.slice(0,100),unresolved:[...new Set(unresolved)].slice(0,100),reserved};
}

const signingKey=randomBytes(32);
const sign=body=>createHmac('sha256',signingKey).update(body).digest();
function snapshot(cost) {
  return [cost.id,cost.title,cost.amount_cents,cost.frequency,cost.vat_basis,cost.vat_rate_bps,cost.vat_month||null,cost.vat_invoice_date||null,cost.bank_day||null,cost.bank_latest_date||null,cost.bank_amount_date||null,cost.variable_amount||0,...(cost.peppol_amount_date ? [cost.peppol_amount_date] : [])];
}
function proposalKey(before,proposal) {
  const phase=proposal.schedule ? monthNum(proposal.schedule.latest)%(steps[proposal.frequency||before[3]]||1) : null;
  return createHash('sha256').update(JSON.stringify([before,proposal.amount,proposal.frequency,proposal.schedule?.day??null,phase])).digest('hex');
}
function isPendingProposal(item) { return Boolean(item.schedule||item.frequency||item.amount!==null); }
const candidateKey = item => createHash('sha256').update(JSON.stringify(['bank-new',item.series])).digest('hex');
function pendingFixedReview(result,ignored,ignoredCandidates=new Map()) {
  if(!result)return {result:null,count:0};
  const updates=result.updates.filter(item=>!isPendingProposal(item)||!ignored.has(proposalKey(snapshot(item.cost),item)));
  const suggestions=result.suggestions.filter(item=>item.already||!ignoredCandidates.has(candidateKey(item)));
  return {result:{...result,updates,suggestions},count:updates.filter(isPendingProposal).length+suggestions.filter(p=>!p.already).length};
}
function ignoreKey(proposal,cost) {
  if(!proposal||!cost||JSON.stringify(proposal.before)!==JSON.stringify(snapshot(cost))||!isPendingProposal(proposal))return null;
  return proposalKey(proposal.before,proposal);
}
function sealUpdate(item) {
  return seal({before:snapshot(item.cost),amount:item.amount,observedAt:item.latest,frequency:item.frequency,schedule:item.schedule});
}
function seal(payload) {
  const body=Buffer.from(JSON.stringify({...payload,expires:Date.now()+7200000})).toString('base64url');
  return body+'.'+sign(body).toString('base64url');
}
function open(token) {
  if(typeof token!=='string'||token.length>3000||!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{43}$/.test(token))return null;
  const [body,signature]=token.split('.');
  const given=Buffer.from(signature,'base64url');
  if(given.length!==32||!timingSafeEqual(sign(body),given))return null;
  try {
    const payload=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
    return Date.now()<=payload.expires ? payload : null;
  } catch{return null;}
}
function openUpdate(token) {
  const data = open(token);
  return Array.isArray(data?.before) ? data : null;
}
const sealCandidate = item => seal({action:'dismiss-candidate',key:candidateKey(item),title:item.title});
const sealRestore = key => seal({action:'restore-candidate',key});
function openCandidate(token,action) {
  const data=open(token);
  return data?.action===action && /^[a-f0-9]{64}$/.test(data.key) ? data : null;
}
function updatesFromSelection(cost,proposal,body) {
  if(!proposal||!cost||JSON.stringify(proposal.before)!==JSON.stringify(snapshot(cost)))return null;
  const update={};
  if(body.schedule==='1'&&proposal.schedule) {
    update.bank_day=proposal.schedule.day;
    update.bank_latest_date=proposal.schedule.latest;
  }
  if(body.amount==='1'&&Number.isSafeInteger(proposal.amount)&&isValidISODate(proposal.observedAt)) {
    update.amount_cents=proposal.amount;
    update.bank_amount_date=proposal.observedAt;
  }
  if(body.frequency==='1'&&proposal.frequency)update.frequency=proposal.frequency;
  return update;
}
module.exports={similarity,nextBankDate,reviewExisting,sealUpdate,openUpdate,updatesFromSelection,pendingFixedReview,ignoreKey,sealCandidate,sealRestore,openCandidate};
