'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {generateKeyPairSync,verify}=require('node:crypto');
const express=require('express');
const ejs=require('ejs');
const path=require('node:path');
const {installDriveImportFolder}=require('../src/drive-import-folder');

test('Dossier Drive dédié : lecture interne, droits vérifiés et fichiers hors dossier refusés',async t=>{
  const folder='folder-fictif', email='import@batibot-test.iam.gserviceaccount.com';
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const csv='Date;Montant\n07/12;12,00\n';
  const example={id:'fichier-csv',name:'Test.csv',parents:[folder],size:String(Buffer.byteLength(csv)),mimeType:'text/csv',trashed:false,capabilities:{canDownload:true}};
  const out={...example,id:'fichier-hors-dossier',parents:['other-folder']};
  const sheet={...example,id:'fichier-sheet',name:'Faux.csv',mimeType:'application/vnd.google-apps.spreadsheet'};
  const noDownload={...example,id:'fichier-sans-droit',capabilities:{canDownload:false}};
  const app=express(), calls=[];
  const cfg={drive_import_folder:folder,drive_import_credentials:JSON.stringify({type:'service_account',client_email:email,private_key:privateKey.export({format:'pem',type:'pkcs8'})})};
  assert.equal(installDriveImportFolder(app,{options:cfg,authorized:req=>req.get('x-test-session')==='session-test',
    fetchImpl:async(url,params)=>{
      calls.push(url);
      const u=new URL(url);
      assert.equal(params.redirect,'error');
      if(u.hostname==='oauth2.googleapis.com'){
        assert.equal(u.pathname,'/token');
        const assertion=params.body.get('assertion'),[h,p,s]=assertion.split('.');
        assert.equal(JSON.parse(Buffer.from(h,'base64url')).alg,'RS256');
        assert.equal(verify('RSA-SHA256',Buffer.from(h+'.'+p),publicKey,Buffer.from(s,'base64url')),true);
        const info=JSON.parse(Buffer.from(p,'base64url'));
        assert.equal(info.iss,email);assert.equal(info.sub,undefined);assert.equal(info.scope,'https://www.googleapis.com/auth/drive.readonly');
        return Response.json({access_token:'token-fictif',expires_in:3600});
      }
      assert.equal(u.origin,'https://www.googleapis.com');
      assert.equal(params.method,undefined);
      assert.equal(params.headers.Authorization,'Bearer token-fictif');
      if(u.pathname==='/drive/v3/files'){
        assert.match(u.searchParams.get('q'),/^'folder-fictif' in parents and trashed = false/);
        return Response.json({files:[example,out,sheet,noDownload]});
      }
      if(u.pathname.endsWith('/'+out.id))return Response.json(out);
      assert.equal(u.pathname,'/drive/v3/files/'+example.id);
      if(u.searchParams.get('alt')==='media')return new Response(csv);
      return Response.json(example);
    }}),true);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/drive-imports/';
  const get=(p,headers={})=>fetch(base+p,{headers:{'x-test-session':'session-test',...headers}});
  assert.equal((await fetch(base+'csv')).status,404);
  assert.equal((await get('csv',{'sec-fetch-site':'cross-site'})).status,404);
  assert.equal(calls.length,0);
  assert.deepEqual(await(await get('csv')).json(),{files:[{id:example.id,name:example.name,size:Number(example.size)}],more:false});
  assert.equal((await get('csv/'+out.id+'?file=1')).status,404);
  assert.equal(calls.filter(x=>x.includes('alt=media')).length,0);
  const received=await get('csv/'+example.id+'?file=1');
  assert.match(received.headers.get('cache-control'),/no-store/);
  assert.equal(received.headers.get('content-disposition'),'attachment');
  assert.equal(await received.text(),csv);
  assert.equal((await get('receipt/'+example.id+'?file=1')).status,404);
  assert.equal(calls.filter(x=>x.includes('oauth2.')).length,1);
  const view=await ejs.renderFile(path.join(__dirname,'../views/partials/drive-file.ejs'),{driveFolder:'csv',drivePicker:{key:'test'},base:'/app',maxBytes:1048576});
  assert.match(view,/data-drive-import-folder[^>]*data-route="\/app\/drive-imports\/csv"/);
  assert.doesNotMatch(view,/data-key|drive-file\.js|type="submit"/);
});
