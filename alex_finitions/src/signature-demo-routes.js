'use strict';

const PDFDocument=require('pdfkit');
const ejs=require('ejs');
const path=require('node:path');
const {consent}=require('./signature-demo-store');
const {formatMoney,formatBrusselsDate}=require('./format');
const sampleLines=[
  {line_type:'poste',description:'Préparation et protection',quantity_milli:1000,unit_price_cents:200000,vat_rate:21},
  {line_type:'poste',description:'Travaux et finitions du chantier fictif',quantity_milli:1000,unit_price_cents:800000,vat_rate:21},
];
const demoPath='/signature-essai';
const publicPath='/devis-essai';
const font=require.resolve('@fontsource/montserrat/files/montserrat-latin-400-normal.woff');
const pdfEngine=path.join(path.dirname(require.resolve('pdfjs-dist/package.json')),'build');
const pdfAssetPath='/devis-essai-lecteur';
const cents=x=>formatMoney(x);
function pdf(title,body,extraPage=null) {
  return new Promise((resolve,reject)=>{
    const chunks=[],doc=new PDFDocument({size:'A4',margin:48});
    doc.on('data',x=>chunks.push(x)).on('end',()=>resolve(Buffer.concat(chunks))).on('error',reject);
    doc.font(font).fontSize(18).text(title).moveDown().fontSize(11).text('TEST — sans engagement').moveDown().text(body,{lineGap:4});
    if(extraPage)doc.addPage().font(font).fontSize(17).text(extraPage.title).moveDown().fontSize(11).text(extraPage.body,{lineGap:4});
    doc.end();
  });
}
function safeOrigin(input) {
  try {
    const u=new URL(String(input||''));
    return u.protocol==='https:' && u.pathname==='/' && !u.username && !u.password && !u.search && !u.hash ? u.origin:'';
  }catch{return '';}
}
function publicHeaders(res) {
  res.set({
    'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'X-Robots-Tag':'noindex, nofollow, noarchive',
    'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; font-src 'self' blob: data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
}
function registerPublicSignatureDemo(app,{store}) {
  // Expose only the two immutable library files, never a package tree or customer data.
  for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']){
    app.get(pdfAssetPath+'/'+name,(req,res)=>res.set('X-Content-Type-Options','nosniff')
      .type('application/javascript').sendFile(path.join(pdfEngine,name)));
  }

  function valid(req,res,next) {
    publicHeaders(res);
    const offer=store().lookup(req.params.token);
    if(!offer)return res.status(404).type('text').send('Lien d’essai invalide ou expiré.');
    req.demoOffer=offer;
    return next();
  }
  app.get(publicPath+'/:token',valid,async(req,res,next)=>{
    const o=req.demoOffer;
    const prefix=(req.basePath||'')+publicPath+'/'+req.params.token;
    try {
      const html=await ejs.renderFile(path.join(__dirname,'../views/signature-demo-client.ejs'),{
        prefix,base:req.basePath||'',enginePath:(req.basePath||'')+pdfAssetPath,o,consent,cents,signed:o.signed_ms!==null,
        failed:req.query.erreur==='1',
      });
      return res.type('html').send(html);
    }catch(error){return next(error);}
  });
  app.get(publicPath+'/:token/:part.pdf',valid,async(req,res,next)=>{
    const o=req.demoOffer, part=req.params.part;
    if(part==='devis'||part==='conditions') {
      return res.type('application/pdf').send(Buffer.from(part==='devis'?o.quote:o.terms));
    }
    if(part!=='attestation'||o.signed_ms===null)return res.sendStatus(404);
    try {
      const receipt=await pdf('Confirmation de signature de test',[
        'Nom saisi : '+o.signatory,
        'Validation : '+formatBrusselsDate(new Date(o.signed_ms).toISOString()),
        consent,'Total : '+cents(o.total_cents),
        'Empreinte du devis : '+o.quote_hash,
        'Empreinte des conditions générales : '+o.terms_hash,
      ].join('\n\n'));
      return res.attachment('preuve-acceptation-essai.pdf').type('application/pdf').send(receipt);
    }catch(error){return next(error);}
  });
  app.post(publicPath+'/:token',valid,(req,res)=>{
    const result=store().sign(req.params.token,req.body||{});
    const prefix=(req.basePath||'')+publicPath+'/'+req.params.token;
    if(result.status===204||result.status===409)return res.redirect(303,prefix);
    if(result.status===400)return res.redirect(303,prefix+'?erreur=1');
    return res.sendStatus(result.status);
  });
}
function registerSignatureDemo(app,{store,render,origin,redirect}) {
  const validId=value=>/^[1-9]\d{0,14}$/.test(value)?Number(value):0;
  app.get(demoPath,(req,res)=>render(req,res,'signature-demo-owner',{
    title:'Essai de signature',demoLink:'',isExternal:false,previewMail:'',
  }));
  app.post(demoPath,async(req,res,next)=>{
    if(store().countActive()>=30)return res.status(429).type('text').send('Limite d’essais atteinte. Réessaie après l’expiration d’un lien.');
    try{
      const quote=await pdf('Devis fictif · Rénovation d’un bureau',
        sampleLines.map((l)=>l.description+' : '+cents(l.unit_price_cents)+' HTVA').join('\n')
        +'\n\nTotal : 12 100,00 € TVAC.',{
          title:'Conditions de paiement · Devis d’essai',
          body:'Acompte indicatif : 3 630,00 €. Aucune somme à payer pour cet essai. Les conditions générales fictives sont accessibles séparément avant la validation.',
        });
      const terms=await pdf('Conditions générales fictives',
        'Ce document sert uniquement à tester la lecture et la signature dans Batibot. Il ne crée aucun engagement, aucun paiement dû et ne réserve aucune date de chantier.');
      const {token}=store().create({lines:sampleLines,quote,terms,eligible:true,expiresMs:Date.now()+86400000});
      const configured=safeOrigin(origin());
      const base=configured ? configured : (req.basePath||'');
      const demoLink=base+publicPath+'/'+token;
      return render(req,res,'signature-demo-owner',{
        title:'Essai de signature',demoLink,isExternal:Boolean(configured),
        previewMail:'Bonjour,\n\nVoici le devis fictif pour l’essai.\nVoir et signer le devis : '+demoLink+'\n\nCe test ne crée aucun engagement.',
      });
    }catch(error){return next(error);}
  });
  app.get('/a-faire/acompte-essai/:id',(req,res)=>{
    store().tick();
    const item=store().reminder(validId(req.params.id));
    if(!item)return res.status(404).type('text').send('Brouillon d’essai introuvable.');
    return render(req,res,'signature-demo-deposit',{title:'Brouillon d’acompte (essai)',item});
  });
  app.post('/a-faire/acompte-essai/:id/terminer',(req,res)=>{
    if(!store().complete(validId(req.params.id)))return res.sendStatus(404);
    return redirect(req,res,'/a-faire');
  });
}
module.exports={registerPublicSignatureDemo,registerSignatureDemo,safeOrigin};
