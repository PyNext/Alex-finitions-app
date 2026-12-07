'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ejs=require('ejs');

const source=fs.readFileSync(path.join(__dirname,'../public/drive-file.js'),'utf8');
const max=2*1024*1024;

async function harness({size='40',mime='application/pdf',authError=false,cancel=false}={}) {
  const events={}, calls=[], auth=[], scripts=[];
  const fileInput={files:[],addEventListener:(name,fn)=>{events[name]=fn;},dispatchEvent:event=>events[event.type]?.(event)};
  const form={querySelector:()=>fileInput,submit:()=>assert.fail('automatic submission'),requestSubmit:()=>assert.fail('automatic submission')};
  const status={textContent:''};
  const button={dataset:{max:String(max),client:'client.apps.googleusercontent.com',key:'test-key',app:'12345'},
    // The immediate parent holds only the button; status is beside it in the widget.
    parentElement:{querySelector:()=>null},closest:selector=>{
      assert.equal(selector,'[data-drive-field]');
      return {querySelector:s=>s==='[data-drive-status]'?status:null};
    },form,disabled:false,
    addEventListener:(name,fn)=>{if(name==='click')events.click=fn;}};
  let callback;
  class PickerBuilder {
    addView() {return this;}
    setAppId() {return this;}
    setDeveloperKey() {return this;}
    setOrigin(origin) {assert.equal(origin,'https://test.example');return this;}
    setOAuthToken() {return this;}
    setCallback(fn) {callback=fn;return this;}
    build() {return {setVisible(){}};}
  }
  class DocsView {
    setIncludeFolders() {return this;}
    setSelectFolderEnabled() {return this;}
    setMimeTypes(m) { assert.equal(m,'application/pdf');return this;}
  }
  const google={
    accounts:{oauth2:{initTokenClient:config=>{
      auth.push(config);
      return {requestAccessToken:()=>config.callback(authError?{error:'access_denied'}:{access_token:'token-mock'})};
    }}},
    picker:{PickerBuilder,DocsView,ViewId:{DOCS:'docs'},Response:{ACTION:'action',DOCUMENTS:'docs'},Action:{PICKED:'picked',CANCEL:'cancel'}},
  };
  class DataTransfer {
    constructor() {this.files=[];this.items={add:file=>this.files.push(file)};}
  }
  vm.runInNewContext(source,{
    window:{google,gapi:{load:(_name,options)=>options.callback()},isSecureContext:true,location:{origin:'https://test.example'}},
    document:{querySelectorAll:()=>[button],createElement:()=>assert.fail('libraries already mocked'),
      head:{appendChild:x=>scripts.push(x)}},
    fetch:async(url,options)=>{
      calls.push(url);
      assert.match(url,/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/safe-file\?/);
      assert.equal(options.headers.Authorization,'Bearer token-mock');
      assert.equal(options.referrerPolicy,'no-referrer');
      assert.equal(options.redirect,'error');
      if(url.includes('?fields='))return Response.json({name:'Note de crédit.pdf',size,mimeType:mime});
      return new Response('%PDF-1.7\ncontenu du test\n%%EOF\n');
    },DataTransfer,File,Blob,Event,AbortSignal,setTimeout,clearTimeout,
  });
  events.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(auth.length,0);
  assert.match(status.textContent,/Touche de nouveau/);
  events.click();
  assert.equal(auth[0].scope,'https://www.googleapis.com/auth/drive.file');
  assert.equal(auth[0].include_granted_scopes,false);
  if(!authError) await callback(cancel?{action:'cancel'}:{action:'picked',docs:[{id:'safe-file',url:'https://outside.invalid'}]});
  return {calls,status,fileInput};
}

test('sélecteur Drive : joint le PDF choisi au formulaire sans l’envoyer',async()=>{
  const {calls,status,fileInput}=await harness();
  assert.equal(calls.length,2);
  assert.equal(fileInput.files.length,1);
  assert.equal(fileInput.files[0].name,'Note de crédit.pdf');
  assert.match(await fileInput.files[0].text(),/^%PDF-/);
  assert.match(status.textContent,/Vérifie puis valide/);
});

test('sélecteur Drive : refus, annulation et dépassement ne joignent rien',async()=>{
  for(const [options,count] of [[{authError:true},0],[{cancel:true},0],[{size:String(max+1)},1],[{mime:'application/zip'},1]]) {
    const {calls,fileInput}=await harness(options);
    assert.equal(calls.length,count);
    assert.equal(fileInput.files.length,0);
  }
  const file=path.join(__dirname,'../views/partials/drive-file.ejs');
  const unconfigured=ejs.render(fs.readFileSync(file,'utf8'),{drivePicker:null,base:''});
  assert.doesNotMatch(unconfigured,/data-drive-pick/);
  const configured=ejs.render(fs.readFileSync(file,'utf8'),{drivePicker:{client:'example',key:'public',app:'12345'},base:'/app',maxBytes:max});
  assert.match(configured,/data-drive-field>[\s\S]*type="button"[^>]+data-drive-pick[\s\S]*data-drive-status/);
  assert.match(configured,/\/app\/drive-file\.js/);
  assert.doesNotMatch(configured,/type="submit"/);
});
