'use strict';

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const express = require('express');
const { configuration: octopusConfiguration, registerOctopus } = require('./octopus');
const {installDriveImportFolder} = require('./drive-import-folder');
const {installOctopusDeposit} = require('./octopus-deposit');
const { installPurchaseFiles, fileLabel } = require('./octopus-purchase-files');
const {installOctopusDocuments}=require('./octopus-documents');
const { createFixedPeppolReview } = require('./fixed-cost-peppol');
const { mailbox, createPeppolMail } = require('./ha-peppol-mail');
const { purchaseStore, purchaseConfig, createPurchaseSync, installPurchasePages } = require('./octopus-purchases');
const multer = require('multer');
const db = require('./db');
const { registerWebhook, registerChantierPages } = require('./chantier-routes');
const { installAgenda } = require('./agenda');
const { createAgendaShare } = require('./agenda-share');
const { configuration: calendarConfiguration } = require('./google-agenda');
const { registerPublicSignatureDemo, registerSignatureDemo } = require('./signature-demo-routes');
const { estimate, parseDays } = require('./planning-estimate');
const { installQuoteTerms } = require('./quote-terms');
const { REVERSE_VAT_NOTICE } = require('./reverse-vat');
const { ProjectBillingError, KINDS: projectBillKinds } = require('./project-billing');
const { parsePoint, addressKey, trackedEntity, defaultSite, clientSitePoint } = require('./chantier-gps');
const { createZoneSync, connectSupervisor } = require('./ha-zones');
const {installBankOctopus} = require('./bank-octopus');
const { installBankReceiptRoutes } = require('./bank-receipts');
const { installAccountingCheck } = require('./accounting-check');
const { creditStore } = require('./credit-notes');
const { renderPdf } = require('./pdf');
const { monthlyReceipts, vatQuarter } = require('./dashboard');
const { installVatRoutes } = require('./vat-routes');
const { installCashflowRoutes } = require('./cashflow');
const { monthlyCost, readFixedCost, suggestions, vatBases, fixedCostVatCents } = require('./fixed-costs');
const { fixedCostVatStoreForFile } = require('./fixed-cost-vat-store');
const { suggestFixedCosts, suggestFromTransactions, fixedCostImportKey } = require('./fixed-cost-import');
const { nextBankDate, sealUpdate, openUpdate, updatesFromSelection, pendingFixedReview, ignoreKey, sealCandidate, sealRestore, openCandidate } = require('./fixed-cost-review');
const { REDUCED_VAT_NOTICE, companyForInvoice, invoiceStatusLabel, paymentReference } = require('./invoice');
const { describeMailError, quoteBcc, sendMessage } = require('./mail');
const {
  DEFAULT_PAYMENT,
  DEFAULT_RESPONSABLE,
  STATUSES,
  addDays,
  cleanText,
  formatBrusselsDate,
  formatDate,
  formatFixed,
  formatMargin,
  formatMoney,
  formatSignedMoney,
  formatQtyInput,
  formatTodayLabel,
  homeSummary,
  ingressBase,
  isEmail,
  isValidISODate,
  lineTotalCents,
  marginFromSale,
  parseDecimal,
  saleFromMargin,
  statusLabel,
  summarize,
  summarizeOptions,
  todayISO,
} = require('./format');

const rootDir = path.join(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const leafletDir = path.dirname(require.resolve('leaflet'));
const pdfJsPackage = require('pdfjs-dist/package.json');
const pdfJsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
const pdfJsPath = '/apercu-pdf/' + pdfJsPackage.version;
const defaultLogoPath = path.join(publicDir, 'logo-alex-finitions.jpg');
const ingressMode = process.env.INGRESS_MODE === '1';
// Réactivation uniquement après validation du circuit Peppol. Aucun changement de données.
const vatEstimateEnabled = process.env.BATIBOT_VAT_ESTIMATE_ENABLED === '1';
const dataDir = path.resolve(process.env.DATA_DIR || path.join(rootDir, 'data'));
const profilePhotoPath = path.join(dataDir, 'uploads', 'profile-photo');
const port = Number(process.env.PORT || 4789);
const host = process.env.HOST || '0.0.0.0';

if (!ingressMode && !process.env.APP_PASSWORD) {
  console.error('APP_PASSWORD manquant. Définissez-le, ou INGRESS_MODE=1 pour l’add-on Home Assistant.');
  process.exit(1);
}

db.openDatabase(dataDir);
const invoiceSettings = () => db.chantiers().invoiceSettings;
const credits = creditStore(path.join(dataDir, 'app.db'));
const fixedCostStore = fixedCostVatStoreForFile(path.join(dataDir, 'app.db'));
let addonOptions = {};
try {
  addonOptions = JSON.parse(fs.readFileSync(path.join(dataDir, 'options.json'), 'utf8')) || {};
} catch { /* No add-on options outside Home Assistant. */ }
const haEntity = trackedEntity(addonOptions.pointage_entite);
const autoZones = Boolean(process.env.SUPERVISOR_TOKEN && haEntity);
const zoneSync = autoZones && require.main === module ? createZoneSync({
  store: db.chantiers, entity: haEntity, connect: () => connectSupervisor(process.env.SUPERVISOR_TOKEN),
}) : null;

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(rootDir, 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.locals.formatMoney = formatMoney;
app.locals.formatSignedMoney = formatSignedMoney;
app.locals.fixedCostVatBases = vatBases;
app.locals.formatDate = formatDate;
app.locals.formatBrusselsDate = formatBrusselsDate;
app.locals.formatMargin = formatMargin;
app.locals.statusLabel = statusLabel;
app.locals.invoiceStatusLabel = invoiceStatusLabel;
app.locals.STATUSES = STATUSES;

app.use((req, res, next) => {
  const base = ingressBase(req.get('x-ingress-path'), ingressMode);
  req.basePath = base;
  res.locals.base = base;
  if (base && req.url.startsWith(base)) {
    req.url = req.url.slice(base.length) || '/';
    req.originalUrl = req.url;
  }
  next();
});
registerWebhook(app);
app.use(express.static(publicDir, { index: false }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, path.join(dataDir, 'uploads')),
    filename: (req, file, cb) => {
      const ext = file.mimetype === 'image/png' ? '.png' : '.jpg';
      cb(null, `logo${ext}`);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'image/png' || file.mimetype === 'image/jpeg') cb(null, true);
    else cb(new Error('Le logo doit être un PNG ou un JPEG.'));
  },
});

function uploadLogo(req, res, next) {
  upload.single('logo')(req, res, (error) => {
    if (error) {
      req.uploadError = error.code === 'LIMIT_FILE_SIZE'
        ? 'Le logo dépasse 2 Mo.'
        : (error.message || 'Fichier refusé.');
    }
    next();
  });
}

const DIRECT_COOKIE = 'batibot';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const loginFailures = new Map();
let sessionSecretCache = null;

function sameSecret(input, expected) {
  const actual = crypto.createHash('sha256').update(String(input), 'utf8').digest();
  const want = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(actual, want);
}

function sessionToken() {
  return crypto.createHmac('sha256', process.env.APP_PASSWORD).update('session-v1').digest('hex');
}

function passwordOk(input) {
  return sameSecret(input, process.env.APP_PASSWORD);
}

function readDirectPassword() {
  try {
    const options = JSON.parse(fs.readFileSync(path.join(dataDir, 'options.json'), 'utf8'));
    return String(options.password || '');
  } catch {
    return '';
  }
}

function sessionSecret() {
  if (sessionSecretCache) return sessionSecretCache;
  const file = path.join(dataDir, 'session-secret');
  try {
    const existing = fs.readFileSync(file);
    if (existing.length >= 32) {
      sessionSecretCache = existing;
      return sessionSecretCache;
    }
  } catch {
    /* nouveau secret */
  }
  sessionSecretCache = crypto.randomBytes(32);
  fs.writeFileSync(file, sessionSecretCache, { mode: 0o600 });
  return sessionSecretCache;
}

function signDirectSession() {
  const body = Buffer.from(JSON.stringify({
    v: 1,
    exp: Date.now() + SESSION_MS,
  })).toString('base64url');
  const mac = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function directAuthed(req) {
  const token = readCookies(req)[DIRECT_COOKIE] || '';
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return false;
  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  const actual = Buffer.from(mac);
  const want = Buffer.from(expected);
  if (actual.length !== want.length || !crypto.timingSafeEqual(actual, want)) return false;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return Boolean(data && data.v === 1 && Number(data.exp) > Date.now());
  } catch {
    return false;
  }
}

function clientIp(req) {
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function recentFailures(ip) {
  const now = Date.now();
  const kept = (loginFailures.get(ip) || []).filter((at) => now - at < 60_000);
  loginFailures.set(ip, kept);
  return kept;
}

function tooManyFailures(ip) {
  return recentFailures(ip).length >= 5;
}

function noteFailure(ip) {
  const kept = recentFailures(ip);
  kept.push(Date.now());
  loginFailures.set(ip, kept);
}

function setDirectCookie(res, token) {
  res.cookie(DIRECT_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MS,
  });
}

function clearDirectCookie(res) {
  res.clearCookie(DIRECT_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
  });
}

function readCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function isAuthed(req) {
  if (req.direct) return directAuthed(req);
  if (ingressMode) return true;
  const given = readCookies(req).session || '';
  const expected = sessionToken();
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function redirect(req, res, target) {
  res.redirect((req.basePath || '') + target);
}

function logoStamp() {
  try {
    return Math.floor(fs.statSync(currentLogoPath()).mtimeMs);
  } catch {
    return 0;
  }
}

function currentLogoPath() {
  const settings = db.getSettings();
  if (settings && settings.logo_path) {
    const full = path.resolve(dataDir, settings.logo_path);
    const root = path.resolve(dataDir) + path.sep;
    if (full.startsWith(root) && fs.existsSync(full)) return full;
  }
  return defaultLogoPath;
}

function navFor(req) {
  if (req.path === '/devis/nouveau') return 'nouveau';
  if (req.path === '/') return 'accueil';
  if (req.path.startsWith('/chantiers') || /^\/clients\/\d+\/chantiers$/.test(req.path)) return 'chantiers';
  if (req.path === '/agenda' || req.path.startsWith('/agenda/')) return 'agenda';
  if (req.path.startsWith('/devis')) return 'devis';
  if (req.path.startsWith('/factures')) return 'factures';
  if (req.path.startsWith('/clients')) return 'clients';
  if (req.path.startsWith('/articles')) return 'articles';
  if (req.path.startsWith('/reglages') || req.path.startsWith('/connexion-octopus')) return 'reglages';
  if (req.path.startsWith('/banque')) return 'banque';
  if (req.path === '/menu') return 'menu';
  return '';
}

const {listReturn,safeSaveReturn}=require('./save-return');

function mobileBack(view, data) {
  switch (view) {
    case 'quotes-list':
    case 'not-found':
    case 'fixed-costs-list': return '/';
    case 'fixed-cost-form':
    case 'fixed-cost-import': return '/frais-fixes';
    case 'client-form': return data.saveBack || safeLocalPath(data.retour) || '/clients';
    case 'article-form': return data.saveBack || '/articles';
    case 'settings-hub':
    case 'clients-list':
    case 'articles-list':
    case 'invoices-list': return '/menu';
    case 'quote-form': return (data.invoice&&data.chantierRetour?'/chantiers/'+data.chantierRetour+'#facturation-chantier':'') || data.saveBack || (data.invoice ? (data.projectBill ? '/chantiers/' + data.projectBill.chantier_id + '#facturation-chantier' : '/factures') : data.chantierRetour ? '/chantiers/'+data.chantierRetour : '/devis');
    case 'settings': return '/reglages';
    case 'settings-invoices': return data.backUrl || '/reglages';
    case 'quote-settings': return data.backUrl || '/devis';
    case 'signature-demo-owner': return '/devis/reglages';
    case 'signature-demo-deposit': return '/a-faire';
    case 'todo': return '/';
    case 'quote-planning': return '/devis/' + data.quote.id;
    case 'quote-preview':
    case 'quote-send': return '/devis/' + data.quote.id;
    case 'invoice-details': return data.saveBack || (data.projectBill ? '/chantiers/' + data.projectBill.chantier_id + '#facturation-chantier' : '/factures');
    case 'invoice-reminder':
    case 'credit-note-form':
    case 'accounting-check':
    case 'bank-receipts':
    case 'bank-sales-bulk':
    case 'bank-sale-picker':
    case 'bank-receipt': return data.backUrl;
    case 'agenda': return '/menu';
    case 'agenda-form': return data.backUrl;
    case 'agenda-share-owner':
    case 'agenda-booking-owner': return '/agenda';
    case 'agenda-calendar-chooser':
    case 'agenda-diagnostic': return '/agenda/partage';
    case 'chantiers-list': return data.archived ? '/chantiers' : data.fiche ? '/clients/' + data.fiche.id : '/menu';
    case 'chantier-new': return data.fields.quote ? '/devis/' + data.fields.quote : '/chantiers';
    case 'chantier-detail': return data.p.archived ? '/chantiers?anciens=1' : '/chantiers';
    case 'chantier-billing': return '/chantiers/' + data.p.id + '#facturation-chantier';
    case 'chantier-day': return '/chantiers/' + data.p.id + '#heures';
    case 'vat-demo': return '/tva-estimee?periode=' + data.period.from;
    case 'octopus-purchases':
    case 'vat-estimate':
    case 'vat-paused':
    case 'cashflow': return '/';
    case 'bank-import':
    case 'octopus-documents': return '/menu';
    case 'vat-inbox': return '/';
    case 'octopus': return '/reglages';
    case 'octopus-deposit': return '/achats-peppol';
    case 'octopus-purchase-file': return data.proposalProject ? '/chantiers/'+data.proposalProject.id+'#achats-proposes' : '/achats-peppol?trimestre='+data.back+'&type='+data.category;
    case 'vat-purchase': return '/tva-estimee?periode=' + data.period.from;
    case 'chantier-expense': return '/chantiers/' + data.p.id + '#depenses';
    default: return '';
  }
}

// Opt-in only: editor, payment and upload views must never reload on a swipe.
const mobileRefreshViews = new Set([
  'home', 'menu', 'quotes-list', 'invoices-list', 'clients-list',
  'chantiers-list', 'chantier-detail', 'articles-list', 'fixed-costs-list', 'octopus-purchases',
]);

function drivePickerOptions(options) {
  const client=options.drive_picker_client, key=options.drive_picker_public_key, app=options.drive_picker_project;
  return typeof client==='string' && /^[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(client)
    && typeof key==='string' && /^[a-z0-9_-]{20,100}$/i.test(key)
    && typeof app==='string' && /^\d{5,24}$/.test(app) ? {client,key,app} : null;
}

const driveViews={'bank-import':'csv','bank-receipt':'receipt','octopus-deposit':'deposit'};
function render(req, res, view, data = {}) {
  res.set('Cache-Control', 'no-store');
  res.render(view, {
    title: 'Batibot',
    authed: isAuthed(req),
    ingress: ingressMode,
    direct: Boolean(req.direct),
    nav: navFor(req),
    showNav: isAuthed(req),
    mobileRefresh: req.method === 'GET' && mobileRefreshViews.has(view),
    mobileBackHref: mobileBack(view, data),
    base: req.basePath || '',
    logoVersion: logoStamp(),
    vatEstimateEnabled,
    drivePicker: Object.hasOwn(driveViews,view) ? drivePickerOptions(addonOptions) : null,
    driveFolder: driveFolderEnabled && Object.hasOwn(driveViews,view) ? driveViews[view] : null,
    hasProfilePhoto: ['home', 'menu', 'settings'].includes(view) && fs.existsSync(profilePhotoPath),
    bodyClass: '',
    profileMessage: '',
    saved: false,
    errors: [],
    notice: '',
    mailError: '',
    sentNotice: '',
    retour: '',
    saveBack: '',
    ...data,
  });
}

const signatureDemo = () => db.chantiers().signatureDemo;
registerPublicSignatureDemo(app,{store:signatureDemo});
const agendaShare=createAgendaShare({config:calendarConfiguration(process.env,addonOptions),
  store:()=>db.chantiers().agendaShare,agenda:()=>db.chantiers().agenda,secret:sessionSecret,render,redirect,readCookies,
  saveBookingContact:(add,fields,link)=>db.withTransaction(()=>{
    const row=add();
    if(!row.changes)return;
    const ids=db.chantiers().agendaShare.clientIdsByEmail(fields.email);
    if(ids.length>1)return; // Existing duplicate: never attach the request to an arbitrary fiche.
    const clientId=ids[0]??db.createClient({name:fields.name,email:fields.email,phone:fields.phone,jobsite_address:fields.address});
    link(Number(row.lastInsertRowid),clientId);
  },true),
  cancelBookingMail:message=>sendMessage(db.getSettings(),message),
  bookingSender:()=>db.getSettings().smtp_from_name||'Alex Finitions',
});
agendaShare.openPublic(app);

app.use((req, res, next) => {
  if (req.direct) {
    if (req.path === '/login' || req.path === '/logo' || isAuthed(req)) return next();
    if (req.method === 'GET') return redirect(req, res, '/login');
    return res.status(401).type('text/plain').send('Connexion requise.');
  }
  if (ingressMode || req.path === '/login' || req.path === '/logo') return next();
  if (isAuthed(req)) return next();
  if (req.method === 'GET') return redirect(req, res, '/login');
  return res.status(401).type('text/plain').send('Connexion requise.');
});

registerSignatureDemo(app,{
  store:signatureDemo,render,redirect,origin:()=>process.env.BATIBOT_SIGNATURE_DEMO_ORIGIN || addonOptions.signature_demo_url,
});

const driveFolderEnabled = installDriveImportFolder(app, {options:addonOptions,authorized:isAuthed});

const octopusConfig = octopusConfiguration(process.env, addonOptions);
const peppolPurchases = purchaseStore(path.join(dataDir,'app.db'));
const peppolConfig = () => purchaseConfig(addonOptions,db.getSettings().vat_number,octopusConfig?.clientId);
const salesConfig=()=>{
  const {company,credentials}=peppolConfig();
  const dossier=company&&peppolPurchases.sync(company)?.dossier;
  return dossier&&credentials?{...credentials,expectedDossier:dossier}:null;
};
registerOctopus(app,{config:octopusConfig,requireDirect:ingressMode,render,salesConfig,bankRows:(from,to)=>cashflow.bankRows(from,to)});
const fixedPeppol = createFixedPeppolReview({costs:fixedCostStore,purchases:peppolPurchases,config:peppolConfig});
const octopusMailbox = mailbox(addonOptions,process.env.SUPERVISOR_TOKEN);
const peppolSync = createPurchaseSync({store:peppolPurchases,config:peppolConfig,mailEnabled:Boolean(octopusMailbox)});
const peppolMail = createPeppolMail({username:octopusMailbox,connect:()=>connectSupervisor(process.env.SUPERVISOR_TOKEN),
  onSignal:peppolSync.signal});
installPurchasePages(app,{render,store:peppolPurchases,config:peppolConfig,sync:peppolSync,mailListening:peppolMail.listening,fileLabel,projects:()=>db.chantiers().list()});
installOctopusDocuments(app,{salesConfig,render,readPeppol:(from,to,dossier)=>{
  const {company}=peppolConfig();
  const saved=company&&peppolPurchases.sync(company);
  return saved&&(!dossier||saved.dossier===dossier) ? peppolPurchases.inventory(company,from,to) : null;
},fileLabel});
installPurchaseFiles(app,{store:peppolPurchases,config:peppolConfig,render,redirect,pdfJsPath,projects:()=>db.chantiers().list()});
const octopusDeposit=installOctopusDeposit(app,{dbPath:path.join(dataDir,'app.db'),config:peppolConfig,purchaseStore:peppolPurchases,
  enabled:()=>addonOptions.octopus_deposit===true,render,redirect});

agendaShare.openOwner(app);
installAgenda(app, { projects:db.chantiers, render, redirect, planningFor:quotePlanningEstimate,googleEvents:agendaShare.ownerEvents,bookingSlots:agendaShare.bookingSlots });
const activePurchaseProjects=()=>db.chantiers().list().filter(p=>!p.archived);
registerChantierPages(app, { render, redirect, autoZones, syncZones:()=>zoneSync?.kick(), invoiceDueDays:()=>invoiceSettings().getDueDays(), projectPurchases: (id) => [...vatRegister.projectPurchases(id),...peppolPurchases.projectPurchases(peppolConfig().company,id)], projectProposalCount:()=>peppolProjectCount(todayISO()), projectProposalCounts:()=>peppolPurchases.projectProposalCounts(peppolConfig().company,todayISO(),activePurchaseProjects()), projectProposals:id=>peppolPurchases.projectProposalDetails(peppolConfig().company,todayISO(),activePurchaseProjects(),id), projectDuplicates:id=>peppolPurchases.projectDuplicates(peppolConfig().company,id), projectInvoiceAlreadyAssigned:key=>peppolPurchases.projectInvoiceAlreadyAssigned(peppolConfig().company,key) });

for (const extension of ['js', 'css']) {
  app.get('/cartes/leaflet-1.9.4.' + extension, (req, res) => {
    res.sendFile(path.join(leafletDir, 'leaflet.' + extension), { maxAge: '1d', immutable: true });
  });
}

for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  app.get(pdfJsPath + '/' + name, (req, res) => {
    res.sendFile(path.join(pdfJsDir, 'legacy', 'build', name), { maxAge: '1d', immutable: true });
  });
}
app.use(pdfJsPath + '/fonts', express.static(path.join(pdfJsDir, 'standard_fonts'), {
  index: false, redirect: false, maxAge: '1d', immutable: true,
}));

app.get('/logo', (req, res) => {
  const file = currentLogoPath();
  if (!fs.existsSync(file)) return res.status(404).end();
  res.set('Cache-Control', 'no-cache');
  res.sendFile(file);
});

async function directLogin(req, res) {
  const ip = clientIp(req);
  if (tooManyFailures(ip)) {
    return render(req, res.status(429), 'login', {
      title: 'Connexion',
      error: 'Trop de tentatives. Réessayez dans une minute.',
    });
  }
  const expected = readDirectPassword();
  if (!expected || !sameSecret(req.body.password || '', expected)) {
    noteFailure(ip);
    await new Promise((resolve) => setTimeout(resolve, 400));
    return render(req, res.status(401), 'login', {
      title: 'Connexion',
      error: 'Mot de passe incorrect.',
    });
  }
  setDirectCookie(res, signDirectSession());
  return redirect(req, res, '/');
}

app.get('/login', (req, res) => {
  if (req.direct) {
    if (directAuthed(req)) return redirect(req, res, '/');
    return render(req, res, 'login', { title: 'Connexion', error: '' });
  }
  if (ingressMode || isAuthed(req)) return redirect(req, res, '/');
  render(req, res, 'login', { title: 'Connexion', error: '' });
});

app.post('/login', async (req, res) => {
  if (req.direct) return directLogin(req, res);
  if (ingressMode) return redirect(req, res, '/');
  if (passwordOk(req.body.password || '')) {
    res.cookie('session', sessionToken(), {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      path: '/',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    return redirect(req, res, '/');
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
  return render(req, res, 'login', { title: 'Connexion', error: 'Mot de passe incorrect.' });
});

app.post('/logout', (req, res) => {
  res.clearCookie('session', { path: '/' });
  if (req.direct) clearDirectCookie(res);
  redirect(req, res, '/login');
});

function directHandler(req, res, next) {
  req.direct = true;
  return app(req, res, next);
}

function startDirectAccess() {
  const password = readDirectPassword();
  const certPath = '/ssl/fullchain.pem';
  const keyPath = '/ssl/privkey.pem';
  const missing = [];
  if (!password) missing.push('mot de passe absent dans /data/options.json');
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    missing.push('certificat absent (/ssl/fullchain.pem ou /ssl/privkey.pem)');
  }
  if (missing.length) {
    console.log(`Accès direct 8443 non démarré : ${missing.join(' ; ')}.`);
    return null;
  }
  let cert;
  let key;
  try {
    cert = fs.readFileSync(certPath);
    key = fs.readFileSync(keyPath);
  } catch (error) {
    console.log(`Accès direct 8443 non démarré : lecture du certificat impossible (${error.message}).`);
    return null;
  }
  const server = https.createServer({ cert, key }, directHandler);
  server.on('error', (error) => {
    console.error(`Accès direct 8443 : ${error.message}`);
  });
  server.listen(8443, host, () => {
    console.log(`Batibot accès direct — https://${host}:8443`);
  });
  return server;
}

function searchText(value) {
  return String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function listSearch(req) {
  const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const terms = searchText(query).split(/\s+/).filter(Boolean);
  return { query, matches: (...values) => terms.every((term) => searchText(values.join(' ')).includes(term)) };
}

function invoiceIsLate(invoice, today) {
  return invoice.status === 'validee' && Boolean(invoice.due_date) && invoice.due_date < today;
}

function monthlyCoverage(today, income, costs, fixed = monthlyCost(costs)) {
  const from = today.slice(0,7) + '-01';
  const purchases = db.chantiers().bookedPurchaseTotal(from,today);
  const addedPurchases = vatRegister.projectBookedTotal(from,today);
  return {cents:income-purchases.cents-addedPurchases.cents-fixed,income,
    purchases:purchases.cents+addedPurchases.cents,fixed,hasFixed:costs.length>0};
}

function peppolProjectCount(today) {
  return peppolPurchases.projectProposals(peppolConfig().company,vatQuarter(today),db.chantiers().list()).length;
}
function fixedProposalCounts(costs,today,bank=bankFixedReview(today)) {
  const octopus=fixedPeppol.data(costs).proposals;
  const bankUpdates=bank.result?.updates.filter(p=>p.schedule||p.frequency||p.amount!==null)||[];
  const newBank=bank.count-bankUpdates.length;
  const costIds=new Set([...octopus,...bankUpdates].map(p=>p.cost.id));
  return {unique:costIds.size+newBank,bank:bank.count,octopus:octopus.length};
}
function toDoItems(today,counts={}) {
  const demo=signatureDemo();
  demo.tick();
  const bank=counts.bank??credits.bankCount();
  const purchases=counts.purchases??peppolProjectCount(today);
  const reservations=agendaShare.pendingBookings();
  return [
    ...(reservations?[{label:'Demandes de réservation',hint:'Journées à examiner et à confirmer',href:'/agenda/demandes',count:reservations,icon:'agenda'}]:[]),
    ...demo.reminders().map(d=>({label:'Acompte à envoyer · Essai',hint:formatMoney(d.amount_cents)+' à vérifier',href:'/a-faire/acompte-essai/'+d.offer_id,count:1,icon:'devis'})),
    ...(purchases?[{label:'Achats à rattacher',hint:'Factures fournisseurs à relier à un chantier',href:'/achats-peppol?chantiers=1',count:purchases,icon:'chantiers'}]:[]),
    ...(bank?[{label:'Paiements à rapprocher',hint:'Mouvements bancaires à relier aux factures',href:'/banque/encaissements',count:bank,icon:'argent'}]:[]),
  ];
}
app.get('/a-faire',(req,res)=>render(req,res,'todo',{title:'À faire',items:toDoItems(todayISO())}));
app.get('/', (req, res) => {
  const today = todayISO();
  const quotes = db.listQuotes(null).map((quote) => ({
    status: quote.status,
    date: quote.date,
    totals: summarize(db.getLines(quote.id)),
  }));
  const invoices = db.listInvoices();
  const fixedCosts = fixedCostStore.listFixedCosts();
  const fixedMonthly = monthlyCost(fixedCosts);
  const fixedProposals=fixedProposalCounts(fixedCosts,today);
  const totalCache = new Map();
  const invoiceTotal = (id) => {
    if (!totalCache.has(id)) totalCache.set(id, summarize(db.getInvoiceLines(id)));
    return totalCache.get(id);
  };
  const period = vatQuarter(today);
  const vat = vatEstimateEnabled ? vatRegister.overview(period, invoices, invoiceTotal, fixedCosts) : null;
  const paidAmounts = credits.settlements();
  const receipts = monthlyReceipts(invoices, today, id => {
    const actual = paidAmounts.get(id);
    return actual ? {tvac:actual.cents, htva:actual.htva} : invoiceTotal(id);
  },credits.receiptEvents());
  const coverage = monthlyCoverage(today,receipts.at(-1).htva,fixedCosts,fixedMonthly);
  const unpaid = invoices.filter(invoice => invoice.status === 'validee')
    .map(invoice => ({...invoice, due: credits.snapshot(invoice,invoiceTotal(invoice.id)).due}))
    .filter(invoice => invoice.due > 0);
  const late = unpaid.filter((invoice) => invoiceIsLate(invoice, today));
  const company = db.getSettings().company_name || 'Batibot';
  const receiptsPending=credits.bankCount(), projectProposals=peppolProjectCount(today);
  const items=toDoItems(today,{bank:receiptsPending,purchases:projectProposals});
  render(req, res, 'home', {
    title: 'Accueil',
    bodyClass: 'batibot-home',
    company,
    profileInitials: nameInitials(company),
    todayLabel: formatTodayLabel(),
    home: homeSummary(quotes, today),todoCount:items.reduce((sum,item)=>sum+item.count,0),
    finance: {
      unpaid: unpaid.length,
      late: late.length,
      fixedMonthly,
      fixedCount: fixedCosts.length,
      fixedProposals, projectProposals,
      vat,
      peppol: peppolConfig().requested || peppolPurchases.sync(peppolConfig().company) ?
        peppolPurchases.overview(peppolConfig().company,period) : null,
      cashflow: cashflow.home(req,today),
      bankThrough: cashflow.bankOverview().last,
      cashflowHistory: cashflow.history(today),
      vatReminder: vatEstimateEnabled ? vatRegister.reminder(today) : null,
      pendingPurchases: vatEstimateEnabled ? vatRegister.pendingCount() : 0,
      coverage,
      unpaidTotal: unpaid.reduce((sum, invoice) => sum + invoice.due, 0),
    },
  });
});

app.use('/tva-estimee', (req,res,next)=>{
  if(vatEstimateEnabled) return next();
  if(req.method!=='GET'&&req.method!=='HEAD') {
    return res.status(409).type('text/plain').send('TVA estimée en pause : en attente de la connexion Peppol.');
  }
  // Les justificatifs déjà enregistrés restent téléchargeables depuis leur chantier.
  if(/^\/achats\/[1-9]\d{0,14}\/document\/?$/i.test(req.path)) return next();
  return render(req,res,'vat-paused',{title:'Connexion Peppol'});
});

const vatRegister = installVatRoutes(app,{
  file: path.join(dataDir, 'app.db'), db, fixedCostStore, render, redirect,
  invoiceTotal: (id) => summarize(db.getInvoiceLines(id)),
  bankRows: (from,to)=>cashflow.bankRows(from,to), creditVatCount:credits.creditVatCount,
});

const cashflow = installCashflowRoutes(app,{
  file:path.join(dataDir,'app.db'),render,redirect,receiptCount:credits.bankCount,bankReviewSummary(today) {
    if(!vatEstimateEnabled) return {fixed:bankFixedReview(today).count,vat:0,vatItems:[]};
    const current=vatQuarter(today), lastDay=addDays(current.from,-1);
    const previous={...vatQuarter(lastDay),today:lastDay};
    const vatItems=[previous,current].map(p=>({from:p.from,label:p.label,count:vatRegister.bankPending(p)})).filter(p=>p.count);
    return {fixed:bankFixedReview(today).count,vat:vatItems.reduce((sum,p)=>sum+p.count,0),vatItems};
  },monthlyEstimate(today) {
    const paidAmounts = credits.settlements();
    const receipts=monthlyReceipts(db.listInvoices(),today,id=>{
      const actual=paidAmounts.get(id);
      return actual ? {tvac:actual.cents, htva:actual.htva} : summarize(db.getInvoiceLines(id));
    },credits.receiptEvents());
    return monthlyCoverage(today,receipts.at(-1).htva,fixedCostStore.listFixedCosts());
  },
});

const bankOctopus=installBankOctopus(app,{file:path.join(dataDir,'app.db'),credits,store:peppolPurchases,config:peppolConfig,salesConfig,render,redirect});
installBankReceiptRoutes(app,{credits,db,render,redirect,octopusDeposit,bankOctopus,salesConfig});
installAccountingCheck(app,{file:path.join(dataDir,'app.db'),render,salesConfig,credits});

app.get('/frais-fixes', (req, res) => {
  const costs = fixedCostStore.listFixedCosts();
  const added = new Set(costs.map(({ title }) => searchText(title)));
  render(req, res, 'fixed-costs-list', {
    title: 'Frais fixes', costs: costs.map((cost) => ({ ...cost, monthly: monthlyCost([cost]), vatCents: fixedCostVatCents(cost),
      bankNext: nextBankDate(cost,todayISO()),
      vatRate: cost.vat_rate_bps > 0 ? formatFixed(cost.vat_rate_bps, 2, { trim: true }) : '' })),
    peppolReview: fixedPeppol.data(costs), bankCount:bankFixedReview().count,
    total: monthlyCost(costs), suggestions: suggestions.filter(([, label]) => !added.has(searchText(label))),
  });
});

app.post('/frais-fixes/peppol', (req,res)=>{
  const origin=req.get('origin'), site=req.get('sec-fetch-site');
  if (site==='cross-site') return res.sendStatus(403);
  if (!origin || origin==='null') {
    if(site!=='same-origin') return res.sendStatus(403);
  } else {
    try { if(new URL(origin).host!==req.get('host')) return res.sendStatus(403); }
    catch { return res.sendStatus(403); }
  }
  const action=req.body?.action;
  const ok=action==='bilan' ? fixedPeppol.closeMonth(req.body?.month) : fixedPeppol.apply(req.body?.proposal,action);
  if(!ok) return res.status(409).type('text').send('La proposition a changé ou a déjà été traitée. Ouvre à nouveau Frais fixes.');
  return redirect(req,res,'/frais-fixes#propositions-peppol');
});

function renderFixedCost(req, res, id, fields, errors = [], fromImport = false) {
  res.status(errors.length ? 400 : 200);
  render(req, res, 'fixed-cost-form', { title: id ? 'Modifier le frais fixe' : 'Ajouter un frais fixe', id, fields, errors, fromImport });
}

function fixedCostId(req) {
  const id = Number(req.params.id);
  return Number.isSafeInteger(id) && id > 0 && String(id) === req.params.id ? id : null;
}

function fixedCostMissing(res) {
  return res.status(404).type('text').send('Frais fixe introuvable.');
}

app.get('/frais-fixes/nouveau', (req, res) => {
  const suggestion = suggestions.find(([key]) => key === req.query.suggestion);
  renderFixedCost(req, res, null, { title: suggestion?.[1] || '', amount: '', frequency: suggestion?.[2] || 'mois' });
});

app.post('/frais-fixes', (req, res) => {
  const { fields, cost, errors } = readFixedCost(req.body);
  if (errors.length) return renderFixedCost(req, res, null, fields, errors);
  fixedCostStore.saveFixedCost(cost);
  return redirect(req, res, '/frais-fixes');
});

const importBankCsv = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024, files: 5, fields: 0, parts: 6 },
  fileFilter: (req, file, done) => {
    if (!/\.csv$/i.test(file.originalname)) return done(new Error('Seuls les fichiers .csv sont acceptés.'));
    return done(null, true);
  },
}).array('statements', 5);

function renderBankImport(req, res, result = null, errors = [], status = errors.length ? 400 : 200) {
  res.status(status);
  render(req, res, 'fixed-cost-import', {
    title: 'Propositions de la banque', result, errors, sealUpdate, sealCandidate, sealRestore,
    ignoredCandidates: req.method==='GET' ? fixedCostStore.ignoredBankCandidates() : new Map(),
    amountInput: (cents) => formatFixed(cents, 2),
  });
}

function bankFixedReview(today=todayISO()) {
  const start=(Number(today.slice(0,4))-3)+'-01-01';
  const imported=cashflow.bankRows(start,today);
  // When the company changes bank account, use only its most recent account for recurring-cost matching.
  const source=imported.length?imported.filter(row=>row.account===imported[0].account):[];
  const result=source.length?suggestFromTransactions(source,fixedCostStore.listFixedCosts(),today):null;
  return pendingFixedReview(result,fixedCostStore.ignoredProposals(),fixedCostStore.ignoredBankCandidates());
}
app.get('/frais-fixes/import',(req,res)=>renderBankImport(req,res,bankFixedReview().result));

app.post('/frais-fixes/import/ignorer',(req,res)=>{
  const proposal=openUpdate(req.body?.proposal), cost=proposal?fixedCostStore.getFixedCost(proposal.before[0]):null;
  const key=ignoreKey(proposal,cost);
  if(!key)return res.status(409).json({errors:['La proposition a changé ou a expiré. Rouvre les propositions.']});
  fixedCostStore.ignoreProposal(cost.id,key);
  return res.json({ok:true});
});

app.post('/frais-fixes/import/proposition',(req,res)=>{
  const action=req.body?.restore ? 'restore-candidate' : 'dismiss-candidate';
  const candidate=openCandidate(req.body?.restore || req.body?.candidate,action);
  const wantsJson=req.get('accept')==='application/json';
  if(!candidate) {
    const errors=['La proposition a changé ou a expiré. Rouvre les propositions.'];
    return wantsJson ? res.status(409).json({errors}) : renderBankImport(req,res,null,errors,409);
  }
  if(action==='restore-candidate') fixedCostStore.restoreBankCandidate(candidate.key);
  else fixedCostStore.ignoreBankCandidate(candidate.key,candidate.title);
  if(wantsJson) return res.json({ok:true});
  return redirect(req,res,'/frais-fixes/import#fixed-cost-import-results');
});

app.post('/frais-fixes/import', (req, res) => {
  importBankCsv(req, res, (error) => {
    if (error) {
      const message = error instanceof multer.MulterError ? 'Choisis jusqu’à 5 fichiers CSV de 1 Mo maximum chacun.' : error.message;
      return renderBankImport(req, res, null, [message]);
    }
    if (!req.files?.length) return renderBankImport(req, res, null, ['Choisis au moins un fichier CSV.']);
    try {
      const result=suggestFixedCosts(req.files.map(({ buffer }) => buffer),fixedCostStore.listFixedCosts());
      return renderBankImport(req,res,pendingFixedReview(result,new Set(),fixedCostStore.ignoredBankCandidates()).result);
    } catch (err) {
      return renderBankImport(req, res, null, [err.message]);
    }
  });
});

app.post('/frais-fixes/import/actualiser', (req, res) => {
  const wantsJson = req.get('accept') === 'application/json';
  const reply = (code,msg) => wantsJson ? res.status(code).json({errors:[msg]}) : renderBankImport(req,res,null,[msg],code);
  const proposal = openUpdate(req.body?.proposal);
  if (!proposal) return reply(400,'Proposition invalide ou expirée. Rouvre les propositions.');
  const cost = fixedCostStore.getFixedCost(proposal.before[0]);
  const changes = updatesFromSelection(cost,proposal,req.body);
  if (!changes) return reply(409,'Ce frais a changé depuis l’analyse. Rouvre les propositions.');
  if (!Object.keys(changes).length) return reply(400,'Coche au moins un changement à accepter.');
  if (!fixedCostStore.saveFixedCost({...cost,...changes},cost.id)) return reply(409,'Ce frais n’est plus disponible.');
  if (wantsJson) return res.json({ok:true});
  return redirect(req,res,'/frais-fixes');
});

app.post('/frais-fixes/import/ajouter', (req, res) => {
  const wantsJson = req.get('accept') === 'application/json';
  const { fields, cost, errors } = readFixedCost(req.body, {}, true);
  if (!errors.length && fixedCostStore.listFixedCosts().some(({ title }) => fixedCostImportKey(title) === fixedCostImportKey(cost.title))) {
    errors.push('Il existe déjà un frais portant ce nom. Modifie le frais existant ou distingue les deux contrats.');
  }
  if (errors.length) {
    if (wantsJson) return res.status(400).json({ errors });
    return renderFixedCost(req, res, null, fields, errors, true);
  }
  fixedCostStore.saveFixedCost(cost);
  if (wantsJson) return res.json({ ok: true });
  return redirect(req, res, '/frais-fixes');
});

app.get('/frais-fixes/:id', (req, res) => {
  const id = fixedCostId(req);
  const cost = id && fixedCostStore.getFixedCost(id);
  if (!cost) return fixedCostMissing(res);
  renderFixedCost(req, res, id, { ...cost, amount: formatFixed(cost.amount_cents, 2),
    vat_rate: cost.vat_rate_bps > 0 ? formatFixed(cost.vat_rate_bps, 2, { trim: true }) : '' });
});

app.post('/frais-fixes/:id', (req, res) => {
  const id = fixedCostId(req);
  const current = id && fixedCostStore.getFixedCost(id);
  if (!current) return fixedCostMissing(res);
  const { fields, cost, errors } = readFixedCost(req.body, current);
  if (errors.length) return renderFixedCost(req, res, id, fields, errors);
  if (!fixedCostStore.saveFixedCost(cost, id)) return fixedCostMissing(res);
  return redirect(req, res, '/frais-fixes');
});

app.post('/frais-fixes/:id/supprimer', (req, res) => {
  const id = fixedCostId(req);
  if (!id || !fixedCostStore.deleteFixedCost(id)) return fixedCostMissing(res);
  return redirect(req, res, '/frais-fixes');
});

app.get('/menu', (req, res) => {
  const company = db.getSettings().company_name || 'Batibot';
  const today=todayISO(), bank=bankFixedReview(today), receipts=credits.bankCount();
  const purchases=peppolProjectCount(today);
  const proposalCounts={
    '/a-faire':toDoItems(today,{bank:receipts,purchases}).reduce((sum,item)=>sum+item.count,0),
    '/frais-fixes':fixedProposalCounts(fixedCostStore.listFixedCosts(),today,bank).unique,
    '/banque':bank.count+receipts,
    '/documents-octopus':purchases,
  };
  render(req, res, 'menu', { title: 'Menu', bodyClass: 'batibot-menu', company, menuInitials: nameInitials(company),proposalCounts });
});

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function readClient(body, existing = null) {
  const errors = [];
  const client = {
    name: cleanText(body.name),
    vat_number: cleanText(body.vat_number),
    email: cleanText(body.email),
    phone: cleanText(body.phone),
    billing_address: cleanText(body.billing_address),
    // Keep legacy addresses on existing client records when the new form omits them.
    jobsite_address: cleanText(body.jobsite_address ?? existing?.jobsite_address),
    default_vat_rate: Number(body.default_vat_rate) === 6 ? 6 : 21,
    jobsite_point: '',
    billing_address_point: '',
    client_type: body.client_type === undefined ? (existing?.client_type || '') : String(body.client_type),
  };
  const point = parsePoint(body.jobsite_point ?? existing?.jobsite_point, client.jobsite_address);
  if (point) client.jobsite_point = JSON.stringify(point);
  const billingPoint = parsePoint(body.billing_address_point, client.billing_address)
    || parsePoint(existing?.billing_address_point, client.billing_address);
  if (billingPoint) client.billing_address_point = JSON.stringify(billingPoint);
  if (!['', 'contact', 'entreprise'].includes(client.client_type)) errors.push('Type de client inconnu.');
  if (!client.name) errors.push('Le nom est obligatoire.');
  if (client.name.length > 200) errors.push('Le nom est trop long.');
  if (client.vat_number.length > 32) errors.push('Le numéro de TVA est trop long.');
  if (client.email.length > 200) errors.push('L’e-mail est trop long.');
  if (client.phone.length > 40) errors.push('Le téléphone est trop long.');
  if (client.billing_address.length > 1000) errors.push('L’adresse de facturation est trop longue.');
  if (client.jobsite_address.length > 1000) errors.push('L’adresse du chantier est trop longue.');
  return { errors, client };
}

const clientNameOrder = new Intl.Collator('fr-BE', { sensitivity: 'base', numeric: true });

function nameInitials(name) {
  const words = name.match(/[\p{L}\p{N}]+/gu) || [];
  return words.slice(0, 2).map((part) => Array.from(part)[0]).join('').toLocaleUpperCase('fr-BE') || '•';
}

function clientListEntry(client) {
  const townMatch = String(client.billing_address || '').match(/(?:^|[\s,])(?:BE?[- ]?)?\d{4}[ \t]+([\p{L}][^,;\n\r]*)/iu);
  const town = townMatch ? townMatch[1].replace(/\s+(?:Belgique|Belgium)\s*$/iu, '').trim() : '';
  const type = client.client_type || (String(client.vat_number || '').trim() ? 'entreprise' : 'contact');
  return { ...client, town, initials: nameInitials(client.name), type };
}

app.get('/clients', (req, res) => {
  const { query, matches } = listSearch(req);
  const filter = ['contact', 'entreprise'].includes(req.query.type) ? req.query.type : '';
  const clients = db.listClients()
    .map(clientListEntry)
    .filter((entry) => (!filter || entry.type === filter) && matches(
      entry.name, entry.town, entry.billing_address, entry.vat_number, entry.vat_number.replace(/[^\p{L}\p{N}]/gu, ''),
    ))
    .sort((a, b) => clientNameOrder.compare(a.name, b.name) || a.id - b.id);
  render(req, res, 'clients-list', { title: 'Clients', bodyClass: 'clients-directory', clients, query, filter, origin:listReturn('/clients',{type:filter,q:query}) });
});

function safeLocalPath(value) {
  const text = String(Array.isArray(value) ? value[0] : value || '').trim();
  if (!text.startsWith('/') || text.startsWith('//') || text.startsWith('/\\')) return '';
  if (text.includes('\\') || text.includes('://') || /[\u0000-\u001f\s]/.test(text)) return '';
  if (!/^\/[A-Za-z0-9/_-]{0,200}$/.test(text)) return '';
  return text;
}

function chantierSource(req) {
  const raw=req.query.depuis_chantier ?? req.body?.depuis_chantier;
  return typeof raw==='string' && /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : 0;
}
function clientChantierSource(req,clientId) {
  const id=chantierSource(req);
  return id && db.chantiers().get(id)?.client_id===clientId ? id : 0;
}

function clientById(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.getClient(id);
}

function applyClientToQuote(quote, client) {
  db.updateQuote(quote.id, {
    date: quote.date,
    validity_days: quote.validity_days,
    reference: quote.reference,
    responsable: quote.responsable,
    client_id: client.id,
    client_name: client.name,
    client_vat: client.vat_number,
    client_email: client.email,
    client_phone: client.phone,
    client_billing_address: client.billing_address,
    jobsite_address: quote.jobsite_address || defaultSite(client),
    default_vat_rate: quote.default_vat_rate,
    payment_conditions: quote.payment_conditions,
    remarks: quote.remarks,
    status: quote.status,
    updated_at: new Date().toISOString(),
  });
}

app.get('/clients/nouveau', (req, res) => {
  render(req, res, 'client-form', {
    title: 'Nouveau client',
    fiche: {
      name: '', vat_number: '', email: '', phone: '', billing_address: '',
      jobsite_address: '', default_vat_rate: 21,
    },
    retour: safeSaveReturn(req.query.retour,['/clients'])||safeLocalPath(req.query.retour),
    saveBack:safeSaveReturn(req.query.retour,['/clients']),
  });
});

app.post('/clients', (req, res) => {
  const retour = safeSaveReturn(req.body.retour,['/clients'])||safeLocalPath(req.body.retour);
  const { errors, client } = readClient(req.body);
  if (errors.length) {
    return render(req, res.status(400), 'client-form', {
      title: 'Nouveau client',
      fiche: client,
      errors,
      retour,saveBack:safeSaveReturn(retour,['/clients']),
    });
  }
  const id = db.createClient(client);
  const created = db.getClient(id);
  const quoteId = /^\/devis\/(\d+)$/.exec(retour);
  if (quoteId) {
    const quote = db.getQuote(Number(quoteId[1]));
    if (quote && created && !db.chantiers().forQuote(quote.id)) applyClientToQuote(quote, created);
    return redirect(req, res, quote ? `/devis/${quote.id}` : `/devis/nouveau?client=${id}`);
  }
  if (retour === '/devis/nouveau') return redirect(req, res, `/devis/nouveau?client=${id}`);
  if (retour === '/chantiers/nouveau') return redirect(req, res, `/chantiers/nouveau?client=${id}`);
  if (retour) return redirect(req, res, retour);
  redirect(req, res, '/clients');
});

app.get('/clients/:id/emplacement-devis', (req, res) => {
  const client = db.getClient(Number(req.params.id));
  res.set('Cache-Control', 'no-store');
  if (!client) return res.status(404).json({ point: null });
  return res.json({ point: clientSitePoint(client, defaultSite(client)) });
});

app.get('/clients/:id', (req, res) => {
  const client = db.getClient(Number(req.params.id));
  if (!client) return res.status(404).type('text/plain').send('Client introuvable.');
  const chantierRetour=clientChantierSource(req,client.id);
  const saveBack=chantierRetour?'/chantiers/'+chantierRetour:safeSaveReturn(req.query.retour,['/clients','/agenda/demandes']);
  render(req, res, 'client-form', {
    title: client.name,
    fiche: client,
    chantierRetour,saveBack,
    saved: req.query.ok === '1',
  });
});

app.post('/clients/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.getClient(id);
  if (!existing) return res.status(404).type('text/plain').send('Client introuvable.');
  const chantierRetour=clientChantierSource(req,id);
  const saveBack=chantierRetour?'/chantiers/'+chantierRetour:safeSaveReturn(req.body.retour,['/clients','/agenda/demandes']);
  const { errors, client } = readClient(req.body, existing);
  if (errors.length) {
    return render(req, res.status(400), 'client-form', { title: 'Client', fiche: { ...client, id }, errors,
      chantierRetour,saveBack });
  }
  db.updateClient(id, client);
  redirect(req, res, saveBack||'/clients');
});

app.post('/clients/:id/supprimer', (req, res) => {
  const id = Number(req.params.id);
  if (db.chantiers().forClient(id).length) return res.status(409).type('text').send('Ce client est lié à un chantier et ne peut pas être supprimé.');
  db.deleteClient(id);
  redirect(req, res, '/clients');
});

function readArticle(body) {
  const errors = [];
  const description = cleanText(body.description);
  const unit = cleanText(body.unit);
  const purchase = parseDecimal(body.purchase_price, 2);
  const margin = parseDecimal(body.margin, 2);
  const sale = parseDecimal(body.sale_price, 2);
  const vat = Number(body.vat_rate);
  if (!description) errors.push('La description est obligatoire.');
  if (description.length > 500) errors.push('La description est trop longue.');
  if (!unit) errors.push('L’unité est obligatoire.');
  if (unit.length > 20) errors.push('L’unité est trop longue.');
  if (purchase == null || purchase < 0) errors.push('Le prix d’achat est invalide.');
  if (margin == null) errors.push('La marge est invalide.');
  if (sale == null || sale < 0) errors.push('Le prix de vente est invalide.');
  if (vat !== 6 && vat !== 21) errors.push('La TVA doit être 6 % ou 21 %.');
  const purchaseCents = purchase == null || purchase < 0 ? 0 : purchase;
  let marginBps = margin == null ? 0 : margin;
  let saleCents = sale == null || sale < 0 ? 0 : sale;
  if (!errors.length) {
    if (body.price_driver === 'sale') {
      saleCents = sale;
      marginBps = purchaseCents > 0 ? marginFromSale(purchaseCents, saleCents) : marginBps;
    } else {
      saleCents = saleFromMargin(purchaseCents, marginBps);
    }
    if (saleCents < 0) errors.push('Le prix de vente ne peut pas être négatif.');
  }
  return {
    errors,
    article: {
      description,
      unit,
      purchase_cents: purchaseCents,
      margin_bps: marginBps,
      sale_cents: Math.max(0, saleCents),
      vat_rate: vat === 6 ? 6 : 21,
      purchase_input: body.purchase_price ?? '',
      margin_input: body.margin ?? '',
      sale_input: body.sale_price ?? '',
      price_driver: body.price_driver === 'sale' ? 'sale' : 'margin',
    },
  };
}

function articleView(article, fromDb) {
  if (!fromDb) return article;
  return {
    ...article,
    purchase_input: formatFixed(article.purchase_cents, 2),
    margin_input: formatMargin(article.margin_bps),
    sale_input: formatFixed(article.sale_cents, 2),
    price_driver: 'margin',
  };
}

app.get('/articles', (req, res) => {
  render(req, res, 'articles-list', { title: 'Articles', articles: db.listArticles() });
});

app.get('/articles/nouveau', (req, res) => {
  render(req, res, 'article-form', {
    title: 'Nouvel article',
    article: articleView({
      description: '',
      unit: 'u',
      purchase_cents: 0,
      margin_bps: 0,
      sale_cents: 0,
      vat_rate: 21,
    }, true),
  });
});

app.post('/articles', (req, res) => {
  const { errors, article } = readArticle(req.body);
  if (errors.length) {
    return render(req, res.status(400), 'article-form', { title: 'Nouvel article', article, errors });
  }
  const id = db.createArticle(article);
  redirect(req, res, '/articles');
});

app.get('/articles/:id', (req, res) => {
  const article = db.getArticle(Number(req.params.id));
  if (!article) return res.status(404).type('text/plain').send('Article introuvable.');
  render(req, res, 'article-form', {
    title: article.description,
    article: articleView(article, true),
    saved: req.query.ok === '1',
  });
});

app.post('/articles/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!db.getArticle(id)) return res.status(404).type('text/plain').send('Article introuvable.');
  const { errors, article } = readArticle(req.body);
  if (errors.length) {
    return render(req, res.status(400), 'article-form', { title: 'Article', article: { ...article, id }, errors });
  }
  db.updateArticle(id, article);
  redirect(req, res, '/articles');
});

app.post('/articles/:id/supprimer', (req, res) => {
  db.deleteArticle(Number(req.params.id));
  redirect(req, res, '/articles');
});

function emptyPoste(vat) {
  return {
    type: 'poste',
    description: '',
    qty: '1',
    unit: 'forfait',
    price: '',
    vat: String(Number(vat) === 6 ? 6 : 21),
  };
}

function lineIsEmpty(line) {
  if (String(line.description || '').trim()) return false;
  if (line.type === 'poste' && String(line.price || '').trim()) return false;
  return true;
}

function blankQuote() {
  const date = todayISO();
  return {
    id: null,
    number: '',
    date,
    validity_days: 30,
    reference: '',
    responsable: DEFAULT_RESPONSABLE,
    client_id: '',
    jobsite_address: '',
    default_vat_rate: 21,
    payment_conditions: DEFAULT_PAYMENT,
    remarks: '',
    status: 'brouillon',
  };
}

function parseFormLines(body, allowOptions = false) {
  const types = asArray(body.line_type);
  return types.map((type, index) => ({
    type: String(type || ''),
    description: cleanText(asArray(body.line_description)[index]),
    qty: String(asArray(body.line_qty)[index] ?? ''),
    unit: cleanText(asArray(body.line_unit)[index]),
    price: String(asArray(body.line_price)[index] ?? ''),
    vat: String(asArray(body.line_vat)[index] ?? '21'),
    optional: allowOptions && asArray(body.line_optional)[index] === '1',
  }));
}

function applyLineAction(lines, action, body, defaultVat) {
  const errors = [];
  if (action === 'add_titre' || action === 'add_sous_titre' || action === 'add_texte') {
    lines.push({
      type: action.slice(4),
      description: '',
      qty: '',
      unit: '',
      price: '',
      vat: String(defaultVat),
    });
  } else if (action === 'add_poste') {
    lines.push(emptyPoste(defaultVat));
  } else if (action === 'add_article') {
    const article = db.getArticle(Number(body.article_id));
    if (!article) errors.push('Choisissez un article à insérer.');
    else {
      lines.push({
        type: 'poste',
        description: article.description,
        qty: '1',
        unit: article.unit,
        price: formatFixed(article.sale_cents, 2),
        vat: String(article.vat_rate),
      });
    }
  } else if (/^(up|down|delete):\d+$/.test(action)) {
    const [op, indexText] = action.split(':');
    const index = Number(indexText);
    if (index < 0 || index >= lines.length) errors.push('Ligne introuvable.');
    else if (op === 'delete') lines.splice(index, 1);
    else if (op === 'up' && index > 0) {
      [lines[index - 1], lines[index]] = [lines[index], lines[index - 1]];
    } else if (op === 'down' && index < lines.length - 1) {
      [lines[index + 1], lines[index]] = [lines[index], lines[index + 1]];
    }
  }
  return errors;
}

function linesToDb(formLines, reverse = false) {
  const errors = [];
  const dbLines = formLines.filter((line) => !lineIsEmpty(line)).map((line, index) => {
    const label = index + 1;
    if (!['titre', 'sous_titre', 'texte', 'poste'].includes(line.type)) {
      errors.push(`Ligne ${label} : type inconnu.`);
      return null;
    }
    if (line.description.length > 4000) errors.push(`Ligne ${label} : texte trop long.`);
    if (line.type !== 'poste') {
      return {
        line_type: line.type,
        description: line.description,
        quantity_milli: 0,
        unit: '',
        unit_price_cents: 0,
        vat_rate: 21,
      };
    }
    const qty = parseDecimal(line.qty, 3);
    const price = parseDecimal(line.price, 2);
    const vat = reverse ? 0 : Number(line.vat);
    if (qty == null) errors.push(`Ligne ${label} : quantité invalide.`);
    else if (qty < 0) errors.push(`Ligne ${label} : la quantité ne peut pas être négative.`);
    if (price == null) errors.push(`Ligne ${label} : prix invalide.`);
    else if (price < 0) errors.push(`Ligne ${label} : le prix ne peut pas être négatif.`);
    if (!reverse && vat !== 6 && vat !== 21) errors.push(`Ligne ${label} : la TVA doit être 6 % ou 21 %.`);
    if (line.unit.length > 20) errors.push(`Ligne ${label} : unité trop longue.`);
    return {
      line_type: 'poste',
      description: line.description,
      quantity_milli: qty == null || qty < 0 ? 0 : qty,
      unit: line.unit,
      unit_price_cents: price == null || price < 0 ? 0 : price,
      vat_rate: reverse ? 0 : (vat === 6 ? 6 : 21),
      is_optional: line.optional ? 1 : 0,
    };
  }).filter(Boolean);
  return { errors, dbLines };
}

function readHeader(body, existing) {
  const errors = [];
  const clientId = Number(body.client_id);
  const client = Number.isInteger(clientId) ? db.getClient(clientId) : null;
  if (!client) errors.push('Choisissez un client.');
  const date = String(body.date || '').trim();
  if (!isValidISODate(date)) errors.push('Indiquez une date valide.');
  const rawDays = String(body.validity_days ?? '').trim();
  let validity = 30;
  if (!/^\d+$/.test(rawDays) || Number(rawDays) < 1 || Number(rawDays) > 3650) {
    errors.push('La validité doit être un nombre de jours entre 1 et 3 650.');
  } else {
    validity = Number(rawDays);
  }
  const status = existing ? String(body.status ?? existing.status) : 'brouillon';
  if (!STATUSES.some(([key]) => key === status)) errors.push('Statut inconnu.');
  const vat = Number(body.default_vat_rate);
  if (vat !== 6 && vat !== 21) errors.push('La TVA par défaut doit être 6 % ou 21 %.');
  const reference = cleanText(body.reference);
  const responsable = cleanText(body.responsable);
  const typedSite = cleanText(body.jobsite_address);
  const siteSwitch = body.jobsite_mode === '1';
  const siteDifferent = siteSwitch ? body.jobsite_different === '1' : null;
  const jobsite = siteSwitch ? (siteDifferent ? typedSite : defaultSite(client)) : (typedSite || defaultSite(client));
  if (siteDifferent && !jobsite) errors.push('Indiquez l’adresse de chantier différente.');
  const payment = cleanText(body.payment_conditions);
  const remarks = cleanText(body.remarks);
  if (reference.length > 200) errors.push('La référence est trop longue.');
  if (responsable.length > 120) errors.push('Le nom du responsable est trop long.');
  if (jobsite.length > 1000) errors.push('L’adresse du chantier est trop longue.');
  if (payment.length > 2000) errors.push('Les conditions de paiement sont trop longues.');
  if (remarks.length > 4000) errors.push('Les remarques sont trop longues.');
  return {
    errors,
    header: {
      client,
      date,
      validity,
      status: STATUSES.some(([key]) => key === status) ? status : 'brouillon',
      vat: vat === 6 ? 6 : 21,
      reference,
      responsable,
      jobsite,
      gps: parsePoint(body.jobsite_point, jobsite),
      siteDifferent,
      payment,
      remarks,
    },
  };
}

function formLinesFromDb(lines) {
  return lines.map((line) => ({
    type: line.line_type,
    description: line.description,
    qty: line.line_type === 'poste' ? formatQtyInput(line.quantity_milli) : '',
    unit: line.unit || '',
    price: line.line_type === 'poste' ? formatFixed(line.unit_price_cents, 2) : '',
    vat: String(line.vat_rate ?? 21),
    optional: line.is_optional === 1,
  }));
}

function quoteViewFromHeader(existing, header) {
  return {
    id: existing ? existing.id : null,
    number: existing ? existing.number : '',
    date: header.date || todayISO(),
    validity_days: header.validity || 30,
    reference: header.reference,
    responsable: header.responsable,
    client_id: header.client ? header.client.id : '',
    jobsite_address: header.jobsite,
    gps: header.gps,
    siteDifferent: header.siteDifferent,
    default_vat_rate: header.vat,
    payment_conditions: header.payment,
    remarks: header.remarks,
    status: header.status,
    sent_at: existing ? existing.sent_at || '' : '',
    sent_to: existing ? existing.sent_to || '' : '',
  };
}

function decorateLines(formLines, allowNegative = false) {
  let number = 0;
  return formLines.map((line) => {
    const poste = line.type === 'poste';
    if (poste) number += 1;
    const qty = parseDecimal(line.qty, 3);
    const price = parseDecimal(line.price, 2);
    const total = poste && qty != null && price != null && qty >= 0 && (allowNegative || price >= 0)
      ? lineTotalCents(qty, price)
      : 0;
    return { ...line, number: poste ? number : null, totalLabel: formatMoney(total) };
  });
}

function renderQuotePage(req, res, quote, formLines, errors, statusCode = 200) {
  const linked = quote.id ? db.chantiers().forQuote(quote.id) : null;
  const managed = linked && db.chantiers().managed(linked.id);
  const ownPoint = managed && managed.lat !== null && addressKey(managed.address) === addressKey(quote.jobsite_address)
    ? { address: managed.address, lat: managed.lat, lon: managed.lon } : null;
  const client = db.getClient(Number(quote.client_id));
  const defaultAddress = defaultSite(client);
  const shownAddress = quote.jobsite_address || defaultAddress;
  const siteDifferent = quote.siteDifferent ?? Boolean(quote.jobsite_address && addressKey(quote.jobsite_address) !== addressKey(defaultAddress));
  const suggestedPoint = clientSitePoint(client, shownAddress);
  const gps = quote.gps || ownPoint || suggestedPoint;
  const { dbLines } = linesToDb(formLines);
  const totals = summarize(dbLines);
  const year = isValidISODate(quote.date) ? Number(quote.date.slice(0, 4)) : Number(todayISO().slice(0, 4));
  res.status(statusCode);
  render(req, res, 'quote-form', {
    title: quote.number ? `Devis ${quote.number}` : 'Nouveau devis',
    notice:req.query.duree==='1'?'Durée enregistrée.':'',
    invoice: null, pdfJsPath,
    chantier: statusCode === 200 ? linked : null,
    chantierRetour: linked&&linked.id===chantierSource(req) ? linked.id : 0,
    saveBack:safeSaveReturn(req.body?.retour||req.query.retour,['/devis']),
    autoZones,
    zoneNeedsPoint: req.query.zone === 'adresse',
    zoneOverlap: req.query.zone === 'double',
    pointJSON: gps ? JSON.stringify(gps) : '',
    siteDifferent, defaultAddress, shownAddress,
    billing: statusCode === 200 && quote.id ? db.invoiceForQuote(quote.id) : null,
    canBill: statusCode === 200 && Boolean(quote.id) && quote.status === 'accepte' && !db.chantiers().billing.blocksQuote(quote.id),
    quote,
    lines: decorateLines(formLines),
    totals,
    optionalTotals: summarizeOptions(dbLines),
    errors,
    clients: db.listClients(),
    articles: db.listArticles(),
    nextNumber: quote.number || db.nextNumber(year),
    validUntil: isValidISODate(quote.date) ? formatDate(addDays(quote.date, Number(quote.validity_days) || 0)) : '',
    saved: statusCode === 200 && req.query.ok === '1',
    sentNotice: statusCode === 200 && req.query.envoye ? `Devis envoyé à ${req.query.envoye}.` : '',
  });
}

function quoteRecordFromHeader(header) {
  const client = header.client;
  return {
    date: header.date,
    validity_days: header.validity,
    reference: header.reference,
    responsable: header.responsable,
    client_id: client.id,
    client_name: client.name,
    client_vat: client.vat_number,
    client_email: client.email,
    client_phone: client.phone,
    client_billing_address: client.billing_address,
    jobsite_address: header.jobsite,
    default_vat_rate: header.vat,
    payment_conditions: header.payment,
    remarks: header.remarks,
    status: header.status,
  };
}

function persistQuote(existingId, header, dbLines) {
  const now = new Date().toISOString();
  const record = { ...quoteRecordFromHeader(header), updated_at: now };
  let id = existingId;
  if (!id) {
    id = db.insertQuote({
      ...record,
      number: db.nextNumber(Number(header.date.slice(0, 4))),
      created_at: now,
    });
  } else {
    db.updateQuote(id, record);
  }
  db.replaceLines(id, dbLines);
  return id;
}

function handleQuotePost(req, res, existing) {
  const action = String(req.body.action || 'save');
  const formLines = parseFormLines(req.body, true);
  const { errors: headerErrors, header } = readHeader(req.body, existing);
  const actionErrors = applyLineAction(formLines, action, req.body, header.vat);
  const { errors: lineErrors, dbLines } = linesToDb(formLines);
  const errors = [...headerErrors, ...actionErrors, ...lineErrors];
  const quote = quoteViewFromHeader(existing, header);
  const chantier = existing && db.chantiers().forQuote(existing.id);
  if (chantier && Number(header.client?.id) !== chantier.client_id) errors.push('Ce devis est lié à un chantier : son client ne peut pas être changé.');
  if (errors.length) return renderQuotePage(req, res, quote, formLines, errors, 400);
  let zoneMessage = '';
  const id = db.withTransaction(() => {
    const savedId = persistQuote(existing && existing.id, header, dbLines);
    if (autoZones && header.status !== 'refuse') {
      const current = db.getQuote(savedId);
      const old = chantier && db.chantiers().managed(chantier.id);
      if ((!chantier || old) && header.jobsite
        && !['validee','payee'].includes(db.invoiceForQuote(savedId)?.status)) {
        const gps = header.gps || clientSitePoint(header.client, header.jobsite)
          || (old?.lat != null && addressKey(old.address) === addressKey(header.jobsite)
            ? { lat: old.lat, lon: old.lon } : null);
        const overlap = gps && db.chantiers().managedList().some(z => z.quote_id !== savedId && !z.closed
          && z.lat === gps.lat && z.lon === gps.lon);
        if (!gps || overlap) {
          if (old) db.chantiers().saveManaged(chantier.id, null, header.jobsite);
          zoneMessage = overlap ? 'double' : 'adresse';
        } else {
          const chantierId = chantier?.id || db.chantiers().create({
            client: current.client_id, quote: savedId, name: current.client_name.slice(0, 120), address: current.jobsite_address,
            zone: 'batibot_' + current.number.replace(/[^0-9]/g, '') + '_' + crypto.randomBytes(8).toString('hex'),
          });
          db.chantiers().saveManaged(chantierId, gps, header.jobsite);
        }
      } else if ((!chantier || old) && !header.jobsite) {
        if (old) db.chantiers().saveManaged(chantier.id, null, header.jobsite);
        zoneMessage = 'adresse';
      }
    }
    return savedId;
  }, true);
  void zoneSync?.kick();
  if (action === 'pdf' || action === 'visualisation') return redirect(req, res, `/devis/${id}/apercu`);
  let hash = '';
  if (action.startsWith('add')) hash = `#line-${formLines.length - 1}`;
  else if (/^(up|down|delete):/.test(action)) hash = '#lignes';
  const chantierBack=chantier&&chantier.id===chantierSource(req)?'/chantiers/'+chantier.id:'';
  const saveBack=chantierBack||safeSaveReturn(req.body.retour,['/devis']);
  if(action==='save'&&saveBack&&!zoneMessage)return redirect(req,res,saveBack);
  const backParam=!chantierBack&&saveBack?'&retour='+encodeURIComponent(saveBack):'';
  return redirect(req, res, `/devis/${id}?ok=1${zoneMessage ? '&zone=' + zoneMessage : ''}${chantierBack?'&depuis_chantier='+chantier.id:backParam}${hash}`);
}

const quoteTerms = installQuoteTerms(app, { dataDir, render, redirect });

app.get('/devis', (req, res) => {
  const filter = STATUSES.some(([key]) => key === req.query.statut) ? req.query.statut : '';
  const { query, matches } = listSearch(req);
  const quotes = db.listQuotes(filter || null)
    .filter((quote) => matches(quote.number, quote.client_name, quote.reference, quote.jobsite_address))
    .map((quote) => ({
      ...quote,
      totals: summarize(db.getLines(quote.id)),
      billing: db.invoiceForQuote(quote.id),
      chantierId: db.chantiers().forQuote(quote.id)?.id,
    }));
  render(req, res, 'quotes-list', { title: 'Devis', quotes, filter, query,notice:req.query.reglages==='1'?'Réglages enregistrés.':'',origin:listReturn('/devis',{statut:filter,q:query}) });
});

app.get('/devis/nouveau', (req, res) => {
  const quote = blankQuote();
  const client = clientById(req.query.client);
  if (client) {
    quote.client_id = client.id;
    quote.jobsite_address = defaultSite(client);
    if (Number(client.default_vat_rate) === 6) quote.default_vat_rate = 6;
  }
  renderQuotePage(req, res, quote, [emptyPoste(quote.default_vat_rate)], []);
});

app.post('/devis', (req, res) => handleQuotePost(req, res, null));

async function previewQuote(req, res, next) {
  const existing = req.params.id ? db.getQuote(Number(req.params.id)) : null;
  if (req.params.id && !existing) return res.status(404).json({ errors: ['Devis introuvable.'] });
  const { header, errors } = readHeader(req.body, existing);
  const { dbLines, errors: lineErrors } = linesToDb(parseFormLines(req.body, true));
  errors.push(...lineErrors);
  const chantier = existing && db.chantiers().forQuote(existing.id);
  if (chantier && Number(header.client?.id) !== chantier.client_id) {
    errors.push('Ce devis est lié à un chantier : son client ne peut pas être changé.');
  }
  if (errors.length) return res.status(400).json({ errors });
  try {
    const pdf = await renderPdf({
      quote: { ...quoteRecordFromHeader(header), number: existing?.number || 'BROUILLON' },
      lines: dbLines,
      settings: db.getSettings(),
      logoPath: currentLogoPath(),
    });
    res.set('Cache-Control', 'no-store').type('application/pdf').send(pdf);
  } catch (error) {
    next(error);
  }
}

app.post('/devis/previsualisation', previewQuote);
app.post('/devis/:id/previsualisation', previewQuote);

function quotePlanningEstimate(quoteId, project) {
  return estimate(db.getLines(quoteId),db.chantiers().planningEstimate.get(quoteId),project?.default_people||1);
}
function quotePlanningPage(req,res,quote,extra={}) {
  const project=db.chantiers().forQuote(quote.id);
  return render(req,res,'quote-planning',{
    title:'Durée prévue du chantier',quote,project,planning:quotePlanningEstimate(quote.id,project),
    saved:req.query.ok==='1',...extra,
  });
}
app.get('/devis/:id/planning',(req,res)=>{
  const quote=db.getQuote(Number(req.params.id));
  if(!quote)return res.status(404).type('text').send('Devis introuvable.');
  return quotePlanningPage(req,res,quote);
});
app.post('/devis/:id/planning',(req,res)=>{
  const quote=db.getQuote(Number(req.params.id));
  if(!quote)return res.status(404).type('text').send('Devis introuvable.');
  const raw=req.body.planning_days;
  const days=parseDays(raw);
  if(typeof raw!=='string'||Number.isNaN(days))return quotePlanningPage(req,res.status(400),quote,{
    saved:false,inputValue:typeof raw==='string'?raw.slice(0,20):'',errors:['Indique une durée de 0,5 à 365 jours, par demi-journée.'],
  });
  db.chantiers().planningEstimate.set(quote.id,days);
  return redirect(req,res,'/devis/'+quote.id+'?duree=1');
});

app.get('/devis/:id', (req, res) => {
  const quote = db.getQuote(Number(req.params.id));
  if (!quote) return res.status(404).type('text/plain').send('Devis introuvable.');
  renderQuotePage(req, res, {
    ...quote,
    client_id: quote.client_id || '',
  }, formLinesFromDb(db.getLines(quote.id)), []);
});

app.post('/devis/:id', (req, res) => {
  const existing = db.getQuote(Number(req.params.id));
  if (!existing) return res.status(404).type('text/plain').send('Devis introuvable.');
  handleQuotePost(req, res, existing);
});

app.post('/devis/:id/dupliquer', (req, res) => {
  const id = Number(req.params.id);
  const copyId = db.withTransaction(() => {
    const source = db.getQuote(id);
    if (!source) return null;
    const today = todayISO();
    const now = new Date().toISOString();
    const copy = db.insertQuote({
      ...source,
      number: db.nextNumber(Number(today.slice(0, 4))),
      date: today,
      status: 'brouillon',
      created_at: now,
      updated_at: now,
    });
    db.replaceLines(copy, db.getLines(id));
    return copy;
  }, true);
  if (!copyId) return res.status(404).type('text/plain').send('Devis introuvable.');
  return redirect(req, res, `/devis/${copyId}?ok=1`);
});

app.post('/devis/:id/accepter', (req, res) => {
  const quote = db.getQuote(Number(req.params.id));
  if (!quote) return res.status(404).type('text/plain').send('Devis introuvable.');
  if (quote.status !== 'accepte' && !db.acceptSentQuote(quote.id)) {
    return res.status(409).type('text/plain').send('Seul un devis envoyé peut être accepté depuis la liste.');
  }
  return redirect(req, res, '/devis');
});

app.post('/devis/:id/supprimer', (req, res) => {
  const id = Number(req.params.id);
  if (db.invoiceForQuote(id)) {
    return res.status(409).type('text/plain').send('Ce devis est lié à une facture et ne peut pas être supprimé.');
  }
  if (db.chantiers().forQuote(id)) return res.status(409).type('text').send('Ce devis est lié à un chantier et ne peut pas être supprimé.');
  db.deleteQuote(id);
  redirect(req, res, '/devis');
});

app.get('/devis/:id/apercu', (req, res) => {
  const quote = db.getQuote(Number(req.params.id));
  if (!quote) return res.status(404).type('text/plain').send('Devis introuvable.');
  const lines = db.getLines(quote.id);
  render(req, res, 'quote-preview', {
    title: `Devis ${quote.number}`, quote, totals: summarize(lines), optionalTotals: summarizeOptions(lines), pdfJsPath,
  });
});

app.get('/devis/:id/pdf', async (req, res, next) => {
  const quote = db.getQuote(Number(req.params.id));
  if (!quote) return res.status(404).type('text/plain').send('Devis introuvable.');
  try {
    const pdf = await renderPdf({
      quote,
      lines: db.getLines(quote.id),
      settings: db.getSettings(),
      logoPath: currentLogoPath(),
    });
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `inline; filename="devis-${quote.number}.pdf"`);
    res.send(pdf);
  } catch (error) {
    next(error);
  }
});

app.post('/devis/:id/facturer', (req, res) => {
  const date = todayISO();
  const quoteId=Number(req.params.id);
  if (Number.isSafeInteger(quoteId) && db.chantiers().billing.blocksQuote(quoteId)) {
    return res.status(409).type('text/plain').send('Continue la facturation depuis la fiche chantier.');
  }
  const result = db.createInvoiceFromQuote(quoteId, date, addDays(date, invoiceSettings().getDueDays()));
  if (result.error === 'missing') return res.status(404).type('text/plain').send('Devis introuvable.');
  if (result.error) return res.status(409).type('text/plain').send('Seul un devis accepté peut être comptabilisé.');
  return redirect(req, res, `/factures/${result.id}`);
});

function invoiceChantierSource(req,invoice) {
  const id=chantierSource(req);
  if(!id)return 0;
  if(db.chantiers().billing.info(invoice.id)?.chantier_id===id)return id;
  return invoice.quote_id&&db.chantiers().forQuote(invoice.quote_id)?.id===id?id:0;
}

function invoiceQuoteSource(req,invoice) {
  const raw=req.query.depuis_devis??req.body?.depuis_devis;
  return typeof raw==='string'&&/^[1-9]\d{0,14}$/.test(raw)&&Number(raw)===invoice.quote_id?invoice.quote_id:0;
}
function invoiceSaveBack(req,invoice) {
  const chantier=invoiceChantierSource(req,invoice),quote=invoiceQuoteSource(req,invoice);
  return chantier?'/chantiers/'+chantier+'#facturation-chantier':quote?'/devis/'+quote:
    safeSaveReturn(req.body?.retour||req.query.retour,['/factures']);
}

function renderInvoiceEdit(req, res, invoice, formLines, errors = [], statusCode = 200) {
  const projectBill = db.chantiers().billing.info(invoice.id);
  const deductions = projectBill?.kind === 'finale' ? db.chantiers().billing.deductions(projectBill.chantier_id) : null;
  return render(req, res.status(statusCode), 'quote-form', {
    title: 'Facture en brouillon',
    invoice,
    quote: invoice,
    lines: decorateLines(formLines),
    totals: summarize([...linesToDb(formLines, Boolean(projectBill?.reverse_vat)).dbLines,...(deductions?.rows||[])]),
    projectBill, deductions, projectBillKinds,
    chantierRetour:invoiceChantierSource(req,invoice),quoteRetour:invoiceQuoteSource(req,invoice),saveBack:invoiceSaveBack(req,invoice),
    errors,
    saved: statusCode === 200 && req.query.ok === '1',
    clients: db.listClients(),
    articles: db.listArticles(),
  });
}

function renderInvoiceDetails(req, res, invoice, errors = [], statusCode = 200) {
  const lines = db.getInvoiceLines(invoice.id);
  return render(req, res.status(statusCode), 'invoice-details', {
    title: `Facture ${invoice.number}`,
    invoice, saveBack:invoiceSaveBack(req,invoice),projectBill:db.chantiers().billing.info(invoice.id), projectBillKinds, reverseVatNotice:REVERSE_VAT_NOTICE,
    lines: decorateLines(formLinesFromDb(lines), true),
    totals: summarize(lines),
    credit: credits.snapshot(invoice,summarize(lines)),
    refundToken: crypto.randomUUID(),
    communication: paymentReference(invoice.number),
    today: todayISO(),
    errors,
  });
}

function missingInvoice(res) {
  return res.status(404).type('text/plain').send('Facture introuvable.');
}

function lockedInvoice(res) {
  return res.status(409).type('text/plain').send('La facture n’est plus modifiable.');
}

app.get('/factures', (req, res) => {
  const filters = [['brouillon', 'Brouillons'], ['validee', 'À encaisser'], ['retard', 'En retard'], ['payee', 'Payées']];
  const filter = filters.some(([key]) => key === req.query.statut) ? req.query.statut : '';
  const { query, matches } = listSearch(req);
  const today = todayISO();
  const invoices = db.listInvoices()
    .filter((invoice) => matches(invoice.number, invoice.quote_number, invoice.client_name, invoice.jobsite_address))
    .map(invoice=>{
      const totals=summarize(db.getInvoiceLines(invoice.id));
      const credit=invoice.number ? credits.snapshot(invoice,totals) : null;
      const settledByCredit=credit?.notes.length>0&&credit.due===0&&invoice.status==='validee';
      return {...invoice, credit, settledByCredit, late:!settledByCredit&&invoiceIsLate(invoice,today),total:totals.tvac};
    })
    .filter(invoice=>!filter||(filter==='retard'?invoice.late:filter==='validee'?invoice.status==='validee'&&!invoice.settledByCredit:invoice.status===filter));
  render(req, res, 'invoices-list', { origin:listReturn('/factures',{statut:filter,q:query}),notice:req.query.reglages==='1'?'Réglages enregistrés.':'',title: 'Factures', invoices, filters, filter, query });
});

app.get('/factures/:id', (req, res) => {
  const invoice = db.getInvoice(Number(req.params.id));
  if (!invoice) return missingInvoice(res);
  if (invoice.status === 'brouillon') {
    return renderInvoiceEdit(req, res, invoice, formLinesFromDb(db.getInvoiceLines(invoice.id)));
  }
  return renderInvoiceDetails(req, res, invoice);
});

app.get('/factures/:id/relancer', (req,res)=>{
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  const invoice=db.getInvoice(Number(req.params.id));
  if(!invoice)return missingInvoice(res);
  const backUrl='/factures/'+invoice.id;
  const credit=credits.snapshot(invoice,summarize(db.getInvoiceLines(invoice.id)));
  if(!invoice.number||!invoiceIsLate(invoice,todayISO())||credit.due<=0)
    return render(req,res.status(409),'invoice-reminder',{title:'Relancer une facture',invoice,backUrl,reminder:null});
  const email=String(invoice.client_email||'').trim();
  const recipient=/^[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}$/iu.test(email)&&email.length<=254 ? email : '';
  const subject='Rappel de paiement : facture '+invoice.number;
  const company=String(db.getSettings().company_name||'').replace(/\s+/gu,' ').trim();
  const body=[
    'Bonjour,','',
    'Sauf erreur de ma part, il reste '+formatMoney(credit.due)+' à régler sur la facture '+invoice.number+
      ', arrivée à échéance le '+formatDate(invoice.due_date)+'.','',
    'La communication du paiement est : '+paymentReference(invoice.number)+'.',
    'Si le paiement a déjà été effectué, merci de ne pas tenir compte de ce rappel.','',
    'Bien à vous,',company,
  ].join('\r\n');
  const compose='mailto:'+encodeURIComponent(recipient).replace('%40','@')+
    '?subject='+encodeURIComponent(subject)+'&body='+encodeURIComponent(body);
  return render(req,res,'invoice-reminder',{title:'Relancer une facture',invoice,backUrl,reminder:{recipient,subject,body,compose,due:credit.due}});
});

app.post('/factures/:id/supprimer', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return missingInvoice(res);
  const projectBill=db.chantiers().billing.info(id);
  if (db.deleteDraftInvoice(id)) return redirect(req, res, projectBill?'/chantiers/'+projectBill.chantier_id+'#facturation-chantier':'/factures');
  if (!db.getInvoice(id)) return missingInvoice(res);
  return res.status(409).type('text/plain').send('Seule une facture en brouillon peut être effacée.');
});

app.post('/factures/:id', (req, res) => {
  const current = db.getInvoice(Number(req.params.id));
  if (!current) return missingInvoice(res);
  if (current.status !== 'brouillon') return lockedInvoice(res);
  const projectBill = db.chantiers().billing.info(current.id);
  if (projectBill && req.get('sec-fetch-site')==='cross-site') return res.sendStatus(403);
  const action = String(req.body.action || 'save');
  const errors = [];
  if (!/^(save|validate|add_(titre|sous_titre|texte|poste|article)|(up|down|delete):[0-9]+)$/.test(action)) {
    return res.status(400).type('text/plain').send('Action inconnue.');
  }
  const invoice = {
    ...current,
    date: String(req.body.date || '').trim(),
    due_date: String(req.body.due_date || '').trim(),
    jobsite_address: cleanText(req.body.jobsite_address),
    default_vat_rate: projectBill?.reverse_vat ? 21 : Number(req.body.default_vat_rate),
    reverseConfirmed: req.body.reverse_confirm === 'oui',
  };
  if (!isValidISODate(invoice.date)) errors.push('Indiquez une date de facture valide.');
  if (!isValidISODate(invoice.due_date)) errors.push('Indiquez une date d’échéance valide.');
  else if (isValidISODate(invoice.date) && invoice.due_date < invoice.date) {
    errors.push('L’échéance ne peut pas précéder la date de facture.');
  }
  if (![6, 21].includes(invoice.default_vat_rate)) errors.push('La TVA par défaut doit être 6 % ou 21 %.');
  if (invoice.jobsite_address.length > 1000) errors.push('L’adresse du chantier est trop longue.');
  if (projectBill && req.body.client_id !== 'snapshot') errors.push('Le client doit rester celui du chantier.');
  if (!projectBill && req.body.client_id !== 'snapshot') {
    const client = clientById(req.body.client_id);
    if (!client) errors.push('Choisissez un client.');
    else Object.assign(invoice, {
      client_id: client.id,
      client_name: client.name,
      client_vat: client.vat_number,
      client_email: client.email,
      client_phone: client.phone,
      client_billing_address: client.billing_address,
    });
  }
  if (!invoice.client_name.trim()) errors.push('Choisissez un client.');
  const formLines = parseFormLines(req.body);
  const actionErrors = applyLineAction(formLines, action, req.body, invoice.default_vat_rate);
  if (projectBill?.reverse_vat) for (const line of formLines) if (line.type==='poste') line.vat='0';
  const { errors: lineErrors, dbLines } = linesToDb(formLines, Boolean(projectBill?.reverse_vat));
  errors.push(...actionErrors, ...lineErrors);
  if (action === 'validate' && !dbLines.some((line) => line.line_type === 'poste')) {
    errors.push('Ajoutez au moins un poste avant de valider la facture.');
  }
  if (errors.length || /^(add_|up:|down:|delete:)/.test(action)) {
    // Réafficher les actions de lignes sans perdre une nouvelle ligne encore vide.
    return renderInvoiceEdit(req, res, invoice, formLines, errors, errors.length ? 400 : 200);
  }
  const final = action === 'validate' ? {
    company: companyForInvoice(db.getSettings()),
    logo: fs.readFileSync(currentLogoPath()),
    projectStamp: typeof req.body.project_stamp==='string' ? req.body.project_stamp : '',
    notice: dbLines.some((line) => line.line_type === 'poste' && line.vat_rate === 6) ? (current.reduced_vat_notice || REDUCED_VAT_NOTICE) : '',
  } : null;
  try {
    const saved=projectBill && final ? db.chantiers().billing.saveFinal(invoice,dbLines,final)
      : db.saveInvoice(invoice.id,invoice,dbLines,final);
    if (!saved) return lockedInvoice(res);
  } catch(e) {
    if (!(e instanceof ProjectBillingError)) throw e;
    return renderInvoiceEdit(req,res,invoice,formLines,[e.message],409);
  }
  if (final) void zoneSync?.kick();
  if(!final){
    const saveBack=invoiceSaveBack(req,current);
    if(saveBack)return redirect(req,res,saveBack);
  }
  return redirect(req, res, `/factures/${invoice.id}${final ? '' : '?ok=1'}`);
});

app.post('/factures/:id/payer', (req, res) => {
  const invoice = db.getInvoice(Number(req.params.id));
  if (!invoice) return missingInvoice(res);
  if (invoice.status !== 'validee') {
    return res.status(409).type('text/plain').send('Seule une facture validée peut être marquée comme payée.');
  }
  const date = String(req.body.paid_on || '').trim();
  if (!isValidISODate(date)) {
    return renderInvoiceDetails(req, res, invoice, ['Indiquez une date de paiement valide.'], 400);
  }
  if (!credits.pay(invoice.id,date)) {
    return renderInvoiceDetails(req,res,invoice,['Aucun paiement à enregistrer, ou date antérieure à la dernière note de crédit.'],409);
  }
  return redirect(req, res, `/factures/${invoice.id}`);
});

function renderCreditForm(req,res,invoice,error='',status=200) {
  const credit=credits.snapshot(invoice,summarize(db.getInvoiceLines(invoice.id)));
  return render(req,res.status(status),'credit-note-form',{
    title:'Créer une note de crédit',invoice,credit,errors:error?[error]:[],
    form:{date:todayISO(),token:crypto.randomUUID(),...req.body},backUrl:'/factures/'+invoice.id,
  });
}

app.get('/factures/:id/note-de-credit',(req,res)=>{
  const invoice=db.getInvoice(Number(req.params.id));
  if(!invoice) return missingInvoice(res);
  if(!invoice.number) return res.status(409).send('La facture doit être validée.');
  return renderCreditForm(req,res,invoice);
});

app.post('/factures/:id/note-de-credit',(req,res)=>{
  const id=Number(req.params.id);
  const invoice=db.getInvoice(id);
  if(!invoice) return missingInvoice(res);
  if(!invoice.number) return res.status(409).send('La facture doit être validée.');
  if(req.body.confirm!=='oui') return renderCreditForm(req,res,invoice,'Confirme la création de la note de crédit.',400);
  const result=credits.create(id,req.body);
  if(result.missing) return missingInvoice(res);
  if(result.error) return renderCreditForm(req,res,invoice,result.error,400);
  return redirect(req,res,`/factures/${id}#notes-de-credit`);
});

app.post('/factures/:id/remboursement',(req,res)=>{
  const id=Number(req.params.id);
  const invoice=db.getInvoice(id);
  if(!invoice?.number) return missingInvoice(res);
  const result=credits.refund(id,req.body);
  if(result.missing) return missingInvoice(res);
  if(result.error) return renderInvoiceDetails(req,res,invoice,[result.error],400);
  return redirect(req,res,`/factures/${id}#notes-de-credit`);
});

app.get('/factures/:id/notes-de-credit/:noteId/pdf',async(req,res,next)=>{
  const invoice=db.getInvoice(Number(req.params.id));
  if(!invoice?.number) return missingInvoice(res);
  const note=credits.note(Number(req.params.noteId),invoice.id);
  if(!note) return res.status(404).send('Note de crédit introuvable.');
  try {
    const pdf=await renderPdf({
      quote:{...invoice,number:note.number,date:note.date}, invoice:true, credit:{...note,original:invoice.number,originalDate:invoice.date},
      lines:[0,6,21].filter(rate=>note['base'+rate]>0).map(rate=>({line_type:'poste',description:rate ? 'Montant crédité à '+rate+' %' : 'Montant crédité en autoliquidation',quantity_milli:1000,unit:'forfait',unit_price_cents:note['base'+rate],vat_rate:rate})),
      settings:JSON.parse(invoice.company_snapshot),logoPath:invoice.logo_snapshot?Buffer.from(invoice.logo_snapshot):null,
    });
    res.set({'Cache-Control':'no-store','Content-Type':'application/pdf','Content-Disposition':`inline; filename="note-de-credit-${note.number}.pdf"`});
    return res.send(pdf);
  } catch(error) { return next(error); }
});

app.get('/factures/:id/pdf', async (req, res, next) => {
  const invoice = db.getInvoice(Number(req.params.id));
  if (!invoice) return missingInvoice(res);
  if (!invoice.number) return res.status(409).type('text/plain').send('Validez la facture avant de créer le PDF.');
  try {
    const pdf = await renderPdf({
      quote: { ...invoice, projectBill:db.chantiers().billing.info(invoice.id) },
      invoice: true,
      lines: db.getInvoiceLines(invoice.id),
      settings: JSON.parse(invoice.company_snapshot),
      logoPath: invoice.logo_snapshot ? Buffer.from(invoice.logo_snapshot) : null,
    });
    res.set('Cache-Control', 'no-store');
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `inline; filename="facture-${invoice.number}.pdf"`);
    res.send(pdf);
  } catch (error) {
    next(error);
  }
});

function profilePhotoMime(buffer) {
  if (buffer?.length > 24 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buffer?.length > 4 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255 &&
      buffer.at(-2) === 255 && buffer.at(-1) === 217) return 'image/jpeg';
  return '';
}

const profileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, parts: 2 } });

app.get('/photo-profil', (req, res, next) => {
  try {
    const buffer = fs.readFileSync(profilePhotoPath);
    const mime = profilePhotoMime(buffer);
    if (!mime) return res.sendStatus(404);
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.type(mime).send(buffer);
  } catch (error) {
    if (error.code === 'ENOENT') return res.sendStatus(404);
    return next(error);
  }
});

app.post('/reglages/photo-profil', (req, res, next) => {
  const json = req.get('accept') === 'application/json';
  profileUpload.single('profile_photo')(req, res, (error) => {
    const buffer = req.file?.buffer;
    if (error || !profilePhotoMime(buffer)) {
      const profileMessage = error?.code === 'LIMIT_FILE_SIZE' ? 'La photo dépasse 2 Mo.' : 'Choisissez une image PNG ou JPEG.';
      if (json) return res.status(400).json({ error: profileMessage });
      return render(req, res.status(400), 'settings', {
        title: 'Profil et société', settingsSection: 'profil', settings: settingsForView(db.getSettings()),
        profileMessage,
      });
    }
    const temp = profilePhotoPath + '.' + crypto.randomBytes(8).toString('hex');
    try {
      fs.writeFileSync(temp, buffer, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, profilePhotoPath);
    } catch (writeError) {
      try { fs.rmSync(temp, { force: true }); } catch (_) { /* ne pas masquer l’erreur d’origine */ }
      return next(writeError);
    }
    if (json) return res.sendStatus(204);
    return redirect(req, res, '/?profil=ok');
  });
});

app.post('/reglages/photo-profil/retirer', (req, res, next) => {
  try { fs.rmSync(profilePhotoPath, { force: true }); } catch (error) { return next(error); }
  return redirect(req, res, '/');
});

function renderSettingsSection(req,res,section,extra={}) {
  return render(req,res,'settings',{
    title:section==='profil'?'Profil et société':'E-mail',
    settingsSection:section,settings:settingsForView(db.getSettings()),saved:req.query.ok==='1',...extra,
  });
}
app.get('/reglages', (req, res) => {
  // Retain links from previously installed clients and bookmarks.
  if(req.query.ok==='test') return redirect(req,res,'/reglages/email?ok=test');
  if(req.query.ok==='1') return redirect(req,res,'/reglages/profil?ok=1');
  return render(req,res,'settings-hub',{title:'Réglages',notice:req.query.modifications==='1'?'Réglages enregistrés.':''});
});
app.get('/reglages/profil',(req,res)=>renderSettingsSection(req,res,'profil'));
app.get('/reglages/email',(req,res)=>renderSettingsSection(req,res,'email',{
  notice:req.query.ok==='test'?`Message de test envoyé à ${db.getSettings().smtp_user}.`:'',
}));
function invoiceSettingsPage(req,res,extra={}) {
  const fromInvoices=req.query.depuis==='factures';
  const origin=fromInvoices?safeSaveReturn(req.query.retour,['/factures']):'';
  return render(req,res,'settings-invoices',{
    title:'Réglages des factures',days:invoiceSettings().getDueDays(),saved:req.query.ok==='1',
    backUrl:fromInvoices?origin||'/factures':'/reglages',originQuery:fromInvoices?'?depuis=factures'+(origin?'&retour='+encodeURIComponent(origin):''):'',...extra,
  });
}
app.get('/reglages/factures',(req,res)=>invoiceSettingsPage(req,res));
app.post('/reglages/factures',(req,res)=>{
  const raw=typeof req.body.invoice_due_days==='string'?req.body.invoice_due_days.trim():'';
  if(!/^\d{1,3}$/.test(raw)||Number(raw)>365) return invoiceSettingsPage(req,res.status(400),{
    days:raw,saved:false,errors:['Indique un délai entre 0 et 365 jours.'],
  });
  invoiceSettings().setDueDays(Number(raw));
  if(req.query.depuis!=='factures')return redirect(req,res,'/reglages?modifications=1');
  const origin=safeSaveReturn(req.query.retour,['/factures'])||'/factures';
  return redirect(req,res,origin+(origin.includes('?')?'&':'?')+'reglages=1');
});

app.post('/reglages', uploadLogo, (req, res) => {
  const current = db.getSettings();
  const settings = {
    company_name: cleanText(req.body.company_name),
    street: cleanText(req.body.street),
    postal_code: cleanText(req.body.postal_code),
    city: cleanText(req.body.city),
    country: cleanText(req.body.country),
    vat_number: cleanText(req.body.vat_number),
    phone: cleanText(req.body.phone),
    email: cleanText(req.body.email),
    iban: cleanText(req.body.iban),
    logo_path: current.logo_path || '',
    smtp_user: current.smtp_user,
    smtp_password: current.smtp_password,
    smtp_from_name: current.smtp_from_name,
  };
  const errors = [];
  if (!settings.company_name) errors.push('La raison sociale est obligatoire.');
  if (settings.company_name.length > 200) errors.push('La raison sociale est trop longue.');
  if (settings.iban.length > 42) errors.push('L’IBAN est trop long.');
  if (req.uploadError) errors.push(req.uploadError);
  if (errors.length) {
    return renderSettingsSection(req,res.status(400),'profil',{settings:settingsForView(settings,current),errors});
  }
  if (req.body.remove_logo === '1') {
    removeUploadedLogos();
    settings.logo_path = '';
  } else if (req.file) {
    const keep = req.file.filename;
    for (const name of ['logo.jpg', 'logo.png']) {
      if (name !== keep) {
        const file = path.join(dataDir, 'uploads', name);
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
    }
    settings.logo_path = `uploads/${keep}`;
  }
  db.updateSettings(settings);
  redirect(req, res, '/reglages?modifications=1');
});

function settingsForView(settings, passwordSource) {
  const source = passwordSource || settings;
  return {
    company_name: settings.company_name || '',
    street: settings.street || '',
    postal_code: settings.postal_code || '',
    city: settings.city || '',
    country: settings.country || '',
    vat_number: settings.vat_number || '',
    phone: settings.phone || '',
    email: settings.email || '',
    iban: settings.iban || '',
    logo_path: settings.logo_path || '',
    smtp_user: settings.smtp_user || 'alexfinitions@gmail.com',
    smtp_from_name: settings.smtp_from_name || 'Alex Finitions',
    smtpPasswordSet: Boolean(source.smtp_password),
  };
}

function appPassword(value) {
  return String(value || '').replace(/\s/g, '').trim();
}

function emailList(value) {
  return String(value || '').split(/[;,]/).map((part) => part.trim()).filter(Boolean);
}

function defaultQuoteMail(quote) {
  const name = quote.client_name || '';
  return {
    to: quote.client_email || '',
    cc: '',
    subject: `Devis N° ${quote.number} – Alex Finitions`,
    message: `Bonjour ${name},\n\nVeuillez trouver en pièce jointe notre devis N° ${quote.number}.\n\nN'hésitez pas à nous contacter pour toute question.\n\nBien cordialement,\nAlexandre Gafanhão\nAlex Finitions SRL`,
  };
}

function mailErrorText(code) {
  if (code === 'auth') return "Mot de passe d'application Gmail refusé.";
  if (code === 'failed') return "L'envoi a échoué. Réessayez dans un instant.";
  return '';
}

app.post('/reglages/email', async (req, res) => {
  const current = db.getSettings();
  const smtpUser = cleanText(req.body.smtp_user);
  const smtpFromName = cleanText(req.body.smtp_from_name) || 'Alex Finitions';
  const typedPassword = appPassword(req.body.smtp_password);
  const smtpPassword = typedPassword || current.smtp_password || '';
  const errors = [];
  if (!isEmail(smtpUser)) errors.push('Indiquez une adresse Gmail valide.');
  if (smtpFromName.length > 120) errors.push('Le nom d’expéditeur est trop long.');
  const draft = {
    ...current,
    smtp_user: smtpUser,
    smtp_from_name: smtpFromName,
    smtp_password: smtpPassword,
  };
  if (errors.length) {
    return renderSettingsSection(req,res.status(400),'email',{settings:settingsForView(draft,{smtp_password:smtpPassword}),errors});
  }
  db.updateSettings(draft);
  if (req.body.action !== 'test') return redirect(req, res, '/reglages?modifications=1');
  try {
    await sendMessage(db.getSettings(), {
      to: smtpUser,
      subject: 'Test — Alex Finitions',
      text: 'Ceci est un message de test envoyé depuis Alex Finitions.',
    });
  } catch (error) {
    const code = describeMailError(error);
    return renderSettingsSection(req,res.status(400),'email',{
      errors: code === 'no-password' ? [] : [mailErrorText(code)], mailError:code,
    });
  }
  return redirect(req, res, '/reglages/email?ok=test');
});

app.get('/devis/:id/envoyer', (req, res) => {
  const quote = db.getQuote(Number(req.params.id));
  if (!quote) return res.status(404).type('text/plain').send('Devis introuvable.');
  render(req, res, 'quote-send', {
    title: `Envoyer le devis ${quote.number}`,
    quote,
    mail: defaultQuoteMail(quote),
    terms: quoteTerms.current(),
    copyTo: db.getSettings().smtp_user || '',
    mailError: '',
  });
});

app.post('/devis/:id/envoyer', async (req, res) => {
  const quote = db.getQuote(Number(req.params.id));
  if (!quote) return res.status(404).type('text/plain').send('Devis introuvable.');
  const mail = {
    to: cleanText(req.body.to),
    cc: cleanText(req.body.cc),
    subject: cleanText(req.body.subject),
    message: cleanText(req.body.message),
  };
  const errors = [];
  const recipients = emailList(mail.to);
  const copies = emailList(mail.cc);
  if (!recipients.length) errors.push('Indiquez le destinataire.');
  else if (recipients.some((address) => !isEmail(address))) errors.push('L’adresse du destinataire n’est pas valide.');
  if (copies.some((address) => !isEmail(address))) errors.push('L’adresse en copie n’est pas valide.');
  if (!mail.subject) errors.push('L’objet est obligatoire.');
  if (mail.subject.length > 200) errors.push('L’objet est trop long.');
  if (!mail.message) errors.push('Le message est obligatoire.');
  if (mail.message.length > 5000) errors.push('Le message est trop long.');
  const settings = db.getSettings();
  const terms = quoteTerms.current();
  const fail = (status, mailError) => render(req, res.status(status), 'quote-send', {
    title: `Envoyer le devis ${quote.number}`,
    quote,
    mail,
    terms,
    copyTo: settings.smtp_user || '',
    errors,
    mailError,
  });
  if ((terms?.version || '') !== (req.body.terms_version || '')) {
    errors.push('Les conditions générales ont changé. Vérifie le PDF joint avant de renvoyer.');
    return fail(409, '');
  }
  if (errors.length) return fail(400, '');
  if (!settings.smtp_password) return fail(400, 'no-password');
  try {
    const pdf = await renderPdf({
      quote,
      lines: db.getLines(quote.id),
      settings,
      logoPath: currentLogoPath(),
    });
    await sendMessage(settings, {
      to: recipients.join(', '),
      cc: copies.join(', '),
      bcc: quoteBcc(settings, recipients),
      subject: mail.subject,
      text: mail.message,
      attachments: [{
        filename: `devis-${quote.number}.pdf`,
        content: pdf,
        contentType: 'application/pdf',
      }, ...(terms ? [terms.attachment] : [])],
    });
  } catch (error) {
    const code = describeMailError(error);
    if (code === 'no-password') return fail(400, 'no-password');
    errors.push(mailErrorText(code));
    return fail(400, code);
  }
  const sentAt = new Date().toISOString();
  db.markQuoteSent(quote.id, sentAt, recipients.join(', '));
  return redirect(req, res, `/devis/${quote.id}?envoye=${encodeURIComponent(recipients.join(', '))}`);
});

function removeUploadedLogos() {
  for (const name of ['logo.jpg', 'logo.png']) {
    const file = path.join(dataDir, 'uploads', name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

app.use((req, res) => {
  res.status(404);
  if (req.accepts('html')) return render(req, res, 'not-found', { title: 'Introuvable' });
  return res.type('text/plain').send('Page introuvable.');
});

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).type('text/plain').send('Erreur interne.');
});

if (require.main === module) {
  const server = app.listen(port, host, () => {
    console.log(`Batibot — http://${host}:${port}`);
    console.log(`Données : ${dataDir}`);
    if (ingressMode) console.log('Mode Home Assistant (ingress) : pas de mot de passe sur le port 4789.');
  });
  const directServer = startDirectAccess();
  zoneSync?.start();
  peppolSync.start();
  if (peppolConfig().credentials) peppolMail.start();

  function shutdown() {
    zoneSync?.stop();
    peppolMail.stop();
    peppolSync.stop();
    let pending = 1 + (directServer ? 1 : 0);
    const done = () => {
      pending -= 1;
      if (pending > 0) return;
      db.closeDatabase();
      process.exit(0);
    };
    server.close(done);
    if (directServer) directServer.close(done);
    setTimeout(() => process.exit(0), 2000).unref();
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { app, directHandler, startDirectAccess };
