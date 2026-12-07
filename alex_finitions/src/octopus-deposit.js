'use strict';

const {createHash,randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const multer=require('multer');

const PATH='/achats-hors-peppol/deposer';
const API='https://service.inaras.be/octopus-file-import-api/v1';
const MAX=8*1024*1024;
const form=multer({storage:multer.memoryStorage(),limits:{fileSize:MAX,files:1,fields:1,fieldSize:12,parts:3}})
  .single('facture');

function depositStore(dbPath) {
  function using(fn) {
    const db=new DatabaseSync(dbPath);
    try { db.exec('PRAGMA busy_timeout=1000'); return fn(db); }
    finally { db.close(); }
  }
  using(db=>db.exec(`CREATE TABLE IF NOT EXISTS octopus_pdf_deposits (
    buyer TEXT NOT NULL, dossier INTEGER NOT NULL, digest TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','accepted','unknown')),
    receipt TEXT UNIQUE,
    PRIMARY KEY(buyer,dossier,digest)
  )`));
  return {
    reserve(buyer,dossier,digest) {
      return using(db=>{
        const writes=db.prepare("INSERT OR IGNORE INTO octopus_pdf_deposits (buyer,dossier,digest,state) VALUES (?,?,?,'pending')").run(buyer,dossier,digest);
        if(writes.changes===1) return 'new';
        return db.prepare('SELECT state FROM octopus_pdf_deposits WHERE buyer=? AND dossier=? AND digest=?')
          .get(buyer,dossier,digest)?.state || 'pending';
      });
    },
    state(buyer,dossier,digest) {
      return using(db=>db.prepare('SELECT state FROM octopus_pdf_deposits WHERE buyer=? AND dossier=? AND digest=?').get(buyer,dossier,digest)?.state);
    },
    confirmed(buyer,dossier,receipt) {
      return using(db=>Boolean(db.prepare("SELECT 1 FROM octopus_pdf_deposits WHERE buyer=? AND dossier=? AND receipt=? AND state='accepted'").get(buyer,dossier,receipt)));
    },
    finish(buyer,dossier,digest,state,receipt=null) {
      return using(db=>state==='rejected'
        ? db.prepare("DELETE FROM octopus_pdf_deposits WHERE buyer=? AND dossier=? AND digest=? AND state='pending'").run(buyer,dossier,digest)
        : db.prepare("UPDATE octopus_pdf_deposits SET state=?,receipt=? WHERE buyer=? AND dossier=? AND digest=? AND state='pending'").run(state,receipt,buyer,dossier,digest));
    },
  };
}

function validPdf(f) {
  return f?.buffer.length>12 && f.buffer.length<=MAX && /\.pdf$/i.test(f.originalname)
    && f.buffer.subarray(0,5).toString('ascii')==='%PDF-'
    && /%%EOF[\x00\x09-\x0d\x20]*$/.test(f.buffer.subarray(-1024).toString('latin1'));
}
function safeFileName(name,digest) {
  const clean=name.slice(0,-4).normalize('NFKD').replace(/\p{M}/gu,'').replace(/[^a-zA-Z0-9_-]+/g,'-')
    .replace(/^[-_]+|[-_]+$/g,'').slice(0,100);
  return (clean||'Facture')+'-'+digest.slice(0,10)+'.pdf';
}
function sameOrigin(req) {
  const site=req.get('sec-fetch-site');
  if(site==='cross-site') return false;
  if(site==='same-origin') return true;
  try {return new URL(req.get('origin')).host===req.get('host');} catch{return false;}
}
function apiRequest(fetchImpl,route,headers,body) {
  return fetchImpl(API+route,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{Accept:'application/json',...(body&&{'Content-Type':'application/json'}),...headers},
    ...(body&&{body:JSON.stringify(body)})});
}
async function authorizedToken({fetchImpl,clientId,user,password,dossier}) {
  const auth=await apiRequest(fetchImpl,'/authentication',{softwareHouseUuid:clientId},{user,password});
  if(!auth.ok) {await auth.body?.cancel(); return null;}
  const token=(await auth.json())?.token;
  if(typeof token!=='string'||!token) return null;
  const opened=await apiRequest(fetchImpl,'/authentication/connect?dossierId='+dossier,{Token:token});
  if(!opened.ok) {await opened.body?.cancel(); return null;}
  const json=await opened.json(), dossierToken=json?.Dossiertoken??json?.dossierToken;
  return typeof dossierToken==='string' && dossierToken ? dossierToken : null;
}

function installOctopusDeposit(app,{dbPath,config,purchaseStore,enabled,render,redirect,fetchImpl=fetch}) {
  const store=depositStore(dbPath);
  const target=()=>{
    if(!enabled()) return null;
    const {company,credentials}=config();
    const dossier=company&&credentials&&purchaseStore.sync(company)?.dossier;
    return Number.isSafeInteger(dossier)&&dossier>0 ? {company,credentials,dossier} : null;
  };
  function page(req,res,{status=200,error='',sent=false}={}) {
    res.set('Cache-Control','no-store');
    return render(req,res.status(status),'octopus-deposit',{title:'Déposer une facture fournisseur',ready:Boolean(target()),error,sent});
  }
  app.get(PATH,(req,res)=>{
    const dest=target(), receipt=req.query.depot;
    const sent=Boolean(dest && typeof receipt==='string' && /^[a-f0-9-]{36}$/.test(receipt) && store.confirmed(dest.company,dest.dossier,receipt));
    return page(req,res,{sent});
  });
  async function submit(req,res,{reply=(result)=>page(req,res,result),success=(receipt)=>redirect(req,res,PATH+'?depot='+receipt)}={}) {
    const destination=target();
    if(!destination) return reply({status:409,error:'Le dépôt Octopus n’est pas activé ou le dossier n’est pas relié.'});
    if(req.body?.confirmer!=='oui'||!validPdf(req.file)) return reply({status:400,error:'Choisis le PDF original (8 Mo maximum) et confirme le dépôt.'});
    const {company,credentials,dossier}=destination;
    const bytes=req.file.buffer, digest=createHash('sha256').update(bytes).digest('hex');
    const reservation=store.reserve(company,dossier,digest);
    if(reservation!=='new') return reply({status:409,error:reservation==='accepted'
      ?'Ce PDF a déjà été déposé via Batibot. Aucun nouvel envoi.'
      :'Un dépôt de ce PDF est en cours ou n’a pas pu être confirmé. Vérifie la boîte d’import Octopus avant toute nouvelle tentative.'});
    const finish=(state,receipt)=>store.finish(company,dossier,digest,state,receipt);
    let dossierToken;
    try { dossierToken=await authorizedToken({fetchImpl,...credentials,dossier}); }
    catch { /* No document has been transmitted yet. */ }
    if(!dossierToken) {
      finish('rejected');
      return reply({status:502,error:'Octopus n’a pas ouvert le dossier pour le dépôt. Aucun PDF transmis.'});
    }
    let status;
    try {
      const response=await apiRequest(fetchImpl,'/dossiers/'+dossier+'/files/imports/withtoken',{dossierToken},
        {fileName:safeFileName(req.file.originalname,digest),fileData:bytes.toString('base64')});
      status=response.status;
      if(response.body) await response.body.cancel().catch(()=>{});
    } catch { /* A missing answer is not proof that the file did not arrive. */ }
    if(status===204) {
      const receipt=randomUUID();
      finish('accepted',receipt);
      return success(receipt);
    }
    if([400,401,403].includes(status)) {
      finish('rejected');
      return reply({status:502,error:'Octopus a refusé le dépôt. Le droit d’importer des pièces dans ce dossier est à vérifier.'});
    }
    finish('unknown');
    return reply({status:502,error:'Octopus n’a pas confirmé le dépôt. Vérifie sa boîte d’import : Batibot ne renverra pas ce PDF automatiquement.'});
  }
  app.post(PATH,(req,res,next)=>{
    if(!sameOrigin(req)) return res.sendStatus(403);
    if(!target()) return page(req,res,{status:409,error:'Le dépôt Octopus n’est pas activé ou le dossier n’est pas relié.'});
    return form(req,res,err=>{
      if(err) return page(req,res,{status:400,error:'Choisis un seul PDF de 8 Mo maximum.'});
      return submit(req,res).catch(next);
    });
  });
  function status(document) {
    const dest=target();
    if(!dest||document?.mime!=='application/pdf') return '';
    const file={buffer:Buffer.from(document.document),originalname:'Justificatif.pdf'};
    if(!validPdf(file)) return '';
    return store.state(dest.company,dest.dossier,createHash('sha256').update(file.buffer).digest('hex')) || 'ready';
  }
  async function submitStored(req,res,document,id,handlers) {
    if(!sameOrigin(req)) return res.sendStatus(403);
    if(document?.mime!=='application/pdf') return handlers.reply({status:400,error:'Aucun PDF enregistré pour ce remboursement.'});
    req.file={buffer:Buffer.from(document.document),originalname:'Note-de-credit-banque-'+id+'.pdf'};
    return submit(req,res,handlers);
  }
  return {status,submitStored};
}
module.exports={installOctopusDeposit};
