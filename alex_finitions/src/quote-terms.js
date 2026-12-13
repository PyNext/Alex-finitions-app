'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const PDFDocument = require('pdfkit');

const maxSize = 5 * 1024 * 1024;
const maxText = 16000;
const filename = 'conditions-generales.pdf';
const font = require.resolve('@fontsource/montserrat/files/montserrat-latin-400-normal.woff');
const bold = require.resolve('@fontsource/montserrat/files/montserrat-latin-700-normal.woff');

function makePdf(text) {
  return new Promise((resolve,reject)=>{
    const doc=new PDFDocument({size:'A4',margin:52,info:{Title:'Conditions générales'}});
    const chunks=[];
    doc.on('data',c=>chunks.push(c)).on('end',()=>resolve(Buffer.concat(chunks))).on('error',reject);
    doc.font(bold).fontSize(18).text('Conditions générales').moveDown();
    doc.font(font).fontSize(10).text(text,{lineGap:3});
    doc.end();
  });
}

const {safeSaveReturn}=require('./save-return');

function installQuoteTerms(app, { dataDir, render, redirect }) {
  const file=path.join(dataDir,'quote-general-conditions.json');
  const previousFile=path.join(dataDir,'quote-general-conditions.pdf');
  const route='/devis/reglages';
  const single=multer({storage:multer.memoryStorage(),limits:{fileSize:maxSize,files:1,parts:2}}).single('terms');
  const settingsOrigin=req=>req.query.depuis==='reglages';
  const fromList=req=>safeSaveReturn(req.query.retour,['/devis']);
  const originQuery=req=>settingsOrigin(req)?'?depuis=reglages':fromList(req)?'?retour='+encodeURIComponent(fromList(req)):'';
  function optional(p,encoding) {
    try {return fs.readFileSync(p,encoding);}
    catch(error) {if(error.code==='ENOENT') return null;throw error;}
  }
  function current() {
    const saved=optional(file,'utf8');
    const record=saved===null?null:JSON.parse(saved);
    const content=record?Buffer.from(record.pdf,'base64'):optional(previousFile);
    if(!content) return null;
    return {
      mode:record?.mode||'pdf',
      text:record?.text||'',
      version:crypto.createHash('sha256').update(content).digest('hex'),
      attachment:{filename, content, contentType:'application/pdf'},
    };
  }
  function persist(mode,content,text='') {
    const temp=file+'.'+crypto.randomUUID()+'.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify({mode,text,pdf:content.toString('base64')}),{mode:0o600,flag:'wx'});
      fs.renameSync(temp,file);
    } catch (error) {
      try {fs.unlinkSync(temp);} catch {}
      throw error;
    }
  }
  function page(req,res,errors=[],inputText=null) {
    return render(req,res,'quote-settings',{
      title:'Réglages des devis',terms:current(),errors, inputText,
      backUrl:settingsOrigin(req)?'/reglages':fromList(req)||'/devis',originQuery:originQuery(req),saved:req.query.ok==='1'&&!errors.length,
    });
  }
  const done=(req,res)=>{
    if(settingsOrigin(req))return redirect(req,res,'/reglages?modifications=1');
    const target=fromList(req)||'/devis';
    return redirect(req,res,target+(target.includes('?')?'&':'?')+'reglages=1');
  };
  app.get(route,(req,res)=>page(req,res));
  app.get(route+'/conditions.pdf',(req,res)=>{
    const selected=current();
    if(!selected) return res.status(404).type('text').send('Aucune condition générale configurée.');
    if(req.query.version && req.query.version!==selected.version) return res.status(409).type('text').send('Le fichier a changé. Recharge les réglages du devis.');
    return res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
      .attachment(filename).type('application/pdf').send(selected.attachment.content);
  });
  app.post(route,(req,res,next)=>{
    single(req,res,error=>{
      if(error) {
        return page(req,res.status(400),[error.code==='LIMIT_FILE_SIZE'?'Le PDF dépasse 5 Mo.':'Choisis un seul fichier PDF.']);
      }
      const pdf=req.file?.buffer;
      if(!pdf||req.file.mimetype!=='application/pdf'||!/^%PDF-[12]\.\d/.test(pdf.subarray(0,8).toString('ascii'))
        || !/%%EOF\s*$/.test(pdf.subarray(-2048).toString('latin1'))) {
        return page(req,res.status(400),['Choisis un fichier PDF valide.']);
      }
      try {persist('pdf',pdf);} catch(e) {return next(e);}
      return done(req,res);
    });
  });
  app.post(route+'/texte',async(req,res,next)=>{
    const text=typeof req.body.terms_text==='string'?req.body.terms_text.replace(/\r\n?/g,'\n').trim():'';
    if(!text||text.length>maxText||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
      return page(req,res.status(400),['Saisis un texte de 16 000 caractères maximum.'],text.slice(0,maxText+1));
    }
    try {persist('text',await makePdf(text),text);} catch(e) {return next(e);}
    return done(req,res);
  });
  return {current};
}
module.exports={installQuoteTerms};
