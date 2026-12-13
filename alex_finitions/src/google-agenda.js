'use strict';

const {createHash,randomBytes}=require('node:crypto');
const {isValidISODate,isEmail}=require('./format');
const {safeOrigin}=require('./signature-demo-routes');
const CALLBACK='/agenda/partage/google/retour';
const SCOPE='https://www.googleapis.com/auth/calendar.events.freebusy';
const EVENTS_SCOPE='https://www.googleapis.com/auth/calendar.events.readonly';
const LIST_SCOPE='https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const LIST_API='https://www.googleapis.com/calendar/v3/users/me/calendarList';
const MAX_CALENDARS=20;
const IDENTITY_SCOPES='openid email';
const USERINFO='https://openidconnect.googleapis.com/v1/userinfo';
const EVENTS_API='https://www.googleapis.com/calendar/v3/calendars/';
const TOKEN='https://oauth2.googleapis.com/token';
const FREE_BUSY='https://www.googleapis.com/calendar/v3/freeBusy';
const AUTHORIZE='https://accounts.google.com/o/oauth2/v2/auth';
const failure=kind=>Object.assign(new Error('Connexion Google indisponible.'),{kind});
const random=()=>randomBytes(32).toString('base64url');

function configuration(env={}, options={}) {
  const origin=safeOrigin(env.BATIBOT_AGENDA_SHARE_ORIGIN||options.agenda_share_url);
  const clientId=String(env.BATIBOT_GOOGLE_AGENDA_CLIENT_ID||options.google_agenda_client||'').trim();
  const clientSecret=String(env.BATIBOT_GOOGLE_AGENDA_CLIENT_SECRET||options.google_agenda_secret||'').trim();
  const calendar=String(env.BATIBOT_GOOGLE_AGENDA_CALENDAR||options.google_agenda_calendar||'primary').trim();
  const google=origin&&/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)&&clientSecret&&
    (calendar==='primary'||/^[\w.+%-]{1,250}@[\w.-]{1,200}$/.test(calendar))
    ? {clientId,clientSecret,calendar,redirectUri:origin+CALLBACK}:null;
  const proCalendar=String(env.BATIBOT_GOOGLE_AGENDA_CALENDAR_PRO||options.google_agenda_calendar_pro||'primary').trim();
  const googlePro=google&&(proCalendar==='primary'||/^[\w.+%-]{1,250}@[\w.-]{1,200}$/.test(proCalendar))?{...google,calendar:proCalendar}:null;
  return {origin,google,googlePro};
}
function googleAgenda(config,{request=fetch,now=Date.now}={}) {
  let pendingAuth=null, access=null, cached=null, flight=null;
  let listCache=null,refreshFlight=null;const eventCache=new Map();
  const reset=()=>{access=null;cached=null;flight=null;listCache=null;refreshFlight=null;eventCache.clear();};
  const cancel=()=>{reset();pendingAuth=null;};
  async function json(url, options) {
    const res=await request(url,{...options,redirect:'error',signal:options.signal||AbortSignal.timeout(6000)});
    if(!res.ok){
      if(url===TOKEN){
        const code=(await res.json().catch(()=>null))?.error;
        if(code==='invalid_client'||code==='unauthorized_client')throw failure('oauth-client');
        if(code==='invalid_grant')throw failure('oauth-grant');
        if(code==='invalid_scope'||code==='access_denied')throw failure('oauth-consent');
      }
      if(res.status===401||res.status===403)throw failure('agenda-permission');
      throw failure('google-unavailable');
    }
    return res.json();
  }
  async function exchange(fields) {
    const result=await json(TOKEN,{method:'POST',body:new URLSearchParams({
      ...fields,client_id:config.clientId,client_secret:config.clientSecret,
    })});
    if(!result||typeof result.access_token!=='string'||!result.access_token||!/^[a-zA-Z0-9._~+\/-]+=*$/.test(result.access_token))
      throw new Error('Autorisation Google invalide.');
    return result;
  }
  function begin(includeTitles=false) {
    const state=random(),verifier=random();
    pendingAuth={state,verifier,expires:now()+600000};
    const query=new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,
      response_type:'code',scope:includeTitles?SCOPE+' '+EVENTS_SCOPE+' '+LIST_SCOPE+' '+IDENTITY_SCOPES:SCOPE,access_type:'offline',prompt:'consent select_account',state,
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
      throw failure('oauth-refresh');
    reset();
    return result.refresh_token;
  }
  async function accessFor(refreshToken) {
    if(access&&access.forToken===refreshToken&&access.expires>now())return access.token;
    if(refreshFlight?.token===refreshToken)return refreshFlight.promise;
    const run={token:refreshToken};
    run.promise=exchange({grant_type:'refresh_token',refresh_token:refreshToken}).then(result=>{
      const ttl=Math.max(0,Math.min(3600,Number(result.expires_in)||0)-60)*1000;
      if(refreshFlight===run)access={forToken:refreshToken,token:result.access_token,expires:now()+ttl};
      return result.access_token;
    }).finally(()=>{if(refreshFlight===run)refreshFlight=null;});
    refreshFlight=run;
    return run.promise;
  }
  async function accountEmail(refreshToken) {
    const bearer=await accessFor(refreshToken);
    const info=await json(USERINFO,{headers:{Authorization:'Bearer '+bearer}});
    const email=typeof info?.email==='string'?info.email.trim():'';
    return typeof info?.sub==='string'&&info.sub&&info.email_verified===true&&email.length<=254&&isEmail(email)?email:'';
  }
  async function selectedCalendars(refreshToken) {
    if(listCache?.key===refreshToken&&listCache.expires>now())return listCache.calendars;
    const bearer=await accessFor(refreshToken);
    const signal=AbortSignal.timeout(6000), output=new Map();
    const params=new URLSearchParams({maxResults:'250',minAccessRole:'freeBusyReader',showHidden:'true',
      fields:'nextPageToken,items(id,summary,summaryOverride,primary,accessRole)'});
    for(let page=0;page<4;page++){
      const response=await json(LIST_API+'?'+params,{headers:{Authorization:'Bearer '+bearer},signal});
      if(!response||!Array.isArray(response.items))throw failure('agenda-unavailable');
      for(const row of response.items){
        if(!row||typeof row.id!=='string'||!row.id||row.id.length>384||/[\s\x00-\x1f]/.test(row.id))continue;
        if(!['freeBusyReader','reader','writer','owner'].includes(row.accessRole))continue;
        const name=[row.summaryOverride,row.summary].find(s=>typeof s==='string'&&s.trim());
        output.set(row.id,{id:row.id,name:name?.trim().slice(0,180)||'Agenda Google',primary:row.primary===true,onlyBusy:row.accessRole==='freeBusyReader'});
      }
      if(!response.nextPageToken){
        const calendars=[...output.values()].sort((a,b)=>Number(b.primary)-Number(a.primary)||a.name.localeCompare(b.name,'fr'));
        listCache={key:refreshToken,calendars,expires:now()+60000};
        return calendars;
      }
      if(typeof response.nextPageToken!=='string')break;
      params.set('pageToken',response.nextPageToken);
    }
    throw failure('agenda-unavailable');
  }
  async function fetchBusy(refreshToken,from,to,ids) {
    const auth=await accessFor(refreshToken);
    const result=await json(FREE_BUSY,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},
      body:JSON.stringify({timeMin:new Date(from).toISOString(),timeMax:new Date(to).toISOString(),timeZone:'Europe/Brussels',items:ids.map(id=>({id}))})});
    const calendars=result?.calendars||{};
    const output=[], failed=[],checks=[];
    for(const id of ids){
      const cal=Object.hasOwn(calendars,id)?calendars[id]:id==='primary'&&ids.length===1&&Object.values(calendars).length===1?Object.values(calendars)[0]:null;
      const ranges=[];
      let error='';
      if(cal?.errors?.some(x=>x?.reason==='notFound'))error='agenda-not-found';
      else if(cal?.errors?.some(x=>x?.reason==='forbidden'))error='agenda-permission';
      else if(!cal||cal.errors?.length||!Array.isArray(cal.busy))error='agenda-unavailable';
      else for(const period of cal.busy){
        const start=Date.parse(period?.start),end=Date.parse(period?.end);
        if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end){error='agenda-unavailable';break;}
        ranges.push({start,end});
      }
      checks.push({id,reason:error});
      if(error)failed.push(error);
      else output.push(...ranges);
    }
    return {periods:output,incomplete:failed.length>0,reason:failed[0]||'',checks};
  }
  async function busyFor(refreshToken,from,to,ids,{fresh=false}={}) {
    if(!Array.isArray(ids)||ids.length===0||ids.length>MAX_CALENDARS)throw failure('agenda-unavailable');
    if(fresh)return fetchBusy(refreshToken,from,to,ids);
    const key=JSON.stringify([refreshToken,from,to,ids]);
    if(cached?.key===key&&cached.expires>now())return cached.result;
    if(flight?.key===key)return flight.promise;
    const run={key};
    run.promise=fetchBusy(refreshToken,from,to,ids).then(result=>{
      if(flight===run)cached={key,result,expires:now()+(result.incomplete?10000:60000)};
      return result;
    }).finally(()=>{if(flight===run)flight=null;});
    flight=run;
    return run.promise;
  }
  async function busy(refreshToken,from,to) {
    const result=await busyFor(refreshToken,from,to,[config.calendar]);
    if(result.incomplete)throw failure(result.reason);
    return result.periods;
  }
  async function events(refreshToken,from,to,calendar=config.calendar) {
    const key=JSON.stringify([refreshToken,from,to,calendar]);
    const old=eventCache.get(key);
    if(old?.expires>now())return old.items;
    const bearer=await accessFor(refreshToken);
    const signal=AbortSignal.timeout(6000);
    const params=new URLSearchParams({
      timeMin:new Date(from).toISOString(),timeMax:new Date(to).toISOString(),timeZone:'Europe/Brussels',
      singleEvents:'true',showDeleted:'false',orderBy:'startTime',maxResults:'250',
      fields:'nextPageToken,items(summary,start(date,dateTime),end(date,dateTime),status,transparency)',
    });
    const output=[];
    for(let page=0;page<5;page++){
      const target=EVENTS_API+encodeURIComponent(calendar)+'/events?'+params;
      const result=await json(target,{headers:{Authorization:'Bearer '+bearer},signal});
      if(!result||!Array.isArray(result.items))throw new Error('Agenda Google indisponible.');
      for(const event of result.items){
        if(!event||event.status==='cancelled')continue;
        const clean=typeof event.summary==='string'?event.summary.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,200):'';
        const title=clean||'Rendez-vous Google';
        const dayFrom=event.start?.date,dayTo=event.end?.date;
        if(isValidISODate(dayFrom)&&isValidISODate(dayTo)&&dayFrom<dayTo){
          output.push({title,allDay:true,startDay:dayFrom,endDayExclusive:dayTo,transparent:event.transparency==='transparent'});
          continue;
        }
        const start=Date.parse(event.start?.dateTime),end=Date.parse(event.end?.dateTime);
        if(Number.isFinite(start)&&Number.isFinite(end)&&start<end)
          output.push({title,allDay:false,start,end,transparent:event.transparency==='transparent'});
      }
      if(!result.nextPageToken){
        if(eventCache.size>=48)eventCache.delete(eventCache.keys().next().value);
        eventCache.set(key,{items:output,expires:now()+60000});
        return output;
      }
      if(typeof result.nextPageToken!=='string')break;
      params.set('pageToken',result.nextPageToken);
    }
    throw new Error('Trop de résultats Google.');
  }
  return {begin,complete,busy,busyFor,events,selectedCalendars,accountEmail,reset,cancel};
}
module.exports={CALLBACK,SCOPE,EVENTS_SCOPE,LIST_SCOPE,MAX_CALENDARS,IDENTITY_SCOPES,configuration,googleAgenda};
