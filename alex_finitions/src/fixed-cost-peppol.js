'use strict';

const {createHash,createHmac,randomBytes} = require('node:crypto');
const {addDays,todayISO} = require('./format');
const {similarity} = require('./fixed-cost-review');

const signedKey = randomBytes(32);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const signed = value => createHmac('sha256',signedKey).update(JSON.stringify(value)).digest('hex');
const nameKey = x => x.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[^a-z0-9]+/g,' ').trim();
const monthOf = row => row.day.slice(0,7);
const source = row => {
  try { return JSON.parse(row.identity)[0] || nameKey(row.supplier); }
  catch { return nameKey(row.supplier); }
};

function reviewPeppol(costs,documents,ignored=new Set(),company='',today=null) {
  const matches = new Map(), unknown = new Map(), observed = new Set();
  for (const invoice of documents) {
    const choices = costs.filter(cost => similarity(cost,{payee:invoice.supplier})>=3);
    const vendor = source(invoice);
    if (!choices.length) {
      const known = unknown.get(vendor) || [];
      known.push(invoice);
      unknown.set(vendor,known);
      continue;
    }
    if (choices.length !== 1) continue; // Two contracts at this supplier need manual confirmation.
    const [cost] = choices;
    observed.add(cost.id);
    const rows = matches.get(cost.id) || [];
    rows.push(invoice);
    matches.set(cost.id,rows);
  }
  const proposals = [];
  for (const cost of costs) {
    const rows = (matches.get(cost.id) || []).sort((a,b)=>b.day.localeCompare(a.day)||b.id-a.id);
    const last = rows[0];
    const recorded = [cost.bank_amount_date,cost.peppol_amount_date].filter(Boolean).sort().at(-1);
    const age = {mois:62,trimestre:135,an:400}[cost.frequency] || 62;
    if (!last || today && last.day<addDays(today,-age) || recorded && recorded>=last.day || !['htva','tvac','sans_tva'].includes(cost.vat_basis)) continue;
    if (new Set(rows.map(source)).size>1) continue;
    const basis = cost.vat_basis;
    const readAmount = row => basis==='htva' ? row.ht : basis==='sans_tva' && row.tax!==0 ? null : row.gross;
    const monthStart = monthOf(last);
    // If the supplier issued multiple different bills in the last month, the contract is ambiguous.
    if (rows.filter(row=>monthOf(row)===monthStart && readAmount(row)!==readAmount(last)).length) continue;
    let entries = [last], average = false;
    if (cost.variable_amount) {
      if (cost.frequency!=='mois') continue;
      const byMonth = new Map();
      for (const row of rows.filter(row=>row.day>=addDays(last.day,-100))) {
        const previous=byMonth.get(monthOf(row));
        if (previous && readAmount(previous)!==readAmount(row)) {
          byMonth.set(monthOf(row),null);
        } else if (!byMonth.has(monthOf(row))) byMonth.set(monthOf(row),row);
      }
      entries = [...byMonth.values()].slice(0,3);
      if (entries.length<2||entries.some(row=>!row)) continue;
      average = true;
    }
    const values = entries.map(readAmount);
    if (values.some(amount=>!Number.isSafeInteger(amount)||amount<=0||amount>999999999)) continue;
    const amount = Math.round(values.reduce((sum,cents)=>sum+cents,0)/values.length);
    const delta = Math.abs(amount-cost.amount_cents);
    // Telecom and other variable costs should not create a red badge for small changes.
    if (delta < (average ? Math.max(300,Math.round(cost.amount_cents*.05)) : 1)) continue;
    const key = digest(['peppol-fixed-v1',company,cost.id,cost.title,cost.amount_cents,basis,cost.frequency,source(last),amount]);
    if (ignored.has(key)) continue;
    const token = signed([key,entries.map(row=>row.id),last.day,cost.bank_amount_date,cost.peppol_amount_date,cost.variable_amount||0]);
    proposals.push({cost,invoice:last,amount,token,key,average,samples:entries.length});
  }
  // Monthly review: identify repeated suppliers for review, not automatic fixed costs.
  const possible=[...unknown.values()].flatMap(rows=>{
    const months=new Set(rows.map(monthOf));
    if(months.size<3) return [];
    const top=[...rows].sort((a,b)=>b.day.localeCompare(a.day)||b.id-a.id)[0];
    const amountMatches=new Set(rows.filter(row=>row.gross===top.gross).map(monthOf)).size;
    return top.gross>0 && amountMatches>=3 ? [{supplier:top.supplier,months:amountMatches,gross:top.gross}] : [];
  }).slice(0,20);
  return {proposals,possible,observed};
}

function createFixedPeppolReview({costs,purchases,config,now=todayISO}) {
  function data(existing = costs.listFixedCosts(), monthly = false) {
    const day = now(), company = config().company;
    if (!company) return {proposals:[],monthly:null};
    const documents = purchases.fixedDocuments(company,addDays(day,-400),day);
    if (!documents.length) return {proposals:[],monthly:null};
    const review = reviewPeppol(existing,documents,costs.ignoredProposals(),company,day);
    let summary = null;
    const month = day.slice(0,7);
    if (monthly && !costs.checkedPeppolMonth(company,month)) {
      const lastDay = addDays(month+'-01',-1), previous = lastDay.slice(0,7);
      const closed = documents.filter(row=>row.day<=lastDay);
      const lastMonth = closed.filter(row=>row.day>=previous+'-01');
      const observed = reviewPeppol(existing,lastMonth).observed;
      const history = reviewPeppol(existing,closed.filter(row=>row.day>=addDays(lastDay,-160)));
      const label = new Intl.DateTimeFormat('fr-BE',{month:'long',year:'numeric',timeZone:'UTC'})
        .format(new Date(lastDay+'T12:00:00Z'));
      summary = {month,label,count:lastMonth.length,detected:observed.size,possible:history.possible};
    }
    return {proposals:review.proposals,monthly:summary};
  }
  function apply(token,action) {
    if (typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token)) return false;
    const proposal=data().proposals.find(p=>p.token===token);
    if (!proposal) return false;
    if (action==='ignorer') { costs.ignoreProposal(proposal.cost.id,proposal.key); return true; }
    if (action!=='accepter') return false;
    return costs.saveFixedCost({...proposal.cost,amount_cents:proposal.amount,peppol_amount_date:proposal.invoice.day},proposal.cost.id);
  }
  function closeMonth(month) {
    const current=data(undefined,true).monthly, company=config().company;
    if(!company||!current||month!==current.month) return false;
    costs.markPeppolMonth(company,month);
    return true;
  }
  return {data,apply,closeMonth};
}

module.exports={reviewPeppol,createFixedPeppolReview};
