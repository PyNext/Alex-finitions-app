'use strict';

const {createPrivateKey,sign}=require('node:crypto');
const TOKEN='https://oauth2.googleapis.com/token';
const FILES='https://www.googleapis.com/drive/v3/files';
const SCOPE='https://www.googleapis.com/auth/drive.readonly';
const PATH='/drive-imports';
const validId=x=>typeof x==='string'&&/^[\w-]{8,200}$/.test(x);
const policy={
  csv:{max:1048576,type:'text/csv',suffix:'.csv',accept:new Set(['text/csv','application/csv','application/vnd.ms-excel','text/plain','application/octet-stream'])},
  receipt:{max:2097152,type:'application/pdf',suffix:'.pdf',accept:new Set(['application/pdf'])},
  deposit:{max:8388608,type:'application/pdf',suffix:'.pdf',accept:new Set(['application/pdf'])},
};
function settings(options) {
  const folder=options.drive_import_folder, raw=options.drive_import_credentials;
  if(!validId(folder)||typeof raw!=='string'||raw.length>10000) return null;
  try {
    const {type,client_email,private_key}=JSON.parse(raw);
    if(type!=='service_account'||typeof client_email!=='string'||
      !/^[a-z0-9][a-z0-9.-]{0,90}@[a-z0-9][a-z0-9-]{0,90}\.iam\.gserviceaccount\.com$/i.test(client_email))return null;
    const key=createPrivateKey(private_key);
    return key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails.modulusLength>=2048?{folder,email:client_email,key}:null;
  }catch{return null;}
}
const encoded=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function safeName(name,suffix) {
  return name.slice(0,-suffix.length).replace(/[\\/\x00-\x1f\x7f]/g,'-').trim().slice(0,150).concat(suffix);
}
function metadata(file,folder,mode) {
  const {max,suffix,accept}=mode;
  if(!validId(file?.id)||!Array.isArray(file.parents)||!file.parents.includes(folder)||file.trashed!==false||
    typeof file.name!=='string'||!file.name.toLowerCase().endsWith(suffix)||!accept.has(file.mimeType)||
    !/^\d+$/.test(String(file.size))||Number(file.size)<1||Number(file.size)>max||file.capabilities?.canDownload!==true)return null;
  return {id:file.id,name:safeName(file.name,suffix),size:Number(file.size)};
}
async function sizeLimited(response,max) {
  const length=response.headers.get('content-length');
  if(!response.body||length&&Number(length)>max){ await response.body?.cancel();throw Error(); }
  const reader=response.body.getReader(), chunks=[];
  let size=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>max){await reader.cancel();throw Error();}
      chunks.push(value);
    }
    return Buffer.concat(chunks,size);
  }finally{reader.releaseLock();}
}
function installDriveImportFolder(app,{options,authorized,fetchImpl=fetch,now=()=>Date.now()}) {
  const cfg=settings(options);
  let current,inflight,busy=0;
  const call=(url,options)=>fetchImpl(url,{...options,signal:AbortSignal.timeout(15000),redirect:'error'});
  async function getToken() {
    if(current&&current.expires>now())return current.value;
    if(!inflight)inflight=(async()=>{
      const iat=Math.floor(now()/1000);
      const data=encoded({alg:'RS256',typ:'JWT'})+'.'+encoded({iss:cfg.email,scope:SCOPE,aud:TOKEN,iat,exp:iat+600});
      const assertion=data+'.'+sign('RSA-SHA256',Buffer.from(data),cfg.key).toString('base64url');
      const r=await call(TOKEN,{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
      if(!r.ok){await r.body?.cancel();throw Error();}
      const token=JSON.parse((await sizeLimited(r,32768)).toString('utf8'));
      if(typeof token.access_token!=='string'||!token.access_token||token.access_token.length>10000)throw Error();
      const seconds=Number(token.expires_in);
      current={value:token.access_token,expires:now()+1000*(Number.isFinite(seconds)?Math.max(0,Math.min(seconds-60,3300)):300)};
      return current.value;
    })().finally(()=>{inflight=null;});
    return inflight;
  }
  async function get(resource,params) {
    const r=await call(FILES+resource+'?'+new URLSearchParams(params),{headers:{Authorization:'Bearer '+await getToken()}});
    if(!r.ok){if(r.status===401)current=null;await r.body?.cancel();throw Error();}
    return r;
  }
  const fields='id,name,size,mimeType,parents,trashed,capabilities(canDownload)';
  function handler(fn) {
    return async (req,res)=>{
      res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
      const mode=Object.hasOwn(policy,req.params.mode)?policy[req.params.mode]:null;
      if(!cfg||!mode||!authorized(req)||['cross-site','same-site'].includes(req.get('sec-fetch-site')))return res.sendStatus(404);
      if(busy>=4) return res.sendStatus(429);
      busy++;
      try { await fn(req,res,mode); } catch { if(!res.headersSent)res.status(502).json({error:'Le dossier Drive n’est pas accessible pour le moment.'}); }
      finally{busy--;}
    };
  }
  app.get(PATH+'/:mode',handler(async(_req,res,mode)=>{
    const files=[];let pageToken;
    const mimes=[...mode.accept].map(m=>"mimeType = '"+m+"'").join(' or ');
    for(let i=0;i<5;i++){
      const response=await get('',{q:"'"+cfg.folder+"' in parents and trashed = false and ("+mimes+")",fields:`nextPageToken,files(${fields})`,
        spaces:'drive',pageSize:'100',orderBy:'modifiedTime desc',...(pageToken?{pageToken}:{})});
      const data=JSON.parse((await sizeLimited(response,256*1024)).toString('utf8'));
      files.push(...(data.files||[]).map(item=>metadata(item,cfg.folder,mode)).filter(Boolean));
      pageToken=data.nextPageToken;
      if(!pageToken||files.length>=100)break;
    }
    return res.json({files:files.slice(0,100),more:files.length>100||Boolean(pageToken)});
  }));
  app.get(PATH+'/:mode/:id',handler(async(req,res,mode)=>{
    const id=req.params.id;
    if(!validId(id))return res.sendStatus(404);
    const response=await get('/'+id,{fields,supportsAllDrives:'true'});
    const file=metadata(JSON.parse((await sizeLimited(response,32768)).toString('utf8')),cfg.folder,mode);
    if(!file||file.id!==id)return res.sendStatus(404);
    if(req.query.file!=='1')return res.json(file);
    const bytes=await sizeLimited(await get('/'+id,{alt:'media',supportsAllDrives:'true'}),mode.max);
    if(!bytes.length||bytes.length!==file.size||mode.suffix==='.pdf'&&bytes.subarray(0,5).toString()!=='%PDF-')return res.sendStatus(422);
    return res.set({'Content-Type':mode.type,'Content-Disposition':'attachment'}).send(bytes);
  }));
  return Boolean(cfg);
}

module.exports={installDriveImportFolder};
