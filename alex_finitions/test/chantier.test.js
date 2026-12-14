'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-chantier-'));
process.env.DATA_DIR = temp;
process.env.INGRESS_MODE = '1';
const { app, directHandler } = require('../src/server');
const db = require('../src/db');
const { aggregate, readLocalTime, dayKey, totals } = require('../src/chantier');
const basePath = '/api/hassio_ingress/batibot_chantier123';
let ingress, direct, origin, api;
const day = '2025-11-18';
const toMs = (s) => Date.parse(s);
const time = (hhmm) => day + 'T' + hhmm + ':00+01:00';

test.before(async () => {
  ingress = http.createServer(app);
  direct = http.createServer(directHandler);
  await Promise.all([ingress, direct].map(server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))));
  origin = 'http://127.0.0.1:' + ingress.address().port;
  api = 'http://127.0.0.1:' + direct.address().port;
});
test.after(async () => {
  await Promise.all([ingress, direct].map(server => new Promise(resolve => server.close(resolve))));
  db.closeDatabase();
  fs.rmSync(temp, { recursive: true, force: true });
});

function page(url, form) {
  return fetch(origin + basePath + url, {
    redirect: 'manual',
    method: form ? 'POST' : 'GET',
    headers: { 'x-ingress-path': basePath },
    body: form ? new URLSearchParams(form) : undefined,
  });
}
function event(id, token, zone, event, at) {
  return fetch(api + '/api/chantiers/' + id + '/presence', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ zone, event, at }),
  });
}
function project(client, extra = {}) {
  return { client, name: 'Cuisine test', zone: 'Zone Démo', address: 'Rue du Test 1', ...extra };
}
function fictitiousClient(name, address = 'Rue du Test 1') {
  return db.createClient({ name, jobsite_address: address, default_vat_rate: 21 });
}
function fixtureQuote(client, number) {
  return db.insertQuote({ client_id: client, client_name: 'Fictif', number, date: day, status: 'brouillon',
    validity_days: 30, default_vat_rate: 21, created_at: time('07:00'), updated_at: time('07:00') });
}

test('chantier : fiche et adresse obligatoires, association à un devis du même client, ou sans devis', async () => {
  const absent = await page('/chantiers', project(''));
  assert.equal(absent.status, 400);
  const noAddress = fictitiousClient('Sans adresse', '');
  const invalid = await page('/chantiers', project(noAddress, { address: '' }));
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /Indique l’adresse du chantier/);
  const guided = await page('/clients', { name: 'Nouveau fictif', jobsite_address: 'Rue Projet 3', default_vat_rate: 21, retour: '/chantiers/nouveau' });
  assert.match(guided.headers.get('location'), /\/chantiers\/nouveau\?client=\d+$/);
  const client = fictitiousClient('Client du devis');
  const other = fictitiousClient('Autre client');
  const quote = fixtureQuote(client, '2025-901');
  const draft = await page('/chantiers/nouveau?devis=' + quote);
  assert.equal(draft.status, 200);
  assert.match(await draft.text(), /2025-901/);
  assert.equal((await page('/chantiers', project(other, { quote }))).status, 400);
  const created = await page('/chantiers', project(client, { quote }));
  assert.equal(created.status, 302);
  assert.equal((await page('/chantiers/nouveau?devis=' + quote)).headers.get('location'), created.headers.get('location'));
  assert.match(await (await page('/clients/' + client + '/chantiers')).text(), /2025-901/);
  assert.match(await (await page('/devis/' + quote)).text(), /Voir le chantier/);
  const projectPath=created.headers.get('location').slice(basePath.length);
  const chantierId=projectPath.split('/').at(-1);
  const suffix='?depuis_chantier='+chantierId;
  const landing=await(await page(projectPath)).text();
  assert.ok(landing.includes('/clients/'+client+suffix));
  assert.ok(landing.includes('/devis/'+quote+suffix));
  for(const path of ['/clients/'+client,'/devis/'+quote]) {
    const markup=await(await page(path+suffix)).text();
    assert.ok(markup.includes('aria-label="Retour" href="'+basePath+projectPath+'"'));
    assert.ok(markup.includes('name="depuis_chantier" value="'+chantierId+'"'));
  }
  assert.match(await(await page('/clients/'+other+suffix)).text(),/aria-label="Retour" href="[^\"]*\/clients"/);
  const savedClient=await page('/clients/'+client,{name:'Client du devis',default_vat_rate:'21',depuis_chantier:chantierId});
  assert.equal(savedClient.headers.get('location'),basePath+projectPath);
  const savedQuote=await page('/devis/'+quote,{date:day,validity_days:'30',client_id:String(client),default_vat_rate:'21',depuis_chantier:chantierId});
  assert.equal(savedQuote.headers.get('location'),basePath+projectPath);
  assert.equal((await page('/clients/' + client + '/supprimer', {})).status, 409);
  assert.equal((await page('/devis/' + quote + '/supprimer', {})).status, 409);
  assert.equal((await page('/chantiers', project(client, { zone: 'zone démo' }))).status, 400);
  assert.equal((await page('/chantiers', project(client, { zone: 'Autre chantier' }))).status, 302);
  assert.match(await (await page('/chantiers')).text(), /Sans devis/);
  const list = await (await page('/chantiers')).text();
  assert.match(list, /<strong>Cuisine test<\/strong>\s*<span class="chantier-list-reference">C\d{2}02<\/span>/);
  assert.match(list, /<span class="chantier-list-reference">C\d{2}01<\/span>/);
});

test('webhook direct : clé par chantier, zone contrôlée, pas de dates futures, heures Bruxelles, appels inversés et doublons', async () => {
  const id = db.chantiers().create(project(fictitiousClient('Pointage fictif'), { zone: 'Pointage', quote: null }));
  const token = db.chantiers().token(id);
  assert.equal((await fetch(api + '/chantiers/' + id, { redirect: 'manual' })).status, 302);
  assert.equal((await event(id, null, 'Pointage', 'enter', time('08:00'))).status, 401);
  assert.equal((await event(id, '0'.repeat(64), 'Pointage', 'enter', time('08:00'))).status, 401);
  assert.equal((await event(id, token, 'Autre', 'enter', time('08:00'))).status, 400);
  assert.equal((await event(id, token, 'Pointage', 'wrong', time('08:00'))).status, 400);
  assert.equal((await event(id, token, 'Pointage', 'enter', '2099-01-01T10:00:00Z')).status, 400);
  assert.equal((await event(id, token, 'Pointage', 'enter', day + 'T08:00:00')).status, 400);
  assert.equal((await event(id, token, 'Pointage', 'enter', '2025-02-29T08:00:00Z')).status, 400);
  assert.equal(db.chantiers().days(id).length, 0);
  // Sortie reçue avant l'arrivée.
  assert.equal((await event(id, token, 'Pointage', 'leave', time('12:00'))).status, 200);
  let d = db.chantiers().day(id, day);
  assert.equal(d.arrival, null);
  assert.equal(d.departure, toMs(time("12:00")));
  assert.equal(d.seconds, 0);
  const samples = [['enter', '08:00'], ['leave', '16:00'], ['enter', '12:30'], ['leave', '10:00'], ['enter', '10:04']];
  const results = await Promise.all(samples.map(([kind, at]) => event(id, token, 'pointage', kind, time(at))));
  assert.ok(results.every(r => r.status === 200));
  const duplicate = await (await event(id, token, 'Pointage', 'enter', time('12:30'))).json();
  assert.equal(duplicate.duplicate, true);
  d = db.chantiers().day(id, day);
  assert.equal(d.arrival, toMs(time('08:00')));
  assert.equal(d.departure, toMs(time('16:00')));
  assert.equal(d.seconds, 8 * 3600);
  assert.equal(d.pause, 30);
  assert.equal(d.people, 2);
  assert.equal(db.chantiers().days(id).length, 1);
  const localMidnight = await (await event(id, token, 'Pointage', 'enter', '2025-11-18T23:10:00Z')).json();
  assert.equal(localMidnight.day, '2025-11-19');
  assert.equal(db.chantiers().day(id, '2025-11-19').provenance, 'Home Assistant — première arrivée');
  const noTime = await (await event(id, token, 'Pointage', 'enter')).json();
  assert.equal(noTime.day, dayKey());
});

test('pause : bornes inclusives et sortie consommée une seule fois ; passage à l’heure d’été de Bruxelles', () => {
  const rows = [
    { event: 'leave', at_ms: 0 },
    { event: 'enter', at_ms: 5 * 60000 },
    { event: 'enter', at_ms: 7 * 60000 },
    { event: 'leave', at_ms: 10 * 60000 },
    { event: 'enter', at_ms: (720 + 10) * 60000 },
    { event: 'leave', at_ms: 740 * 60000 },
    { event: 'enter', at_ms: (740 + 721) * 60000 },
  ];
  assert.equal(aggregate(rows).pause, 725);
  assert.ok(Number.isNaN(readLocalTime('2025-03-30', '02:30')));
  assert.equal(readLocalTime('2025-10-26', '02:30'), toMs('2025-10-26T00:30:00Z'));
  assert.equal(readLocalTime('2025-10-26', '02:30', toMs('2025-10-26T01:30:00Z')), toMs('2025-10-26T01:30:00Z'));
});

test('effectif du chantier : défaut des nouvelles journées et ajustement sans retoucher les heures',async()=>{
  const client=fictitiousClient('Équipe test'), S=db.chantiers();
  const id=S.create(project(client,{zone:'Équipe test',quote:null}));
  const other=S.create(project(client,{zone:'Autre équipe test',quote:null}));
  const uri='/chantiers/'+id, token=S.token(id);
  for(const [kind,at] of [['enter','2025-11-17T08:00:00+01:00'],['leave','2025-11-17T16:00:00+01:00']])
    assert.equal((await event(id,token,'Équipe test',kind,at)).status,200);
  assert.equal(S.day(id,'2025-11-17').people,2);
  assert.equal((await page(uri+'/effectif',{people:'0'})).status,400);
  assert.equal((await page(uri+'/effectif',{people:'3'})).status,302);
  assert.equal(S.get(other).default_people,2);
  assert.equal(S.day(id,'2025-11-17').people,2);
  assert.match(await(await page(uri+'/heures?date='+day)).text(),/placeholder="3 par défaut"/);
  for(const [kind,at] of [['enter',time('08:00')],['leave',time('16:00')]])
    assert.equal((await event(id,token,'Équipe test',kind,at)).status,200);
  const before=S.day(id,day);
  assert.equal(before.people,3);
  const view=await(await page(uri)).text();
  assert.match(view,/chantier-hours-tools[\s\S]*?data-chantier-day-picker[\s\S]*?Par défaut : 3 pers\./);
  assert.doesNotMatch(view,/Heure de Bruxelles\. La pause|Ouvrir la journée/);
  assert.match(view,/aria-label="Retirer une personne"/);
  assert.match(view,/aria-label="Ajouter une personne"/);
  assert.match(view, /chantier-day-compact[\s\S]*?chantier-day-times">08:00 → 16:00 · <strong>8 h<\/strong>/);
  assert.match(view, /chantier-day-pause">Pause : 0 min <span>\(pause non déduite\)<\/span><\/p>[\s\S]*?chantier-crew-stepper/);
  const hoursList=view.split('<div class="chantier-hours-list">')[1].split('</section>')[0];
  assert.doesNotMatch(hoursList, /Home Assistant|Saisie manuelle/);
  const step={day,delta:'-1',expected:'3'};
  const adjusted=await page(uri+'/heures/effectif',step);
  assert.equal(adjusted.status,302);
  assert.match(adjusted.headers.get('location'),/equipe=jour#jour-2025-11-18$/);
  assert.match((await page(uri+'/heures/effectif',step)).headers.get('location'),/equipe=retenter/);
  assert.equal((await page(uri+'/heures/effectif',{...step,day:'2025-11-16'})).status,404);
  assert.equal((await page(uri+'/heures/effectif',{...step,delta:'4'})).status,400);
  const after=S.day(id,day);
  assert.deepEqual([after.arrival,after.departure,after.pause],[before.arrival,before.departure,before.pause]);
  assert.equal(after.people,2);
  assert.equal(totals(S.days(id),[]).hours,32);
  assert.match((await(await page(uri+'/synthese')).json()).labor,/1\s440,00/);
  assert.equal((await page(uri+'/effectif',{people:'1'})).status,302);
  assert.equal(S.day(id,day).people,2);
  assert.equal(S.day(id,day).basePeople,3);
  assert.equal(S.day(id,'2025-11-19').people,1);
  S.saveDay(id,'2025-11-19',{arrival:toMs('2025-11-19T08:00:00+01:00')});
  assert.equal((await page(uri+'/effectif',{people:'4'})).status,302);
  assert.equal(S.day(id,'2025-11-19').people,1);
});

test('corrections et dépenses : 8 h × 3 × 45 €, stock 100 € + 15 %, aucune facture', async () => {
  const client = fictitiousClient('Synthèse fictive');
  const id = db.chantiers().create(project(client, { zone: 'Synthèse', quote: null }));
  const S = db.chantiers();
  const token = S.token(id);
  await event(id, token, 'Synthèse', 'enter', time('08:00'));
  await event(id, token, 'Synthèse', 'leave', time('15:00'));
  const detail = await page('/chantiers/' + id);
  assert.match(await detail.text(), /Total à facturer HTVA/);
  const form = await page('/chantiers/' + id + '/heures?date=' + day);
  const formMarkup=await form.text();
  assert.match(formMarkup, /15:00:00/);
  assert.match(formMarkup, /class="chantier-day-pair chantier-day-times">\s*<label>Arrivée[^\n]*\n\s*<label>Départ/);
  assert.match(formMarkup, /class="chantier-day-pair">\s*<label>Pause \(min\)[^\n]*\n\s*<label>Personnes/);
  assert.match(formMarkup, /<details class="chantier-day-note">\s*<summary>Note \(facultative\)/);
  assert.match(formMarkup, /aria-label="Retour" href="[^"]*\/chantiers\/\d+#heures"/);
  const css=fs.readFileSync(path.join(__dirname,'../public/style.css'),'utf8');
  assert.match(css,/\.chantier-day-pair \{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css,/\.chantier-day-pair input\s*\{[^}]*max-width: 100%[^}]*height: 44px/);
  const firstRevision = S.day(id, day).revision;
  await event(id, token, 'Synthèse', 'leave', time('16:00'));
  const edits = { day, revision: firstRevision, arrival: '08:00', departure: '16:00', pause: '45', people: '3', note: 'Pause vérifiée' };
  const stale = await page('/chantiers/' + id + '/heures', edits);
  assert.equal(stale.status, 409);
  edits.revision = S.day(id, day).revision;
  assert.equal((await page('/chantiers/' + id + '/heures', edits)).status, 302);
  await event(id, token, 'Synthèse', 'enter', time('16:30'));
  assert.equal(S.day(id, day).pause, 45);
  assert.equal(S.day(id, day).people, 3);
  assert.equal(S.day(id, day).note, 'Pause vérifiée');
  assert.match(await(await page('/chantiers/'+id+'/heures?date='+day)).text(),/<details class="chantier-day-note" open>[\s\S]*?>Pause vérifiée<\/textarea>/);
  assert.equal((await page('/chantiers/' + id + '/heures', { ...edits, day: '2099-01-01' })).status, 400);
  assert.equal((await page('/chantiers/' + id + '/depenses/nouvelle')).status, 200);
  const expense = { day, description: 'Vis', quantity: '2', kind: 'stock', net: '100,00', source: 'Test catalogue' };
  assert.equal((await page('/chantiers/' + id + '/depenses', expense)).status, 302);
  const e = S.expenses(id)[0];
  assert.equal(e.supplier, 'Stock Alexandre');
  assert.equal(e.quantity_milli, 2000);
  assert.equal(e.net_cents, 10000);
  const projectHtml = await (await page('/chantiers/' + id)).text();
  assert.doesNotMatch(projectHtml, /Pause vérifiée/);
  const expenseSection = projectHtml.split('<section class="card" id="depenses">')[1].split('</section>')[0];
  assert.match(expenseSection, /Date<\/span><span>Fournisseur<\/span><span>Montant HTVA/);
  assert.match(expenseSection, new RegExp('class="chantier-expense-grid chantier-expense-row" href="[^"]*/chantiers/' + id + '/depenses/' + e.id + '"'));
  assert.match(expenseSection, /<time datetime="[^"]+">[^<]+<\/time>[\s\S]*?>Stock Alexandre<\/span>[\s\S]*?<strong>100,00/);
  assert.doesNotMatch(expenseSection, /121,00|Test catalogue|Qté/);
  const expenseHtml=await (await page('/chantiers/'+id+'/depenses/'+e.id)).text();
  assert.match(expenseHtml, /name="source" value="Test catalogue"/);
  assert.match(expenseHtml, /class="chantier-expense-delete"[^>]+onsubmit="return confirm\('[^']+'\);">[\s\S]*?Supprimer la dépense[\s\S]*?class="card stack expense-form"/);
  assert.deepEqual(totals(S.days(id), S.expenses(id)), {
    hours: 24, labor: 108000, materials: 10000, margin: 1500, billable: 119500,
  });
  assert.match((await (await page('/chantiers/' + id + '/synthese')).json()).billable, /^1\s195,00/);
  assert.equal(db.listInvoices().length, 0);
  assert.equal((await page('/chantiers/' + id + '/depenses/' + e.id, { ...expense, net: '80' })).status, 302);
  const other = db.chantiers().create(project(client, { zone: 'Dépense distincte', quote: null }));
  assert.equal((await page('/chantiers/' + other + '/depenses/' + e.id + '/supprimer', {})).status, 404);
  assert.equal((await page('/chantiers/' + id + '/depenses/' + e.id + '/supprimer', {})).status, 302);
  assert.equal(S.expenses(id).length, 0);
});

test('Chantier démo : la même facture saisie et liée depuis Octopus ne compte qu’une fois', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const sql = new DatabaseSync(path.join(temp,'app.db'));
  try {
    const client = fictitiousClient('Chantier démo démo');
    const id = db.chantiers().create(project(client, { zone: 'Chantier démo doublon test', quote: null }));
    const uri = '/chantiers/' + id;
    const manual = { day, description:'Ancien relevé Sheets', quantity:'1', kind:'facture', supplier:'Exemple 3 SRL', invoice:'20/987656', net:'110,00' };
    const remote=sql.prepare(`INSERT INTO peppol_purchase_invoices
      (buyer,identity,reference,supplier,day,ht,tax,gross,credit,job_refs)
      VALUES (?,?,?,?,?,11000,2310,13310,0,'["Chantier démo"]')`);
    const add=(identity,reference,supplier)=>Number(remote.run('BE0800478939',identity,reference,supplier,day).lastInsertRowid);
    const duplicate=add('demo-vector-duplicate','20/987656','SRL EXEMPLE 3');
    const distinct=add('demo-vector-distinct','20/987657','EXEMPLE 3 SRL');
    // Build the historical state directly: the old app allowed both records.
    assert.equal((await page(uri+'/depenses',manual)).status,302);
    const beforeLink=await (await page(uri)).text();
    assert.match(beforeLink,/Dépense en double à vérifier/);
    assert.ok(beforeLink.includes('/achats-peppol/factures/'+duplicate+'">Facture Octopus'));
    sql.prepare('INSERT INTO peppol_project_links VALUES (?,?)').run(duplicate,id);
    sql.prepare('INSERT INTO peppol_project_links VALUES (?,?)').run(distinct,id);
    const html=await (await page(uri)).text();
    assert.match(html,/Ancien relevé Sheets/);
    assert.match(html,/Dépense en double à vérifier/);
    assert.match(html,/Dépense enregistrée<\/a>/);
    assert.equal((html.match(new RegExp('/achats-peppol/factures/'+duplicate+'(?=["#])','g'))||[]).length,1);
    assert.match(html,new RegExp('class="chantier-expense-grid chantier-expense-row" href="[^"]*/achats-peppol/factures/'+distinct+'"'));
    assert.match((await (await page(uri+'/synthese')).json()).materials,/220,00/);
    // New duplicates are rejected in either order; same amount alone doesn't match.
    const manualAgain=await page(uri+'/depenses',{...manual,supplier:'SRL EXEMPLE 3',invoice:'20 / 987656'});
    assert.equal(manualAgain.status,400);
    assert.match(await manualAgain.text(),/Aucun doublon ajouté/);
    const afterPeppol=await page(uri+'/depenses',{...manual,invoice:'20/987657'});
    assert.equal(afterPeppol.status,400);
    assert.equal((await page(uri+'/depenses',{...manual,invoice:'20/987658'})).status,302);
    assert.equal((await page(uri+'/depenses',{...manual,invoice:'20/987657',supplier:'Autre fournisseur'})).status,302);
    assert.equal(db.chantiers().expenses(id).length,3);
    const other=db.chantiers().create(project(client,{zone:'Autre site sans doublon',quote:null}));
    assert.doesNotMatch(await (await page('/chantiers/'+other)).text(),/Dépense en double à vérifier/);
  } finally { sql.close(); }
});

test('tarif horaire modifiable depuis la fiche, enregistré par chantier et répercuté dans les deux synthèses', async () => {
  const client = fictitiousClient('Tarif chantier test'), S = db.chantiers();
  const id = S.create(project(client, { zone: 'Tarif suivi', quote: null }));
  const other = S.create(project(client, { zone: 'Tarif indépendant', quote: null }));
  const uri = '/chantiers/' + id;
  S.saveDay(id, day, { arrival: toMs(time('08:00')), departure: toMs(time('10:00')), people: 2 });
  S.saveExpense(id, null, { day, description: 'Stock fictif', quantity: 1000, supplier: 'Stock', invoice: '', reference: '',
    net: 10000, payment: '', kind: 'stock', source: '' });
  const start = await (await page(uri)).text();
  assert.match(start, /<summary[^>]+>.*data-sum="rate">45,00\s€\/h/);
  assert.match(start, new RegExp('action="' + basePath + uri + '/tarif"'));
  const save = await page(uri + '/tarif', { rate: '52,75' });
  assert.equal(save.status, 302);
  assert.equal(save.headers.get('location'), basePath + uri + '?tarif=ok#titre-synthese');
  const html = await (await fetch(origin + save.headers.get('location'), { headers: { 'x-ingress-path': basePath } })).text();
  assert.match(html, /data-sum="rate">52,75\s€\/h/);
  assert.match(html, /data-sum="labor">211,00\s€/);
  assert.match(html.match(/data-sum="billable">[^<]+/)[0], /326,00\s€/);
  assert.match(html, /Tarif mis à jour pour ce chantier/);
  assert.deepEqual(await (await page(uri + '/synthese')).json(), {
    hours: '4 h', labor: '211,00\u00a0€', rate: '52,75\u00a0€/h',
    materials: '100,00\u00a0€', margin: '15,00\u00a0€', billable: '326,00\u00a0€',
  });
  assert.equal(S.get(other).rate_cents, 4500);
  assert.equal(S.day(id, day).seconds, 7200);
  for (const rate of ['', '-2', '1e2', '45,123', '10000', '10abc']) {
    const rejected = await page(uri + '/tarif', { rate });
    assert.equal(rejected.status, 400);
    assert.match(await rejected.text(), /<details class="chantier-rate" open>/);
    assert.equal(S.get(id).rate_cents, 5275);
  }
  assert.equal((await page(uri + '/tarif', { rate: '45.00' })).status, 302);
  assert.equal(S.get(id).rate_cents, 4500);
});

test('migration additive et réexécutable avec un client et un devis historiques', () => {
  const client = fictitiousClient('Ancien client');
  const quote = fixtureQuote(client, '2025-902');
  const paths = path.join(temp, 'migration');
  fs.mkdirSync(paths);
  const active = path.join(temp, 'app.db');
  const clone = path.join(paths, 'app.db');
  fs.copyFileSync(active, clone);
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(clone);
  old.exec('DROP TABLE chantier_expenses; DROP TABLE chantier_events; DROP TABLE chantier_days; DROP TABLE chantier_managed_zones; DROP TABLE chantiers;');
  old.close();
  db.openDatabase(paths);
  assert.equal(db.getClient(client).name, 'Ancien client');
  assert.equal(db.getQuote(quote).number, '2025-902');
  assert.equal(db.chantiers().list().length, 0);
  const projectId = db.chantiers().create(project(client, { zone: 'Migration', quote }));
  db.openDatabase(paths);
  assert.equal(db.chantiers().get(projectId).quote_id, quote);
});


test('saisie manuelle après minuit : horaires passés ou à venir le même jour, sans ouvrir de jour futur', async (t) => {
  t.mock.method(Date, 'now', () => toMs('2026-12-05T00:17:00+01:00'));
  const id = db.chantiers().create(project(fictitiousClient('Saisie minuit'), { zone: 'Saisie minuit', quote: null }));
  const S = db.chantiers();
  const day = '2026-12-05';
  const route = '/chantiers/' + id + '/heures';
  const form = (fields) => page(route, { day, revision: S.day(id, day).revision, pause: '0', ...fields });

  assert.equal((await form({ arrival: '00:01', departure: '00:14' })).status, 302);
  assert.equal(S.day(id, day).seconds, 13 * 60);
  assert.equal((await form({ arrival: '00:01', departure: '00:22' })).status, 302);
  assert.equal(S.day(id, day).seconds, 21 * 60);

  const invalid = await form({ arrival: '25:01', departure: '00:22' });
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /L’heure d’arrivée n’est pas valide/);
  const reversed = await form({ arrival: '00:22', departure: '00:01' });
  assert.equal(reversed.status, 400);
  assert.match(await reversed.text(), /Le départ ne peut pas précéder l’arrivée/);
  assert.equal((await form({ day: '2026-12-06', arrival: '00:01', departure: '00:22' })).status, 400);
  assert.equal((await event(id, S.token(id), 'Saisie minuit', 'leave', day + 'T00:22:00+01:00')).status, 400);
  assert.equal(S.days(id).length, 1);
});

test('photos de dépenses : plusieurs justificatifs privés, remplacement et contrôles', async () => {
  const client = fictitiousClient('Justificatifs fictifs');
  const S = db.chantiers();
  const id = S.create(project(client, { zone: 'Photos test', quote: null }));
  const other = S.create(project(client, { zone: 'Autre zone photos', quote: null }));
  const root = '/chantiers/' + id + '/depenses';
  const fields = { day, description: 'Vis', quantity: '1', kind: 'facture', invoice: 'F-TEST', supplier: 'Fournisseur fictif', net: '20' };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=', 'base64');
  const image = new Blob([png], { type: 'application/octet-stream' });
  const image2 = new Blob([png], { type: 'image/png' });
  const bad = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'image/png' });
  const send = (path, photos, extra = {}) => {
    const body = new FormData();
    for (const [k,v] of Object.entries({ ...fields, ...extra })) body.append(k,v);
    for (const photo of photos) body.append('receipt_photos', photo, 'justificatif.png');
    return fetch(origin + basePath + path, { method: 'POST', headers: { 'x-ingress-path': basePath }, body, redirect: 'manual' });
  };
  const form = await page(root + '/nouvelle');
  assert.match(await form.text(), /multipart\/form-data/);
  const wrong = await send(root, [bad]);
  assert.equal(wrong.status, 400);
  assert.match(await wrong.text(), /Choisis des photos JPEG/);
  assert.equal(S.expenses(id).length, 0);
  assert.equal((await send(root, Array(6).fill(image))).status, 400);
  assert.equal((await send(root, [new Blob([Buffer.alloc(8 * 1024 * 1024 + 1)])])).status, 400);
  assert.equal(S.expenses(id).length, 0);
  assert.equal((await send(root, [image, image2])).status, 302);
  let [expense] = S.expenses(id);
  assert.equal(expense.photo_count, 2);
  assert.equal(expense.net_cents, 2000);
  let photos = S.expensePhotos(id, expense.id);
  const photoLink = root + '/' + expense.id + '/photos/' + photos[0].id;
  const fetched = await page(photoLink);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers.get('content-type'), 'image/png');
  assert.equal(fetched.headers.get('cache-control'), 'private, no-store');
  assert.equal(fetched.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), png);
  const publicAccess = await fetch(api + photoLink, { redirect: 'manual' });
  assert.equal(publicAccess.status, 302);
  assert.equal((await page(photoLink.replace('/chantiers/' + id + '/', '/chantiers/' + other + '/'))).status, 404);
  const edit = root + '/' + expense.id;
  const listHtml=await (await page('/chantiers/' + id)).text();
  assert.ok(listHtml.includes('chantier-expense-row" href="'+basePath+edit+'"'));
  const detailHtml=await (await page(edit)).text();
  assert.match(detailHtml, /Voir la photo 1/);
  assert.match(detailHtml, /Voir la photo 2/);
  assert.equal((await send(edit, [bad], { remove_photo: String(photos[0].id) })).status, 400);
  assert.equal((await page(photoLink)).status, 200);
  assert.equal((await send(edit, [image, image, image, image])).status, 400);
  assert.equal((await send(edit, [image], { remove_photo: String(photos[0].id) })).status, 302);
  assert.equal((await page(photoLink)).status, 404);
  photos = S.expensePhotos(id, expense.id);
  assert.equal(photos.length, 2);
  const remaining = edit + '/photos/' + photos[0].id;
  assert.equal((await page(edit + '/supprimer', {})).status, 302);
  assert.equal((await page(remaining)).status, 404);
});

test('lecture locale : accès privé et aucun changement sans enregistrement de la dépense', async () => {
  const S = db.chantiers();
  const id = S.create(project(fictitiousClient('OCR fictif'), { zone: 'OCR test', quote: null }));
  const path = '/chantiers/' + id + '/depenses/lire-facture';
  assert.equal((await fetch(api + path, { method: 'POST', redirect: 'manual' })).status, 401);
  assert.equal((await page(path, {})).status, 400);
  assert.equal((await page(path, { photo_id: '999999', expense_id: '999999' })).status, 404);
  assert.equal(S.expenses(id).length, 0);
});

test('pointage après minuit : une seule ligne, un seul comptage, ordre de réception indifférent', async () => {
  const S = db.chantiers();
  const zone = 'Nuit de test';
  const id = S.create(project(fictitiousClient('Nuit fictive'), { zone, quote: null }));
  const token = S.token(id);
  const depart = '2025-11-19T09:31:00+01:00';
  const root = '/chantiers/' + id;
  assert.equal((await event(id, token, zone, 'leave', depart)).status, 200);
  assert.match(await (await page(root)).text(), /sortie sans arrivée/);
  assert.equal((await event(id, token, zone, 'enter', time('23:54'))).status, 200);
  const days = S.days(id);
  assert.equal(days.length, 1);
  assert.equal(days[0].day, day);
  assert.equal(days[0].departureDay, '2025-11-19');
  assert.equal(days[0].seconds, (9 * 60 + 37) * 60);
  assert.equal(totals(days, []).labor, 86550);
  assert.equal(S.day(id, day).seconds, days[0].seconds);
  assert.equal(S.day(id, '2025-11-19').seconds, 0);
  assert.match(await (await page(root)).text(), /23:54 → 09:31 \(19\/11\/2025\) · <strong>9 h 37<\/strong>/);
  assert.match(await (await page(root + '/heures?date=' + day)).text(), /name="overnight" value="1" checked/);
  const duplicate = await (await event(id, token, zone, 'leave', depart)).json();
  assert.equal(duplicate.duplicate, true);
  assert.equal(S.days(id).length, 1);

  const corrected = await page(root + '/heures', {
    day, revision: S.day(id, day).revision, arrival: '23:54', departure: '09:30',
    overnight: '1', note: 'Sortie corrigée', people: '1', pause: '15',
  });
  assert.equal(corrected.status, 302);
  assert.equal(S.days(id).length, 1);
  assert.equal(S.days(id)[0].seconds, (9 * 60 + 36) * 60);
  assert.equal(totals(S.days(id), []).labor, 43200);
  await event(id, token, zone, 'enter', '2025-11-19T12:00:00+01:00');
  await event(id, token, zone, 'leave', '2025-11-19T13:00:00+01:00');
  assert.equal(S.day(id, '2025-11-19').seconds, 3600);
  assert.equal(S.day(id, '2025-11-19').pause, 0);
});

test('la nuit du changement d’heure compte les heures réelles et ne rattache pas une sortie de plusieurs jours après', () => {
  const S = db.chantiers();
  const zone = 'Nuit changement heure';
  const id = S.create(project(fictitiousClient(zone), { zone, quote: null }));
  const token = S.token(id);
  const send = (event, at) => assert.equal(S.event(id, token, { zone, event, at }).status, 200);
  send('enter', '2025-10-25T23:00:00+02:00');
  send('leave', '2025-10-26T04:00:00+01:00');
  assert.equal(S.day(id, '2025-10-25').seconds, 6 * 3600);
  send('enter', '2025-10-26T21:00:00+01:00');
  send('leave', '2025-10-29T04:00:00+01:00');
  assert.equal(S.day(id, '2025-10-26').seconds, 0);
  assert.equal(S.day(id, '2025-10-29').seconds, 0);
});

test('le crayon renomme seulement le chantier et garde adresse, pointage et dépenses',async()=>{
  const client=fictitiousClient('Client du chantier à renommer');
  const S=db.chantiers();
  const id=S.create(project(client,{name:'Kathleen test',zone:'Renommer sans toucher la zone',quote:null}));
  const uri='/chantiers/'+id;
  const token=S.token(id);
  assert.equal((await event(id,token,'Renommer sans toucher la zone','enter',time('08:00'))).status,200);
  assert.equal((await page(uri+'/depenses',{day,description:'Vis test',quantity:'1',kind:'stock',net:'3,50'})).status,302);
  const old=S.get(id), oldDay=S.day(id,day), expenses=S.expenses(id);
  const firstHtml=await (await page(uri)).text();
  assert.match(firstHtml,/aria-label="Renommer le chantier : Kathleen test"/);
  assert.ok(firstHtml.includes('action="'+basePath+uri+'/nom"'));
  for(const name of ['', 'a'.repeat(121), 'Un\nDeux']){
    const invalid=await page(uri+'/nom',{name});
    assert.equal(invalid.status,400);
    assert.ok((await invalid.text()).includes('class="chantier-name-editor" open'));
    assert.equal(S.get(id).name,old.name);
  }
  const created=await page(uri+'/nom',{name:'  Bureaux Es-Libris test  ',address:'Adresse à ignorer',zone:'Zone à ignorer'});
  assert.equal(created.status,302);
  assert.match(created.headers.get('location'),/\?nom=ok#nom-chantier$/);
  assert.deepEqual({...S.get(id)},{...old,name:'Bureaux Es-Libris test'});
  assert.equal(S.token(id),token);
  assert.deepEqual(S.day(id,day),oldDay);
  assert.deepEqual(S.expenses(id),expenses);
  assert.match(await (await page(uri+'?nom=ok')).text(),/Nom du chantier enregistré/);
  assert.equal((await event(id,token,'Renommer sans toucher la zone','leave',time('16:00'))).status,200);
  assert.equal(S.day(id,day).seconds,28800);
});
