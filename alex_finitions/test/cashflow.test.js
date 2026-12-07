'use strict';

process.env.BATIBOT_VAT_ESTIMATE_ENABLED = '1';

const {test}=require('node:test');
const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {reviewCashflowFiles,cashflowStore,cashflowPeriod,cashflowHistoryPeriod}=require('../src/cashflow');
const {selectPeriod,previousQuarter}=require('../src/vat-register');
const {todayISO,addDays}=require('../src/format');
const columns="Compte;Date de comptabilisation;Numéro d'extrait;Numéro de transaction;Compte contrepartie;Nom contrepartie contient;Transaction;Date valeur;Montant;Devise;Communications";
function row(day,amount,{account='COMPTE-LOCAL-DEMO',statement='',ref='',memo='Message fictif',dateValue=day,currency='EUR',payee='Contrepartie Démo'}={}) {
  return [account,day,statement,ref,'PEER-DEMO',payee,'VIREMENT',dateValue,amount,currency,memo].map(v=>'"'+String(v).replaceAll('"','""')+'"').join(';');
}
const csv=(...rows)=>Buffer.from(columns+'\r\n'+rows.join('\r\n')+'\r\n');
const period=selectPeriod('2026-12-06');

test('trésorerie : positif, négatif, date comptable, trimestre et devise',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-cash-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const location=path.join(dir,'cash.sqlite');
  const store=cashflowStore(location);
  const a=row('05/10/2026','500,00',{dateValue:'30/09/2026',memo:'ZZ01 1234 5678 9012'});
  const b=row('15/10/2026','-120,00');
  const c=row('03/11/2026','-80,00');
  const d=row('04/12/2026','30,00');
  const ignored=row('01/12/2026','-99,00',{currency:'USD'});
  const past=row('28/09/2026','400,00');
  const future=row('10/12/2026','1000,00');
  assert.equal(store.summary(period).count,0);
  assert.deepEqual(store.add(period,reviewCashflowFiles([csv(a,b,past,ignored),csv(a,c,d,future)],period)),{added:4,dupes:1,outside:2,ignored:1});
  assert.deepEqual(store.add(period,reviewCashflowFiles([csv(b,c,d)],period)),{added:0,dupes:3,outside:0,ignored:0});
  const summary=cashflowStore(location).summary(period,true);
  assert.deepEqual([summary.entries,summary.exits,summary.net,summary.count],[53000,20000,33000,4]);
  assert.deepEqual(summary.months.map(m=>m.net),[38000,-8000,3000]);
  assert.deepEqual(summary.movements[0],Object.assign(Object.create(null),{day:'2026-12-04',cents:3000}));
  assert.equal(summary.from,'2026-10-05');
  assert.equal(summary.to,'2026-12-04');
  const disk=fs.readFileSync(location).toString();
  for(const name of ['COMPTE-LOCAL-DEMO','PEER-DEMO','Message fictif','message fictif','ZZ01 1234 5678 9012'])assert.ok(!disk.includes(name));
  const other=selectPeriod('2026-12-06','2026-07-01');
  store.add(other,reviewCashflowFiles([csv(past)],other));
  store.remove(period.from);
  assert.equal(store.summary(period).count,0);
  assert.equal(store.summary(other).net,40000);
});

test('trésorerie : numéro stable, débits réellement identiques, refus de mélanger les comptes et annulation atomique',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-cash-dupes-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=cashflowStore(path.join(dir,'cash.sqlite'));
  const opts={statement:'15',ref:'17'};
  const a=row('07/10/2026','-33,00',opts);
  const sameDifferentRef=row('07/10/2026','-33,00',{...opts,ref:'18'});
  const bad=row('07/10/2026','-90,00',opts);
  const c=row('08/10/2026','90,00',{...opts,ref:'19'});
  const foreign=row('07/10/2026','900,00',{account:'OTHER-DEMO'});
  assert.equal(store.add(period,reviewCashflowFiles([csv(a,sameDifferentRef)],period)).added,2);
  assert.equal(store.add(period,reviewCashflowFiles([csv(row('07/10/2026','-33,00'))],period)).dupes,1);
  assert.equal(store.add(period,reviewCashflowFiles([csv(row('07/10/2026','-33,00',{...opts,memo:'Libellé remanié'}))],period)).dupes,1);
  assert.throws(()=>reviewCashflowFiles([csv(a,foreign)],period),/un seul compte/);
  assert.throws(()=>store.add(period,reviewCashflowFiles([csv(foreign)],period)),/autre compte/);
  assert.throws(()=>store.add(period,reviewCashflowFiles([csv(c),csv(bad)],period)),/annulé/);
  assert.equal(store.summary(period).count,2);
  assert.equal(store.summary(period).net,-6600);
  store.remove(period.from);
  assert.equal(store.add(period,reviewCashflowFiles([csv(row('07/10/2026','-33,00'))],period)).added,1);
  assert.equal(store.add(period,reviewCashflowFiles([csv(a)],period)).dupes,1);
  assert.equal(store.add(period,reviewCashflowFiles([csv(sameDifferentRef)],period)).added,1);
});

test('parcours Ingress : carte et import, réimport, détail par mois et remise à zéro isolée',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-cash-workflow-'));
  process.env.DATA_DIR=dir;
  process.env.INGRESS_MODE='1';
  const {app}=require('../src/server');
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>{server.close();fs.rmSync(dir,{recursive:true,force:true});});
  const p=selectPeriod(todayISO()),prior=previousQuarter(p);
  const ingress='/api/hassio_ingress/batibot_cash123456';
  const base='http://127.0.0.1:'+server.address().port+ingress;
  const headers={'x-ingress-path':ingress};
  let preference='';
  const get=route=>fetch(base+route,{headers:{...headers,...(preference?{cookie:preference}:{})}});
  const post=(route,body)=>fetch(base+route,{method:'POST',body,headers,redirect:'manual'});
  const bankDay=v=>v.split('-').reverse().join('/');
  const upload=(amounts,quarter=p.from,name='extrait.csv',all=false)=>{
    const f=new FormData();
    f.set('period',quarter);
    f.set('view','trimestre');
    if(all)f.set('scope','all');
    f.append('statements',new Blob([csv(...amounts.map(([d,a,opts])=>row(bankDay(d),a,opts)))]),name);
    return post('/solde/import',f);
  };
  assert.match(await(await get('/')).text(),new RegExp(ingress+'/solde'));
  assert.match(await(await get('/solde')).text(),/Aucun mouvement affiché/);
  assert.equal((await upload([[p.from,'12,00']],p.from,'photo.pdf')).status,400);
  const quarterPage=await get('/solde?vue=trimestre');
  preference=quarterPage.headers.get('set-cookie').split(';')[0];
  assert.equal(preference,'batibot_cash_view=trimestre');
  assert.match(await quarterPage.text(),/<h1>Solde du trimestre<\/h1>/);
  const values=[[p.from,'150,00'],[p.from,'-32,00'],[addDays(p.from,-1),'721,00']];
  let r=await upload(values);
  let page=await r.text();
  assert.equal(r.status,200,page.match(/alert[^]*?\<\/ul>/)?.[0].slice(0,600));
  assert.match(page,/2 mouvement\(s\) ajouté\(s\)/);
  assert.match(page,/1 hors période/);
  assert.doesNotMatch(page,/\+118,00\s+€/);
  assert.match(page,/2 nouveaux mouvements dans Banque/);
  const homeBefore=await(await get('/')).text();
  assert.match(homeBefore,/Nouveaux mouvements · mettre à jour/);
  assert.match(homeBefore,/aria-label="1 mise à jour du solde">1/);
  assert.match(await(await get('/banque')).text(),/<strong>Solde<\/strong>[\s\S]{0,180}aria-label="1 mise à jour">1/);
  assert.match(await(await get('/factures')).text(),/aria-label="1 entrées à traiter">1/);
  assert.doesNotMatch(homeBefore.split('id="cash-history-mobile"')[0],/\+118,00\s+€/);
  const chartBefore=homeBefore.split('id="cash-history-mobile"')[1].split('</section>')[0];
  const rowBefore=chartBefore.split('data-month="'+p.from.slice(0,7)+'"')[1].split('data-month=')[0];
  assert.match(rowBefore,/Entrées<\/dt><dd>150,00\s+€[\s\S]*Sorties<\/dt><dd>32,00\s+€[\s\S]*Variation<\/dt><dd>\+118,00\s+€/);
  assert.match(homeBefore,/id="cash-history-desktop"/);
  assert.doesNotMatch(await(await get('/solde?vue=trimestre&ok=1')).text(),/\+118,00\s+€/);
  const apply = () => post('/solde/actualiser',new URLSearchParams({period:p.from,view:'trimestre'}));
  const applied=await apply();
  assert.equal(applied.status,302);
  assert.match(applied.headers.get('location'),/ok=1$/);
  page=await(await get('/solde?vue=trimestre&ok=1')).text();
  assert.match(page,/Solde mis à jour avec les mouvements de Banque/);
  assert.doesNotMatch(await(await get('/')).text(),/aria-label="\d+ mise à jour du solde"/);
  assert.match(page,/\+118,00\s+€/);
  assert.match(page,/150,00\s+€/);
  assert.match(page,/32,00\s+€/);
  assert.doesNotMatch(page,/Compte-local-demo|Message fictif|Contrepartie Démo/i);
  assert.match(await(await get('/')).text(),/Solde du trimestre[\s\S]*?\+118,00\s+€/);
  const year=await get('/solde?vue=annee');
  assert.match(await year.text(),/<h1>Solde de l’année<\/h1>[\s\S]*?\+118,00\s+€/);
  const preferred=year.headers.get('set-cookie').split(';')[0];
  const homeYear=await(await fetch(base+'/',{headers:{...headers,cookie:preferred}})).text();
  const mobile=homeYear.split('<div class="mobile-home">')[1].split('<header class="today-head')[0];
  assert.equal((mobile.match(/href="[^"]*\/solde"/g)||[]).length,1);
  assert.match(mobile,/Solde de l’année[\s\S]*?\+118,00\s+€/);

  assert.match(await(await upload(values)).text(),/0 mouvement\(s\) ajouté\(s\) · 2 doublon\(s\) ignoré/);
  assert.match(await(await get('/solde?vue=trimestre&periode='+prior)).text(),/Aucun mouvement affiché/);
  const db=require('../src/db');
  db.saveFixedCost({title:'Logiciel Annuel Démo',frequency:'an',amount_cents:5500});
  const menu=await(await get('/menu')).text();
  assert.match(menu,new RegExp(ingress+'/banque'));
  const bank=await(await get('/banque')).text();
  assert.match(bank,new RegExp('action="'+ingress+'/banque/import"'));
  assert.doesNotMatch(await(await get('/solde')).text(),/name="statements"/);
  assert.match(await(await get('/solde?vue=trimestre')).text(),/action="[^"]*\/solde\/actualiser"/);
  const statement=new FormData();
  statement.append('statements',new Blob([csv(row(bankDay(prior),'-55,00',{payee:'Logiciel Annuel Démo'}))]),'banque.csv');
  const shared=await post('/banque/import',statement);
  assert.equal(shared.status,200);
  const chartAfter= (await (await get('/')).text()).split('id="cash-history-mobile"')[1].split('</section>')[0];
  const monthAfter=chartAfter.split('data-month="'+prior.slice(0,7)+'"')[1].split('data-month=')[0];
  assert.match(monthAfter,/Sorties<\/dt><dd>55,00\s+€[\s\S]*Variation<\/dt><dd>-55,00\s+€/);
  const recap=await shared.text();
  assert.match(recap,/1 mouvement\(s\) ajouté/);
  assert.match(recap,/1 mise à jour · 1 nouveau mouvement/);
  assert.match(recap,/1 proposition à vérifier/);
  assert.match(recap,/2 débits à contrôler/);
  assert.match(recap,/Plus tard/);
  assert.match(await(await get('/banque')).text(),/1 proposition à vérifier/);
  assert.doesNotMatch(await(await get('/frais-fixes/import')).text(),/Logiciel Annuel Démo/);
  const fees=await(await get('/frais-fixes/import?maj=1')).text();
  assert.match(fees,/Logiciel Annuel Démo[\s\S]*?Jour bancaire/);
  const proposal=/name="proposal" value="([^"]+)"/.exec(fees)[1];
  assert.equal((await post('/frais-fixes/import/ignorer',new URLSearchParams({proposal}))).status,200);
  assert.match(await(await get('/banque')).text(),/0 propositions à vérifier/);
  assert.doesNotMatch(await(await get('/frais-fixes/import?maj=1')).text(),/name="proposal"/);
  assert.equal(db.listFixedCosts().find(c=>c.title==='Logiciel Annuel Démo').amount_cents,5500);
  const vatControl=await(await get('/tva-estimee?periode='+p.from+'&banque=1')).text();
  const reviewHash=/name="hash" value="([a-f0-9]{64})"/.exec(vatControl)[1];
  assert.equal((await post('/tva-estimee/banque/classer',new URLSearchParams({period:p.from,hash:reviewHash,action:'not_purchase'}))).status,302);
  assert.match(await(await get('/banque')).text(),/1 débit à contrôler/);

  assert.doesNotMatch(fees,/name="statements"/);
  assert.doesNotMatch(await(await get('/tva-estimee?periode='+prior)).text(),/Logiciel Annuel Démo/);
  const quarterVat=await(await get('/tva-estimee?periode='+prior+'&banque=1')).text();
  assert.match(quarterVat,/Logiciel Annuel Démo/);
  assert.match(quarterVat,/1 débit importé/);
  assert.doesNotMatch(quarterVat,/name="statements"/);
  assert.match(quarterVat,/Mettre à jour/);
  const pastHash=/name="hash" value="([a-f0-9]{64})"/.exec(quarterVat)[1];
  assert.equal((await post('/tva-estimee/banque/classer',new URLSearchParams({period:prior,hash:pastHash,action:'not_purchase'}))).status,302);
  assert.match(await(await get('/banque')).text(),/0 débits à contrôler/);

  assert.doesNotMatch(await(await get('/solde?vue=trimestre&periode='+prior)).text(),/-55,00\s+€/);
  assert.equal((await apply()).status,302);
  assert.match(await(await get('/solde?vue=trimestre&periode='+prior)).text(),/-55,00\s+€/);

  const vat=await(await get('/tva-estimee')).text();
  assert.match(vat,/Estimation incomplète/);
  assert.equal((await post('/solde/effacer',new URLSearchParams({period:p.from,view:'trimestre'}))).status,400);
  assert.equal((await post('/solde/effacer',new URLSearchParams({period:p.from,view:'trimestre',confirm:'1'}))).status,302);
  assert.match(await(await get('/solde')).text(),/Aucun mouvement affiché/);
});

test('mois, trimestre et année utilisent les mêmes opérations, et effacer un mois ne touche pas les autres',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-cash-year-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const location=path.join(dir,'cash.sqlite');
  const store=cashflowStore(location);
  const d='2026-12-06';
  const year=cashflowPeriod(d,'annee'), month=cashflowPeriod(d,'mois','2026-10-10'), quarter=cashflowPeriod(d,'trimestre');
  const sept=row('08/09/2026','500,00',{statement:'8',ref:'4'});
  const oct=row('03/10/2026','-120,00',{statement:'9',ref:'1'});
  const nov=row('05/11/2026','10,00',{statement:'10',ref:'2'});
  const january=row('05/01/2026','200,00',{statement:'1',ref:'1'});
  const dec=row('05/12/2026','-40,00',{statement:'11',ref:'1'});
  const future=row('07/12/2026','900,00');
  const yearCsv=csv(january,sept,oct,nov,dec,future);
  store.add(month,reviewCashflowFiles([csv(oct)],month));
  assert.deepEqual(store.add(year,reviewCashflowFiles([yearCsv],year)),{added:4,dupes:1,outside:1,ignored:0});
  assert.equal(store.summary(month).net,-12000);
  assert.equal(store.summary(quarter).net,-15000);
  assert.equal(store.summary(year).net,55000);
  assert.equal(store.summary(year).months.length,12);
  store.remove(month);
  assert.equal(store.summary(month).count,0);
  assert.equal(store.summary(quarter).net,-3000);
  assert.equal(store.summary(year).net,67000);
  const other=row('04/02/2026','12,00',{account:'OTHER-DEMO'});
  assert.throws(()=>store.add(year,reviewCashflowFiles([csv(other)],year)),/autre compte/);
  const secondAccount=row('15/06/2026','50,00',{account:'OTHER-DEMO'});
  store.add(year,reviewCashflowFiles([csv(secondAccount)],year));
  assert.equal(store.summary(year).mixed,true);
  assert.equal(store.summary(year).net,null);
  assert.equal(store.summary(quarter).net,-3000);
});

test('migration 1.8.24 : conserve le solde existant et met les prochains imports en attente',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-cash-migration-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const location=path.join(dir,'cash.sqlite');
  const db=new DatabaseSync(location);
  const first=reviewCashflowFiles([csv(row('03/10/2026','100,00'))],period);
  db.exec(`
    CREATE TABLE cashflow_quarters(period TEXT PRIMARY KEY,account_hash TEXT NOT NULL);
    CREATE TABLE cashflow_movements(id INTEGER PRIMARY KEY,period TEXT NOT NULL,day TEXT NOT NULL,cents INTEGER NOT NULL,
      signature TEXT NOT NULL,reference_hash TEXT,payee TEXT NOT NULL DEFAULT '',label TEXT NOT NULL DEFAULT '',memo TEXT NOT NULL DEFAULT '',
      UNIQUE(period,reference_hash));
  `);
  db.prepare('INSERT INTO cashflow_quarters VALUES (?,?)').run(period.from,first.account);
  db.prepare('INSERT INTO cashflow_movements(period,day,cents,signature) VALUES (?,?,?,?)')
    .run(period.from,first.rows[0].day,first.rows[0].cents,first.rows[0].signature);
  db.close();
  const store=cashflowStore(location);
  assert.equal(store.summary(period,false,true).net,10000);
  assert.equal(store.summary(period,false,true).pending,0);
  store.add(period,reviewCashflowFiles([csv(row('07/10/2026','-5,00'))],period));
  assert.equal(store.summary(period,false,true).net,10000);
  assert.equal(store.summary(period,false,true).pending,1);
  assert.equal(store.summary(period).net,9500);
  assert.equal(store.bankRows(period.from,period.today).length,2);
  store.applyBalance();
  assert.equal(cashflowStore(location).summary(period,false,true).net,9500);
  assert.equal(store.summary(period,false,true).pending,0);
});

test('historique bancaire : six mois sur deux années, bornes, dédoublonnage et absence de mélange',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-history-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=cashflowStore(path.join(dir,'cash.sqlite'));
  const d='2027-01-08', history=cashflowHistoryPeriod(d), span={from:'2026-07-01',today:'2027-01-09'};
  assert.deepEqual(history,{from:'2026-08-01',today:d});
  const income=row('08/01/2027','15000,00'), expense=row('08/01/2027','-10000,00');
  const batch=reviewCashflowFiles([csv(row('31/07/2026','500,00'),row('01/08/2026','100,00'),
    row('30/12/2026','-35,00'),income,expense,row('09/01/2027','900,00'))],span);
  store.add(span,batch);
  assert.equal(store.add(span,reviewCashflowFiles([csv(income,expense)],span)).dupes,2);
  const result=store.summary(history);
  assert.deepEqual(result.months.map(m=>[m.month,m.net,m.count]),[
    ['2026-08',10000,1],['2026-09',0,0],['2026-10',0,0],['2026-11',0,0],['2026-12',-3500,1],['2027-01',500000,2],
  ]);
  assert.equal(result.net,506500);
  assert.equal(store.summary(history,false,true).count,0);
  const mixed=cashflowStore(path.join(dir,'mixed.sqlite'));
  mixed.add(span,reviewCashflowFiles([csv(income)],span));
  mixed.add(span,reviewCashflowFiles([csv(row('04/10/2026','50,00',{account:'AUTRE'}))],span));
  assert.equal(mixed.summary(history).mixed,true);
  assert.equal(mixed.summary(history).net,null);
});
