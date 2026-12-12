'use strict';

const {createHash,randomBytes}=require('node:crypto');
const {safeOrigin}=require('./signature-demo-routes');
const CALLBACK='/agenda/partage/google/retour';
const SCOPE='https://www.googleapis.com/auth/calendar.events.freebusy';
const TOKEN='https://oauth2.googleapis.com/token';
const FREE_BUSY='https://www.googleapis.com/calendar/v3/freeBusy';
const AUTHORIZE='https://accounts.google.com/o/oauth2/v2/auth';
const random=()=>randomBytes(32).toString('base64url');

function configuration(env={}, options={}) {
  const origin=safeOrigin(env.BATIBOT_AGENDA_SHARE_ORIGIN||options.agenda_share_url);
  const clientId=String(env.BATIBOT_GOOGLE_AGENDA_CLIENT_ID||options.google_agenda_client||'').trim();
  const clientSecret=String(env.BATIBOT_GOOGLE_AGENDA_CLIENT_SECRET||options.google_agenda_secret||'').trim();
  const calendar=String(env.BATIBOT_GOOGLE_AGENDA_CALENDAR||options.google_agenda_calendar||'primary').trim();
  const google=origin&&/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)&&clientSecret&&
    (calendar==='primary'||/^[\w.+%-]{1,250}@[\w.-]{1,200}$/.test(calendar))
    ? {clientId,clientSecret,calendar,redirectUri:origin+CALLBACK}:null;
  return {origin,google};
}
function googleAgenda(config,{request=fetch,now=Date.now}={}) {
  let pendingAuth=null, access=null, cached=null, flight=null;
  const reset=()=>{access=null;cached=null;flight=null;};
  async function json(url, options) {
    const res=await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(6000)});
    if(!res.ok)throw new Error('Requête Google indisponible.');
    return res.json();
  }
  async function exchange(fields) {
    const result=await json(TOKEN,{method:'POST',body:new URLSearchParams({
      ...fields,client_id:config.clientId,client_secret:config.clientSecret,
    })});
    if(!result||typeof result.access_token!=='string'||!result.access_token||!/^[a-zA-Z0-9._~+\/-]+=*$/.test(result.access_token))
      throw new Error('Autorisation Google invalide.');
    if(typeof result.scope==='string'&&!result.scope.split(/\s+/).includes(SCOPE))
      throw new Error('Autorisation des disponibilités non accordée.');
    return result;
  }
  function begin() {
    const state=random(),verifier=random();
    pendingAuth={state,verifier,expires:now()+600000};
    const query=new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,
      response_type:'code',scope:SCOPE,access_type:'offline',prompt:'consent select_account',state,
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')});
    return {state,url:AUTHORIZE+'?'+query};
  }
  async function complete({state,cookie,code}) {
    if(!pendingAuth||now()>pendingAuth.expires||state!==pendingAuth.state||state!==cookie)
      throw new Error('Autorisation Google expirée.');
    const {verifier}=pendingAuth;
    pendingAuth=null;
    if(typeof code!=='string'||!code||code.length>2048)throw new Error('Autorisation Google annulée.');
    const result=await exchange({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:config.redirectUri});
    if(typeof result.refresh_token!=='string'||!result.refresh_token||result.refresh_token.length>4096)
      throw new Error('Google n’a pas donné d’accès durable.');
    reset();
    return result.refresh_token;
  }
  async function fetchBusy(refreshToken,from,to) {
    if(!access||access.forToken!==refreshToken||access.expires<=now()){
      const result=await exchange({grant_type:'refresh_token',refresh_token:refreshToken});
      const ttl=Math.max(0,Math.min(3600,Number(result.expires_in)||0)-60)*1000;
      access={forToken:refreshToken,token:result.access_token,expires:now()+ttl};
    }
    const result=await json(FREE_BUSY,{method:'POST',headers:{Authorization:'Bearer '+access.token,'Content-Type':'application/json'},
      body:JSON.stringify({timeMin:new Date(from).toISOString(),timeMax:new Date(to).toISOString(),timeZone:'Europe/Brussels',items:[{id:config.calendar}]})});
    const calendars=Object.values(result?.calendars||{});
    const cal=calendars.length===1?calendars[0]:null;
    if(!cal||cal.errors?.length||!Array.isArray(cal.busy))throw new Error('Disponibilités Google indisponibles.');
    return cal.busy.map(period=>{
      const start=Date.parse(period?.start), end=Date.parse(period?.end);
      if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)throw new Error('Créneau Google invalide.');
      return {start,end};
    });
  }
  async function busy(refreshToken,from,to) {
    const key=refreshToken+'|'+from+'|'+to;
    if(cached?.key===key&&cached.expires>now())return cached.periods;
    if(flight?.key===key)return flight.promise;
    const run={key};
    run.promise=fetchBusy(refreshToken,from,to).then(periods=>{
      if(flight===run)cached={key,periods,expires:now()+60000};
      return periods;
    }).finally(()=>{if(flight===run)flight=null;});
    flight=run;
    return run.promise;
  }
  return {begin,complete,busy,reset};
}
module.exports={CALLBACK,SCOPE,configuration,googleAgenda};
