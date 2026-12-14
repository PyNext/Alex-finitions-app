'use strict';

const express = require('express');
const { randomBytes } = require('node:crypto');
const db = require('./db');
const { MAX_PHOTOS, EXTENSIONS, photoType, receiptUpload } = require('./receipt-photos');
const { readReceiptPhoto } = require('./receipt-ocr');
const { defaultSite, parsePoint, clientSitePoint } = require('./chantier-gps');
const { isValidISODate, parseDecimal, formatQtyInput, formatFixed, formatMoney } = require('./format');
const { totals, purchaseVat, dayKey, adjacentDay, timeLabel, readLocalTime, MARGIN, STOCK } = require('./chantier');

const { KINDS, ProjectBillingError } = require('./project-billing');
const { projectInvoiceKey, uniqueProjectPurchases } = require('./project-invoice-key');
const store = db.chantiers;
const text = (value) => typeof value === 'string' ? value.trim() : '';
const numId = (value) => /^\d{1,15}$/.test(value) ? Number(value) : 0;
const decimal = (value, scale, min, max) => {
  const clean = text(value);
  if (!/^\d+(?:[,.]\d+)?$/.test(clean)) return null;
  const n = parseDecimal(clean, scale);
  return n !== null && n >= min && n <= max ? n : null;
};
const validDay = (value) => isValidISODate(value) && value <= dayKey();
const hourFormat = new Intl.NumberFormat('fr-BE', { maximumFractionDigits: 2 });
const pauseInput = (minutes) => String(Math.round(minutes * 100) / 100);
const clock = (ms) => timeLabel(ms).slice(0, 5);
const root = (p) => '/chantiers/' + p.id;
const missing = (res, label) => res.status(404).type('text').send(label + ' introuvable.');

function registerWebhook(app) {
  app.post('/api/chantiers/:id/presence',
    express.json({ limit: '2kb' }),
    (req, res) => {
      res.set('Cache-Control', 'no-store');
      const id = numId(req.params.id);
      if (!id) return res.status(401).json({ ok: false, error: 'Clé de pointage invalide.' });
      const bearer = /^Bearer ([a-f0-9]{64})$/.exec(req.get('Authorization') || '');
      const { status, error, day, duplicate } = store().event(id, bearer?.[1], req.body || {});
      return res.status(status).json(error ? { ok: false, error } : { ok: true, day, duplicate });
    },
    (err, req, res, next) => {
      if (!err.status || err.status >= 500) return next(err);
      return res.status(err.status).json({ ok: false, error: 'Corps de la requête invalide.' });
    },
  );
}

function registerChantierPages(app, { render, redirect, invoiceDueDays=()=>15, projectPurchases = () => [], projectProposalCount=()=>0, projectProposalCounts=()=>new Map(), projectProposals=()=>[], projectDuplicates=()=>[], projectInvoiceAlreadyAssigned=()=>false, autoZones=false, syncZones=()=>{} }) {
  app.get('/chantiers', (req, res) => render(req, res, 'chantiers-list', {
    title: req.query.anciens === '1' ? 'Anciens chantiers' : 'Chantiers',
    archived: req.query.anciens === '1', projects: store().list().filter(p => Boolean(p.archived) === (req.query.anciens === '1')),
    fiche: null, proposalCount:req.query.anciens === '1' ? 0 : projectProposalCount(),
    proposalCounts:req.query.anciens === '1' ? new Map() : projectProposalCounts(),
  }));
  app.get('/clients/:id/chantiers', (req, res) => {
    const client = db.getClient(numId(req.params.id));
    if (!client) return missing(res, 'Client');
    return render(req, res, 'chantiers-list', {
      title: 'Chantiers de ' + client.name, projects: store().forClient(client.id), fiche: client, archived:false, proposalCounts:projectProposalCounts(),
    });
  });
  const createForm = (req, res, fields, errors = []) => {
    const clients = db.listClients();
    const quotes = db.listQuotes().filter(q => q.client_id === fields.client);
    return render(req, res.status(errors.length ? 400 : 200), 'chantier-new', {
      title: 'Nouveau chantier', clients, quotes, fields, errors, autoZones,
    });
  };
  app.get('/chantiers/nouveau', (req, res) => {
    const quoteId = numId(req.query.devis);
    const quote = quoteId && db.getQuote(quoteId);
    if (quoteId && !quote) return missing(res, 'Devis');
    const clientId = quote ? quote.client_id : numId(req.query.client);
    const client = clientId && db.getClient(clientId);
    if (quote && !client) {
      return res.status(409).type('text').send('Associe d’abord une fiche client à ce devis.');
    }
    const existing = quote && store().forQuote(quote.id);
    if (existing) return redirect(req, res, root(existing));
    const address = quote?.jobsite_address || defaultSite(client);
    const point = autoZones && clientSitePoint(client, address);
    return createForm(req, res, {
      point: point ? JSON.stringify(point) : '', client: client?.id || 0, quote: quote?.id || null, name: client?.name || '', zone: autoZones ? '' : (client?.name || ''),
      address,
    });
  });
  app.post('/chantiers', (req, res) => {
    if (req.get('sec-fetch-site') === 'cross-site') return res.sendStatus(403);
    const fields = {
      client: numId(req.body.client), quote: numId(req.body.quote) || null,
      name: text(req.body.name), zone: text(req.body.zone), address: text(req.body.address),
      point: parsePoint(req.body.jobsite_point, req.body.address) ? req.body.jobsite_point : '',
    };
    const client = db.getClient(fields.client);
    const quote = fields.quote && db.getQuote(fields.quote);
    const errors = [];
    if (!client) errors.push('Sélectionne d’abord une fiche client.');
    if (fields.quote && (!quote || quote.client_id !== fields.client)) errors.push('Le devis doit appartenir à ce client.');
    if (quote && store().forQuote(quote.id)) errors.push('Ce devis est déjà lié à un chantier.');
    if (!fields.name || fields.name.length > 120) errors.push('Indique un nom de chantier (120 caractères maximum).');
    if (!fields.address || fields.address.length > 500) errors.push('Indique l’adresse du chantier (500 caractères maximum).');
    if ((!fields.zone && !autoZones) || fields.zone.length > 120) errors.push('Indique le nom de la zone Home Assistant (120 caractères maximum).');
    else if (fields.zone && store().hasZone(fields.zone)) errors.push('Cette zone Home Assistant est déjà liée à un chantier.');
    if (errors.length) return createForm(req, res, fields, errors);
    let gpsStatus = '';
    const id = db.withTransaction(() => {
      const zone = fields.zone || (!store().hasZone(fields.name) ? fields.name : 'batibot_manuel_' + randomBytes(8).toString('hex'));
      const id = store().create({ ...fields, zone });
      if (autoZones && !quote) {
        const gps = parsePoint(fields.point, fields.address) || clientSitePoint(client, fields.address);
        if (!gps) gpsStatus = 'adresse';
        else if (hasManagedOverlap(gps, id)) gpsStatus = 'double';
        else store().saveManaged(id, gps);
      }
      return id;
    }, true);
    if (autoZones && !quote && !gpsStatus) void syncZones();
    return redirect(req, res, '/chantiers/' + id + (gpsStatus ? '?gps=' + gpsStatus : ''));
  });

  function hasManagedOverlap(gps, id) {
    return store().managedList().some(z => z.id !== id && !z.closed && z.lat === gps.lat && z.lon === gps.lon);
  }

  function project(req, res, next) {
    req.chantier = store().get(numId(req.params.id));
    if (!req.chantier) return missing(res, 'Chantier');
    return next();
  }
  app.get('/chantiers/:id/synthese', project, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const id = req.chantier.id;
    const expenses=store().expenses(id);
    const values = totals(store().days(id), [...expenses, ...uniqueProjectPurchases(expenses,projectPurchases(id))], req.chantier.rate_cents);
    return res.json({
      hours: hourFormat.format(values.hours) + ' h', labor: formatMoney(values.labor),
      rate: formatMoney(req.chantier.rate_cents) + '/h',
      materials: formatMoney(values.materials), margin: formatMoney(values.margin), billable: formatMoney(values.billable),
    });
  });
  function detail(req, res, rateError = '', rateInput = null, nameError = '', nameInput = null) {
    const p = req.chantier;
    const days = store().days(p.id);
    const expenses = store().expenses(p.id);
    const supplierPurchases = uniqueProjectPurchases(expenses,projectPurchases(p.id));
    return render(req, res, 'chantier-detail', {
      title: p.name, p, days, expenses, supplierPurchases, purchaseProposals:p.archived ? [] : projectProposals(p.id), purchaseStatus:req.query.achat, duplicateAlerts:projectDuplicates(p.id), summary: totals(days, [...expenses,...supplierPurchases], p.rate_cents),
      gpsStatus: req.query.gps, canActivateGps: autoZones && !p.archived && !p.quote_id && !p.managed_state,
      clientGpsPoint: autoZones && !p.archived && !p.quote_id && !p.managed_state
        ? (JSON.stringify(clientSitePoint(db.getClient(p.client_id), p.address)) || '') : '',
      today: dayKey(), token: p.managed_state ? '' : store().token(p.id), purchaseVat, clock, hourFormat,
      crewMessage: req.query.equipe==='defaut' ? 'Effectif par défaut enregistré pour les prochaines journées.'
        : req.query.equipe==='jour' ? 'Effectif de la journée enregistré.'
        : req.query.equipe==='retenter' ? 'L’effectif a changé. Vérifie le nombre affiché et réessaie.' : '',
      nameError, nameInput: nameInput ?? p.name, nameSaved: req.query.nom === 'ok',
      rateError, rateInput: rateInput ?? formatFixed(p.rate_cents, 2), rateSaved: req.query.tarif === 'ok',
      margin: MARGIN, formatQtyInput, saved: req.query.ok === '1',
      billing: db.chantiers().billing.history(p.id), previousBills: db.chantiers().billing.manual(p.id), billingKinds:KINDS,
      quoteBill: p.quote_id ? db.invoiceForQuote(p.quote_id) : null,
    });
  }
  app.get('/chantiers/:id', project, (req, res) => detail(req, res));
  app.post('/chantiers/:id/pointage-gps', project, (req, res) => {
    if (req.get('sec-fetch-site') === 'cross-site') return res.sendStatus(403);
    const p = req.chantier;
    if (!autoZones || p.archived || p.quote_id || p.managed_state) return res.sendStatus(409);
    const address = text(req.body.address);
    const gps = address.length <= 500 && parsePoint(req.body.jobsite_point, address);
    const result = db.withTransaction(() => {
      if (!gps) return 'adresse';
      if (hasManagedOverlap(gps, p.id)) return 'double';
      store().saveManaged(p.id, gps, address);
      return '';
    }, true);
    if (!result) void syncZones();
    return redirect(req, res, root(p) + (result ? '?gps=' + result : '') + '#heures');
  });
  app.post('/chantiers/:id/nom', project, (req, res) => {
    if (req.get('sec-fetch-site') === 'cross-site') return res.sendStatus(403);
    const p = req.chantier, name = text(req.body?.name);
    if (!store().rename(p.id, name)) {
      return detail(req, res.status(400), '', null, 'Indique un nom sur une ligne (120 caractères maximum).', name.slice(0,120));
    }
    return redirect(req, res, root(p) + '?nom=ok#nom-chantier');
  });
  app.post('/chantiers/:id/tarif', project, (req, res) => {
    if (req.get('sec-fetch-site') === 'cross-site') return res.sendStatus(403);
    const p = req.chantier, raw = text(req.body?.rate);
    const cents = /^\d{1,4}(?:[,.]\d{1,2})?$/.test(raw) ? parseDecimal(raw, 2) : null;
    if (cents === null || !store().setLaborRate(p.id, cents)) {
      return detail(req, res.status(400), 'Indique un tarif entre 0 et 9 999,99 € HTVA/h.', raw.slice(0, 7));
    }
    return redirect(req, res, root(p) + '?tarif=ok#titre-synthese');
  });
  function billingForm(req,res,input={},error='') {
    const p=req.chantier, billing=db.chantiers().billing;
    const history=billing.history(p.id), draft=history.find(i=>i.status==='brouillon');
    const previous=billing.manual(p.id);
    const kind=Object.hasOwn(KINDS,input.kind) ? input.kind : 'avancement';
    const lastEnd=history.filter(i=>i.period_to).map(i=>i.period_to).sort().at(-1);
    const costs=uniqueProjectPurchases(store().expenses(p.id),projectPurchases(p.id));
    const dates=[...store().days(p.id).map(d=>d.day),...store().expenses(p.id).map(e=>e.day),...costs.map(e=>e.day)].sort();
    const start=lastEnd ? adjacentDay(lastEnd,1) : dates[0] || dayKey();
    return render(req,res.status(error?400:200),'chantier-billing',{
      title:'Créer une facture',p,kind,kinds:KINDS,draft,previous,
      priorMode:input.priorMode || false, error, today:dayKey(),
      fields:{from:start,to:dayKey(),vat:'',amount:'',ref:'',date:dayKey(),priorKind:'acompte',...input},
    });
  }
  app.get('/chantiers/:id/facturation', project, (req,res)=>{
    const p=req.chantier;
    if (p.archived || (p.quote_id && db.invoiceForQuote(p.quote_id))) return redirect(req,res,root(p));
    return billingForm(req,res,{kind:text(req.query.type),priorMode:req.query.anterieure==='1'});
  });
  const billedAmount = value => /^\d{1,6}(?:[,.]\d{1,2})?$/.test(value) ? parseDecimal(value,2) : null;
  const poste = (description,cents,vat) => ({line_type:'poste',description,unit:'forfait',quantity_milli:1000,unit_price_cents:cents,vat_rate:vat});
  app.post('/chantiers/:id/facturation', project, (req,res)=>{
    if (req.get('sec-fetch-site')==='cross-site') return res.sendStatus(403);
    const p=req.chantier, body=req.body||{};
    const input={kind:text(body.kind),vat:text(body.vat),amount:text(body.amount).slice(0,20),
      from:text(body.from),to:text(body.to)};
    const {kind,from,to}=input, reverse=input.vat==='reverse', vat=reverse?0:Number(input.vat);
    try {
      if (!Object.hasOwn(KINDS,kind)||!['6','21','reverse'].includes(input.vat)) throw new ProjectBillingError('Choisis le type de facture et vérifie le régime de TVA.');
      const amount=billedAmount(input.amount);
      if (kind==='acompte' && !(amount>0)) throw new ProjectBillingError('Indique le montant HTVA de l’acompte.');
      if (kind==='avancement' && (!validDay(from)||!validDay(to)||to<from)) throw new ProjectBillingError('Choisis une période valide, jusqu’à aujourd’hui.');
      const date=dayKey();
      const id=db.chantiers().billing.create(p.id,{kind,vat,reverse,date,due:adjacentDay(date,invoiceDueDays()),from:kind==='avancement'?from:null,to:kind==='avancement'?to:null}, project=>{
        if(kind==='acompte') return [poste('Acompte sur travaux · '+project.name,amount,vat)];
        const inPeriod=x=>kind!=='avancement'||(x.day>=from&&x.day<=to);
        const days=store().days(p.id).filter(inPeriod);
        const local=store().expenses(p.id);
        const remote=uniqueProjectPurchases(local,projectPurchases(p.id));
        const values=totals(days,[...local,...remote].filter(inPeriod),p.rate_cents);
        const result=[];
        if (values.labor) result.push(poste('Main-d’œuvre · '+hourFormat.format(values.hours)+' h × '+formatMoney(p.rate_cents)+'/h',values.labor,vat));
        if (values.materials+values.margin>0) result.push(poste('Matériaux (marge incluse)',values.materials+values.margin,vat));
        return result;
      });
      return redirect(req,res,'/factures/'+id);
    } catch (e) {
      if (!(e instanceof ProjectBillingError)) throw e;
      return billingForm(req,res,input,e.message);
    }
  });
  app.post('/chantiers/:id/facturation/anterieure', project, (req,res)=>{
    if (req.get('sec-fetch-site')==='cross-site') return res.sendStatus(403);
    const p=req.chantier, body=req.body||{};
    const input={priorMode:true,priorKind:text(body.priorKind),ref:text(body.ref).slice(0,121),
      date:text(body.date),amount:text(body.amount).slice(0,20),vat:text(body.vat)};
    const amount=billedAmount(input.amount);
    try {
      if (!['acompte','avancement'].includes(input.priorKind)||!validDay(input.date)||
          !input.ref||input.ref.length>120||!(amount>0)||!['0','6','21','reverse'].includes(input.vat)) {
        throw new ProjectBillingError('Renseigne la référence, la date, le montant HTVA et le taux de la facture déjà émise.');
      }
      db.chantiers().billing.addPrior(p.id,{kind:input.priorKind,ref:input.ref,date:input.date,base:amount,vat:input.vat==='reverse'?0:Number(input.vat),reverse:input.vat==='reverse'});
      return redirect(req,res,root(p)+'#facturation-chantier');
    } catch(e) {
      if (!(e instanceof ProjectBillingError)) throw e;
      return billingForm(req,res,input,e.message);
    }
  });
  app.post('/chantiers/:id/facturation/anterieure/:prior/supprimer', project, (req,res)=>{
    if (req.get('sec-fetch-site')==='cross-site') return res.sendStatus(403);
    try {
      if (!db.chantiers().billing.removePrior(req.chantier.id,numId(req.params.prior))) return missing(res,'Référence');
      return redirect(req,res,root(req.chantier)+'#facturation-chantier');
    } catch(e) {
      if (!(e instanceof ProjectBillingError)) throw e;
      return res.status(409).type('text').send(e.message);
    }
  });
  const formDay = (req, res, key, values, revision, errors = [], status = 400) => render(req, res.status(errors.length ? status : 200), 'chantier-day', {
    title: 'Modifier la journée', p: req.chantier, key, values, revision, errors,
  });
  const dayValues = (d) => ({
    arrival: timeLabel(d.arrival), departure: timeLabel(d.departure), overnight: d.departureDay !== d.day, pause: pauseInput(d.pause),
    people: d.edits.people ?? '', basePeople:d.basePeople, note: d.note,
  });
  app.post('/chantiers/:id/effectif', project, (req,res) => {
    if(req.get('sec-fetch-site')==='cross-site') return res.sendStatus(403);
    const p=req.chantier, raw=text(req.body?.people);
    if(!/^\d{1,2}$/.test(raw)||!store().setDefaultPeople(p.id,Number(raw)))
      return res.status(400).type('text').send('Indique un effectif de 1 à 99 personnes.');
    return redirect(req,res,root(p)+'?equipe=defaut#heures');
  });
  app.post('/chantiers/:id/heures/effectif', project, (req,res) => {
    if(req.get('sec-fetch-site')==='cross-site') return res.sendStatus(403);
    const p=req.chantier, key=text(req.body?.day), delta=text(req.body?.delta), expected=text(req.body?.expected);
    if(!validDay(key)||!['-1','1'].includes(delta)||!/^\d{1,2}$/.test(expected)||Number(expected)<1)
      return res.status(400).type('text').send('Effectif ou date invalide.');
    const outcome=store().adjustDayPeople(p.id,key,Number(delta),Number(expected));
    if(outcome==='missing')return missing(res,'Journée');
    return redirect(req,res,root(p)+'?equipe='+(outcome==='saved'?'jour':'retenter')+'#jour-'+key);
  });
  app.get('/chantiers/:id/heures', project, (req, res) => {
    const key = text(req.query.date) || dayKey();
    if (!validDay(key)) return res.status(400).type('text').send('Date de travail invalide ou future.');
    const d = store().day(req.chantier.id, key);
    return formDay(req, res, key, dayValues(d), d.revision);
  });
  app.post('/chantiers/:id/heures', project, (req, res) => {
    const p = req.chantier;
    const key = text(req.body.day);
    if (!validDay(key)) return res.status(400).type('text').send('Date de travail invalide ou future.');
    const d = store().day(p.id, key);
    if (req.body.revision !== d.revision) {
      return formDay(req, res, key, dayValues(d), d.revision,
        ['La journée a changé depuis son ouverture. Les valeurs à jour sont affichées ; vérifie-les avant de corriger.'], 409);
    }
    const values = Object.fromEntries(['arrival', 'departure', 'pause', 'people', 'note'].map(k => [k, text(req.body[k])]));
    values.basePeople = d.basePeople;
    values.overnight = req.body.overnight === '1';
    const arrival = readLocalTime(key, values.arrival, d.arrival);
    const exitDay = values.overnight ? adjacentDay(key, 1) : key;
    const departure = readLocalTime(exitDay, values.departure, d.departure);
    const pause = values.pause === '' ? 0 : decimal(values.pause, 2, 0, 150000);
    const people = values.people === '' ? null : /^\d{1,2}$/.test(values.people) ? Number(values.people) : 0;
    const errors = [];
    // On a permitted date, manual times are independent of the current time.
    // Automatic presence events still have their own future-event validation.
    if (Number.isNaN(arrival)) errors.push('L’heure d’arrivée n’est pas valide pour cette date.');
    if (values.overnight && (departure == null || arrival == null)) errors.push('Indique les deux heures pour un départ le lendemain.');
    if (departure != null && !validDay(exitDay)) errors.push('La date du départ ne peut pas être future.');
    if (Number.isNaN(departure)) errors.push('L’heure de départ n’est pas valide pour cette date.');
    if (arrival != null && departure != null && departure < arrival) errors.push('Le départ ne peut pas précéder l’arrivée.');
    if (pause === null) errors.push('La pause doit être comprise entre 0 et 1 500 minutes.');
    if (people !== null && (people < 1 || people > 99)) errors.push('Indique 1 à 99 personnes, ou laisse vide pour '+d.basePeople+'.');
    if (values.note.length > 1000) errors.push('La note est limitée à 1 000 caractères.');
    if (errors.length) return formDay(req, res, key, values, d.revision, errors);
    const edits = { ...d.edits };
    if (arrival !== d.arrival) edits.arrival = arrival;
    if (departure !== d.departure) edits.departure = departure;
    if (pause / 100 !== Number(pauseInput(d.pause))) edits.pause = pause / 100;
    if (people !== (d.edits.people ?? null)) edits.people = people;
    if (values.note !== d.note) edits.note = values.note;
    store().saveDay(p.id, key, edits);
    return redirect(req, res, root(p) + '?ok=1#heures');
  });

  function expenseForm(req, res, fields, expense, errors = []) {
    return render(req, res.status(errors.length ? 400 : 200), 'chantier-expense', {
      title: expense ? 'Modifier une dépense' : 'Ajouter une dépense',
      p: req.chantier, fields, expense, errors, today: dayKey(), maxPhotos: MAX_PHOTOS,
      photos: expense ? store().expensePhotos(req.chantier.id, expense.id) : [],
    });
  }
  app.get('/chantiers/:id/depenses/nouvelle', project, (req, res) => expenseForm(req, res, {
    day: dayKey(), quantity: '1', kind: 'facture',
  }, null));
  app.get('/chantiers/:id/depenses/:expense', project, (req, res) => {
    const e = store().expense(req.chantier.id, numId(req.params.expense));
    if (!e) return missing(res, 'Dépense');
    return expenseForm(req, res, {
      ...e, quantity: formatQtyInput(e.quantity_milli), invoice: e.invoice_number, net: formatFixed(e.net_cents, 2),
    }, e);
  });
  app.get('/chantiers/:id/depenses/:expense/photos/:photo', project, (req, res) => {
    const photoId = numId(req.params.photo);
    const photo = store().expensePhoto(req.chantier.id, numId(req.params.expense), photoId);
    if (!photo) return missing(res, 'Photo');
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline; filename="justificatif-' + photoId + '.' + EXTENSIONS[photo.mime] + '"',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.type(photo.mime).send(Buffer.from(photo.data));
  });
  let ocrBusy = false;
  app.post('/chantiers/:id/depenses/lire-facture', project, receiptUpload, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (req.receiptError) return res.status(400).json({ error: req.receiptError });
    const files = req.files || [];
    const storedId = numId(req.body?.photo_id);
    let photo;
    if (storedId && files.length === 0) {
      const row = store().expensePhoto(req.chantier.id, numId(req.body?.expense_id), storedId);
      if (!row) return res.status(404).json({ error: 'Photo introuvable.' });
      photo = { mime: row.mime, buffer: Buffer.from(row.data) };
    } else if (files.length === 1 && !storedId) {
      const buffer = files[0].buffer;
      photo = { mime: photoType(buffer), buffer };
    }
    if (!photo?.mime) return res.status(400).json({ error: 'Sélectionne une photo JPEG, PNG, WebP ou HEIC.' });
    if (ocrBusy) return res.status(429).json({ error: 'Une lecture est déjà en cours. Réessaie dans un instant.' });
    ocrBusy = true;
    try {
      const result = await readReceiptPhoto(photo, db.getSettings().company_name);
      if (result.fields.day && !validDay(result.fields.day)) delete result.fields.day;
      return res.json(result);
    } catch (error) {
      const message = error.code === 'ENOENT'
        ? 'Le lecteur de factures n’est pas installé sur ce serveur.'
        : 'Lecture impossible. Essaie une photo nette, bien éclairée, ou complète les champs à la main.';
      return res.status(error.code === 'ENOENT' ? 503 : 422).json({ error: message });
    } finally {
      ocrBusy = false;
    }
  });
  function saveExpense(req, res) {
    const p = req.chantier;
    const e = req.params.expense ? store().expense(p.id, numId(req.params.expense)) : null;
    if (req.params.expense && !e) return missing(res, 'Dépense');
    const fields = Object.fromEntries(['day', 'description', 'quantity', 'supplier', 'invoice', 'reference', 'net', 'payment', 'kind', 'source']
      .map(k => [k, text(req.body?.[k])]));
    const quantity = decimal(fields.quantity, 3, 1, 1000000000);
    const net = decimal(fields.net, 2, 0, 1000000000);
    const errors = [];
    if (!validDay(fields.day)) errors.push('Indique une date qui n’est pas future.');
    if (!fields.description || fields.description.length > 500) errors.push('Indique une description (500 caractères maximum).');
    if (quantity == null) errors.push('Indique une quantité positive.');
    if (net == null) errors.push('Indique le montant HTVA total de cette ligne.');
    if (!['facture', 'stock'].includes(fields.kind)) errors.push('Sélectionne Facture ou Stock.');
    if (fields.kind === 'facture' && !fields.supplier) errors.push('Indique le fournisseur.');
    for (const [k, label, max] of [
      ['supplier', 'Le fournisseur', 120], ['invoice', 'Le numéro de facture', 120], ['reference', 'La référence', 120],
      ['payment', 'Le paiement', 120], ['source', 'La source', 500],
    ]) if (fields[k].length > max) errors.push(label + ' dépasse ' + max + ' caractères.');
    const remove = new Set([req.body?.remove_photo].flat().map(numId).filter(Boolean));
    const existing = e ? store().expensePhotos(p.id, e.id) : [];
    const photos = (req.files || []).map(({ buffer }) => ({ buffer, mime: photoType(buffer) }));
    if (req.receiptError) errors.push(req.receiptError);
    else if (photos.some(photo => !photo.mime)) errors.push('Choisis des photos JPEG, PNG, WebP ou HEIC.');
    else if (existing.filter(photo => !remove.has(photo.id)).length + photos.length > MAX_PHOTOS) {
      errors.push('Garde 5 photos maximum par dépense, en comptant les photos déjà enregistrées.');
    }
    if (errors.length) {
      if (photos.length && !req.receiptError) errors.push('Après correction, sélectionne à nouveau les photos à joindre.');
      return expenseForm(req, res, fields, e, errors);
    }
    const stock = fields.kind === 'stock';
    const key=stock?'':projectInvoiceKey(fields.supplier,fields.invoice);
    const previous=e?.kind==='facture'?projectInvoiceKey(e.supplier,e.invoice_number):'';
    const inserted=db.withTransaction(() => {
      if(key && key!==previous && projectInvoiceAlreadyAssigned(key)) return false;
      const saved = store().saveExpense(p.id, e?.id, {
        ...fields, quantity, net, supplier: stock ? STOCK : fields.supplier, invoice: stock ? '' : fields.invoice,
      });
      if (remove.size || photos.length) store().updateExpensePhotos(p.id, e?.id || saved, remove, photos);
      return true;
    }, true);
    if(!inserted) return expenseForm(req,res,fields,e,['Cette facture est déjà enregistrée dans les dépenses d’un chantier. Aucun doublon ajouté.']);
    return redirect(req, res, root(p) + '?ok=1#depenses');
  }
  app.post('/chantiers/:id/depenses', project, receiptUpload, saveExpense);
  app.post('/chantiers/:id/depenses/:expense', project, receiptUpload, saveExpense);
  app.post('/chantiers/:id/depenses/:expense/supprimer', project, (req, res) => {
    if (!store().deleteExpense(req.chantier.id, numId(req.params.expense))) return missing(res, 'Dépense');
    return redirect(req, res, root(req.chantier) + '?ok=1#depenses');
  });
}

module.exports = { registerWebhook, registerChantierPages };
