'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {reviewPeppol,createFixedPeppolReview}=require('../src/fixed-cost-peppol');
const {purchaseStore}=require('../src/octopus-purchases');
const {fixedCostVatStoreForFile}=require('../src/fixed-cost-vat-store');
const {todayISO}=require('../src/format');
const buyer='BE0800478939';
const cfg=()=>({company:buyer});
const cost=(title,extra={})=>({id:1,title,amount_cents:6500,frequency:'mois',vat_basis:'tvac',...extra});
const invoice=(id,day,gross,supplier='Orange Belgium NV',vendor='ORANGE')=>({
  id,reference:'INV-'+id,day,gross,tax:Math.round(gross*21/121),ht:gross-Math.round(gross*21/121),
  supplier,identity:JSON.stringify([vendor,'INV-'+id,false]),
});

test('propositions Octopus : un seul changement par frais connu, contrat ambigu écarté',()=>{
  const existing=[cost('Téléphone Orange')];
  const rows=[invoice(1,'2026-10-10',6500),invoice(2,'2026-11-10',6700),invoice(3,'2026-12-10',6900)];
  const review=reviewPeppol(existing,rows,undefined,buyer,'2026-12-12');
  assert.equal(review.proposals.length,1);
  assert.equal(review.proposals[0].amount,6900);
  assert.equal(review.proposals[0].invoice.id,3);
  assert.equal(reviewPeppol(existing,[...rows,invoice(7,'2026-12-13',3000)],undefined,buyer,'2026-12-14').proposals.length,0);
  assert.equal(reviewPeppol([...existing,cost('Internet Orange',{id:2})],rows).proposals.length,0);
  assert.equal(reviewPeppol([cost('Téléphone Orange',{bank_amount_date:'2026-12-11'})],rows).proposals.length,0);
  assert.equal(reviewPeppol([cost('Téléphone Orange',{vat_basis:'non_precise'})],rows).proposals.length,0);
  assert.equal(reviewPeppol(existing,rows,undefined,buyer,'2027-04-12').proposals.length,0);
  assert.equal(reviewPeppol(existing,rows,new Set([review.proposals[0].key]),buyer).proposals.length,0);
});

test('frais variables : moyenne significative uniquement ; récurrence inconnue au bilan',()=>{
  const existing=[cost('Téléphone Orange',{variable_amount:1})];
  const rows=[invoice(1,'2026-10-04',6500),invoice(2,'2026-11-04',6600),invoice(3,'2026-12-04',6700)];
  assert.equal(reviewPeppol(existing,rows).proposals.length,0);
  rows.push(invoice(4,'2027-01-04',10000));
  const result=reviewPeppol(existing,rows);
  assert.equal(result.proposals.length,1);
  assert.equal(result.proposals[0].amount,7767);
  assert.equal(result.proposals[0].average,true);
  const rec=['2026-09-10','2026-10-10','2026-11-10'].map((day,i)=>invoice(i+7,day,3000,'Exemple Logiciel','EX'));
  const all=reviewPeppol(existing,[...rows,...rec]);
  assert.equal(all.proposals.length,1);
  assert.deepEqual(all.possible,[{supplier:'Exemple Logiciel',months:3,gross:3000}]);
});

test('Frais fixes : badge, décision manuelle, rejet des modifications anciennes et contrôle mensuel durable',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-fixed-peppol-'));
  fs.writeFileSync(path.join(dir,'options.json'),JSON.stringify({octopus_sync:true}));
  process.env.DATA_DIR=dir;
  process.env.INGRESS_MODE='1';
  const db=require('../src/db');
  const { app }=require('../src/server');
  const s=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>s.once('listening',resolve));
  t.after(async()=>{ await new Promise(resolve=>s.close(resolve));db.closeDatabase();fs.rmSync(dir,{recursive:true,force:true}); });
  const base='http://127.0.0.1:'+s.address().port;
  const file=path.join(dir,'app.db');
  const costs=fixedCostVatStoreForFile(file), purchases=purchaseStore(file);
  const today=todayISO();
  const created=cost('Téléphone Orange');
  costs.saveFixedCost({...created,vat_rate_bps:2100,bank_day:10});
  const get=async route=>await(await fetch(base+route)).text();
  const getToken=async()=>((await get('/frais-fixes')).match(/name="proposal" value="([a-f0-9]+)"/)||[])[1];
  const add=(id,amount)=>{const a=invoice(id,today,amount);
    purchases.record(buyer,{fileName:a.reference+'.xml',fileDate:today},'imported',1,
      {number:a.reference,supplierName:a.supplier,date:today,credit:false},a);
  };
  const submit=(body,origin=base)=>fetch(base+'/frais-fixes/peppol',{method:'POST',
    headers:{origin},body:new URLSearchParams(body),redirect:'manual'});
  assert.doesNotMatch(await get('/'),/fixed-peppol-badge/);
  add(1,6900);
  assert.match(await get('/'),/fixed-peppol-badge" role="img" aria-label="1 proposition de frais fixes">1/);
  const fixedPage=await get('/frais-fixes');
  assert.match(fixedPage,/Propositions Octopus/);
  assert.doesNotMatch(fixedPage,/Bilan mensuel des frais fixes|Marquer le bilan comme vérifié/);
  assert.equal(costs.getFixedCost(1).amount_cents,6500);
  const token=await getToken();
  assert.ok(token);
  assert.equal((await submit({proposal:token,action:'accepter'},'https://cross-site.invalid')).status,403);
  const updated=await submit({proposal:token,action:'accepter'});
  assert.equal(updated.status,302);
  assert.equal(costs.getFixedCost(1).amount_cents,6900);
  assert.equal(costs.getFixedCost(1).bank_day,10);
  assert.equal(costs.getFixedCost(1).vat_rate_bps,2100);
  assert.equal(costs.getFixedCost(1).peppol_amount_date,today);
  assert.doesNotMatch(await get('/'),/fixed-peppol-badge/);
  assert.equal((await submit({proposal:token,action:'accepter'})).status,409);
  let current=today;
  const monthly=createFixedPeppolReview({costs,purchases,config:cfg,now:()=>current});
  assert.ok(monthly.data(undefined,true).monthly);
  assert.equal((await submit({action:'bilan',month:today.slice(0,7)})).status,302);
  assert.equal(monthly.data(undefined,true).monthly,null);
  const end=new Date(today.slice(0,7)+'-01T00:00:00Z');end.setUTCMonth(end.getUTCMonth()+1);
  current=end.toISOString().slice(0,10);
  assert.ok(monthly.data(undefined,true).monthly);
});
