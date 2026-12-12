'use strict';

const crypto=require('node:crypto');
const {addDays,isValidISODate,todayISO}=require('./format');
const {monday}=require('./agenda');
const {holiday}=require('./belgian-holidays');
const {publicWeek}=require('./agenda-public-timeline');
const {matchesToken}=require('./agenda-share-store');
const {CALLBACK,MAX_CALENDARS,googleAgenda}=require('./google-agenda');
const {googleSlots,labels}=require('./agenda-google-view');
const profiles=['prive','pro'];
const selectedIds=account=>Array.isArray(account?.selected)&&account.selected.length?account.selected:[account.calendar];
const chooserPath=key=>'/agenda/partage/google/'+key+'/agendas';
const googleFlash=Object.freeze({
  'oauth-session':'La session de connexion a expiré. Relance la connexion et termine-la dans le même onglet.',
  'oauth-consent':'L’autorisation a été refusée ou annulée. Choisis le bon compte Google et autorise la lecture de l’agenda.',
  'oauth-client':'Google refuse l’identifiant ou le secret du client OAuth. Vérifie qu’ils proviennent du même client Google Cloud, sans les partager.',
  'oauth-grant':'Google a rejeté le retour de connexion. Réessaie depuis le bouton de Batibot et vérifie l’URI de redirection du client OAuth.',
  'oauth-refresh':'Google n’a pas donné d’accès durable. Reconnecte le compte et autorise de nouveau Batibot.',
  'agenda-permission':'Google n’autorise pas la lecture des disponibilités de cet agenda. Vérifie le compte et les autorisations accordées.',
  'agenda-not-found':'Google ne trouve pas cet agenda. Vérifie le compte et l’identifiant de l’agenda dans les réglages.',
  'agenda-unavailable':'Google n’a pas renvoyé les disponibilités de cet agenda. Réessaie sans modifier tes identifiants.',
  'google-unavailable':'Google n’a pas répondu correctement à la connexion. Réessaie sans modifier tes identifiants.',
  'connected-busy':'Les disponibilités Google sont connectées. Les titres ne sont pas encore accessibles : réautorise la lecture des événements.',
});
const ROOT='/agenda/partage';
const PREVIEW=ROOT+'/apercu';
const DIAGNOSTIC=ROOT+'/google/verification';
const PUBLIC='/disponibilites';
const COOKIE='batibot_agenda_oauth';
const DAY=86400000;
const WINDOW_MONTHS=6;
const WEEK=7;
const MONTH=new Intl.DateTimeFormat('fr-BE',{month:'long',year:'numeric',timeZone:'UTC'});
const monthStart=day=>day.slice(0,7)+'-01';
const LABEL=new Intl.DateTimeFormat('fr-BE',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
const OFFSET=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Brussels',timeZoneName:'longOffset'});
const midnight=day=>Date.parse(day+'T00:00:00Z');
function lastShareDay(today) {
  const [year,month,day]=today.split('-').map(Number);
  const target=new Date(Date.UTC(year,month-1+WINDOW_MONTHS,1));
  const count=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate();
  target.setUTCDate(Math.min(day,count));
  return target.toISOString().slice(0,10);
}
const token=()=>crypto.randomBytes(32).toString('base64url');

function localTime(day,hour) {
  const utc=midnight(day)+hour*3600000;
  // Only 00:00 (before) and hours from 08:00 (after) are used on transition dates.
  const part=OFFSET.formatToParts(utc).find(x=>x.type==='timeZoneName')?.value;
  const offset=/^GMT([+-])(\d{2}):(\d{2})$/.exec(part||'');
  if(!offset)throw new Error('Fuseau horaire indisponible.');
  return utc-(offset[1]==='-'?-1:1)*(Number(offset[2])*60+Number(offset[3]))*60000;
}

function availability(days,slots,busy,unknown=false) {
  return days.map(day=>({day,label:LABEL.format(new Date(midnight(day))),
    halves:[[8,12],[12,18]].map(([from,to],half)=>{
      const booked=slots.some(s=>(s.start_day<day||(s.start_day===day&&s.start_half<=half))&&
        (s.end_day>day||(s.end_day===day&&s.end_half>=half)));
      if(booked)return 'Occupé';
      if(busy===null)return 'À vérifier';
      const min=localTime(day,from),max=localTime(day,to);
      if(busy.some(event=>event.start<max&&event.end>min))return 'Occupé';
      return unknown?'À vérifier':'Libre';
    }),
  }));
}

function vault(secret) {
  const key=()=>crypto.createHmac('sha256',secret()).update('batibot-agenda-share-v1').digest();
  return {
    seal(value,purpose){
      const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(),nonce);
      cipher.setAAD(Buffer.from(purpose));
      return Buffer.concat([nonce,cipher.update(JSON.stringify(value)),cipher.final(),cipher.getAuthTag()]).toString('base64url');
    },
    open(value,purpose){
      if(!value)return null;
      try{
        const data=Buffer.from(value,'base64url');
        if(data.length<29)return null;
        const cipher=crypto.createDecipheriv('aes-256-gcm',key(),data.subarray(0,12));
        cipher.setAAD(Buffer.from(purpose));
        cipher.setAuthTag(data.subarray(-16));
        return JSON.parse(Buffer.concat([cipher.update(data.subarray(12,-16)),cipher.final()]).toString('utf8'));
      }catch{return null;}
    },
  };
}

function createAgendaShare({config,store,agenda,secret,render,redirect,readCookies,now=Date.now,request}) {
  const box=vault(secret);
  const configs={prive:config.google,pro:config.googlePro};
  const providers=Object.fromEntries(profiles.map(k=>[k,configs[k]?googleAgenda(configs[k],{now,request}):null]));
  const googleConfigured=profiles.some(key=>providers[key]);
  const flows={prive:null,pro:null};
  const generations={prive:0,pro:0};
  const ownerCsrf=()=>crypto.createHmac('sha256',secret()).update('batibot-agenda-share-csrf-v1').digest('base64url');
  const onOrigin=req=>Boolean(config.origin&&req.direct&&req.get('host')?.toLowerCase()===new URL(config.origin).host);
  const cookieOptions={httpOnly:true,secure:true,sameSite:'lax',path:CALLBACK};
  function read() {
    const row=store().read();
    const payload=box.open(row.google,'google');
    const google=payload?.version===2?payload.accounts:payload?{prive:payload}:{};
    return {link:box.open(row.share,'share'),google,googleRevision:row.google,unreadable:Boolean(row.google&&!payload),
      googleExpected:Boolean(row.google)};
  }
  const currentLink=(state,at=now())=>state.link?.expires>at?state.link:null;
  const matchesConfig=(state,key)=>!!(providers[key]&&state.google[key]&&state.google[key].clientId===configs[key].clientId&&
    state.google[key].calendar===configs[key].calendar&&state.google[key].credential);
  function saveAccounts(google) {
    store().setGoogle(profiles.some(key=>google[key])?box.seal({version:2,accounts:google},'google'):null);
  }
  async function ownerEvents(from,to) {
    const state=read();
    const results=await Promise.all(profiles.filter(key=>state.google[key]).map(async key=>{
      const account=state.google[key];
      if(!matchesConfig(state,key)||!account.titles)return {status:'reconnect'};
      const provider=providers[key],min=localTime(from,0),max=localTime(addDays(to,1),0);
      const results=await Promise.all(selectedIds(account).map(async calendar=>{
        try{
          const events=await provider.events(account.credential,min,max,calendar);
          return {slots:googleSlots(events,key)};
        }catch{
          try{
            const busy=await provider.busyFor(account.credential,min,max,[calendar]);
            return {status:busy.incomplete?'unavailable':'',slots:googleSlots(
              busy.periods.map(p=>({...p,allDay:false,title:'Occupé'})),key)};
          }catch{return {status:'unavailable'};}
        }
      }));
      return {slots:results.flatMap(x=>x.slots||[]),status:results.some(x=>x.status)?'unavailable':''};
    }));
    if(read().googleRevision!==state.googleRevision)return {slots:[],warning:'unavailable'};
    const warning=state.unreadable||results.some(x=>x.status==='unavailable')?'unavailable':
      results.some(x=>x.status==='reconnect')?'reconnect':'';
    return {slots:results.flatMap(x=>x.slots||[]),warning};
  }
  async function checkSources(state,windows,showNames=false) {
    return Promise.all(profiles.filter(key=>state.google[key]).map(async key=>{
      const account=state.google[key],ids=selectedIds(account);
      const group={label:labels[key],calendarUrl:chooserPath(key)};
      if(!matchesConfig(state,key)){
        return {...group,entries:[],reason:'reconnect',busy:null};
      }
      const provider=providers[key];
      const readWindow=([from,to])=>provider.busyFor(account.credential,localTime(from,0),localTime(to,0),ids)
        .catch(error=>({periods:[],incomplete:true,reason:error?.kind||'google-unavailable',
          checks:ids.map(id=>({id,reason:error?.kind||'google-unavailable'}))}));
      const [checks,list]=await Promise.all([
        Promise.all(windows.map(readWindow)),
        showNames?provider.selectedCalendars(account.credential).catch(()=>[]):[],
      ]);
      const busy={periods:checks.flatMap(r=>r.periods),incomplete:checks.some(r=>r.incomplete),
        checks:ids.map(id=>({id,reason:checks.flatMap(r=>r.checks).find(r=>r.id===id&&r.reason)?.reason||''}))};
      if(!showNames)return {...group,busy};
      const statuses={
        'agenda-not-found':'Google ne trouve pas cet agenda.',
        'agenda-permission':'Google refuse l’accès aux disponibilités.',
        'oauth-grant':'L’autorisation a expiré. Reconnecte ce compte.',
        'oauth-client':'Google refuse les réglages de connexion.',
        'agenda-unavailable':'Google n’a pas confirmé les disponibilités.',
        'google-unavailable':'Google n’a pas répondu.',
      };
      return {...group,busy,entries:busy.checks.map((check,i)=>{
        const exact=list.find(c=>c.id===check.id||(check.id==='primary'&&c.primary));
        return {name:exact?.name||(check.id==='primary'?'Agenda principal':'Agenda sélectionné '+(i+1)),
          ok:!check.reason,message:check.reason?(statuses[check.reason]||'Disponibilités non vérifiées.'):'Disponibilités lues'};
      })};
    }));
  }
  function openOwner(app) {
    app.get(ROOT,(req,res)=>{
      const state=read(),share=currentLink(state);
      const flash={
        ...googleFlash,
        ready:'Le lien est prêt à copier.',
        calendars:'La sélection d’agendas est enregistrée.',
        off:'Le lien est désactivé.',
        connected:'Google Agenda est connecté en lecture seule.',
        disconnected:'Ce compte Google est déconnecté et le lien client est désactivé.',
        error:'Connexion Google non terminée. Aucun accès n’a été ajouté.',
      };
      return render(req,res,'agenda-share-owner',{title:'Partager mes disponibilités',csrf:ownerCsrf(),
        link:share&&config.origin?config.origin+PUBLIC+'/'+share.token:'',preview:PREVIEW,diagnostic:DIAGNOSTIC,
        expiry:share?LABEL.format(new Date(midnight(todayISO(new Date(share.expires))))):'',
        canEnable:Boolean(config.origin),googleConfigured,googleConnected:profiles.some(key=>matchesConfig(state,key)),
        accounts:profiles.map(key=>({key,label:labels[key],configured:Boolean(providers[key]),connected:matchesConfig(state,key),
          titles:!!state.google[key]?.titles,count:matchesConfig(state,key)?selectedIds(state.google[key]).length:0,calendarUrl:chooserPath(key),email:matchesConfig(state,key)?state.google[key].email||'':'',expected:!!state.google[key]||(key==='prive'&&state.unreadable)})),
        googleExpected:state.googleExpected,needsDirect:!onOrigin(req),
        directOwner:config.origin?config.origin+ROOT:'',notice:typeof req.query.etat==='string'&&Object.hasOwn(flash,req.query.etat)?flash[req.query.etat]:'',
      });
    });
    app.get(PREVIEW,(req,res,next)=>showAvailability(req,res,true).catch(next));
    app.get(DIAGNOSTIC,async(req,res,next)=>{
      try{
        const before=read();
        const today=todayISO(new Date(now())),end=addDays(lastShareDay(today),1),windows=[];
        for(let from=today;from<end;){
          const next=addDays(from,30),to=next<end?next:end;
          windows.push([from,to]);from=to;
        }
        const results=await checkSources(before,windows,true);
        if(read().googleRevision!==before.googleRevision)return redirect(req,res,ROOT);
        return render(req,res,'agenda-diagnostic',{title:'Vérifier mes agendas',results:results.map(({label,calendarUrl,entries,reason})=>
          ({label,calendarUrl,entries,reason})),unknown:before.unreadable,back:ROOT});
      }catch(error){return next(error);}
    });
    function protect(req,res,next) {
      if(!matchesToken(req.body?.csrf,ownerCsrf()))return res.status(403).type('text').send('Action non autorisée.');
      next();
    }
    function calendarPage(req,res,key,account,{list=[],notice='',status=200}={}){
      const ids=new Set(selectedIds(account));
      return render(req,res.status(status),'agenda-calendar-chooser',{title:'Agendas · '+labels[key],
        accountLabel:labels[key],email:account.email||'',csrf:ownerCsrf(),path:chooserPath(key),limit:MAX_CALENDARS,
        items:list.map(c=>({...c,checked:ids.has(c.id)||(c.primary&&ids.has('primary'))})),
        missing:account.selected?.filter(id=>!list.some(c=>c.id===id)).length||0,notice,
      });
    }
    function cliError(error) {
      return error?.kind==='agenda-permission'?'Reconnecte ce compte et autorise la lecture de la liste de tes agendas Google.':
        'Google ne renvoie pas la liste des agendas pour le moment.';
    }
    app.get(ROOT+'/google/:profile/agendas',async(req,res)=>{
      const key=req.params.profile,state=read();
      if(!profiles.includes(key)||!matchesConfig(state,key))return res.sendStatus(404);
      const account=state.google[key];
      try{
        const list=await providers[key].selectedCalendars(account.credential);
        if(read().googleRevision!==state.googleRevision)return redirect(req,res,ROOT);
        return calendarPage(req,res,key,account,{list});
      }catch(error){return calendarPage(req,res,key,account,{notice:cliError(error),status:502});}
    });
    app.post(ROOT+'/google/:profile/agendas',protect,async(req,res)=>{
      const key=req.params.profile,state=read();
      if(!profiles.includes(key)||!matchesConfig(state,key))return res.sendStatus(404);
      const account=state.google[key];
      try{
        const list=await providers[key].selectedCalendars(account.credential), allowed=new Set(list.map(c=>c.id));
        if(read().googleRevision!==state.googleRevision)return redirect(req,res,ROOT);
        const field=req.body.agendas;
        const submitted=Array.isArray(field)?field:typeof field==='string'?[field]:[];
        const ids=[...new Set(req.body.mode==='tout'?list.map(c=>c.id):submitted)];
        if(!ids.length||ids.length>MAX_CALENDARS||ids.some(id=>!allowed.has(id))){
          return calendarPage(req,res,key,account,{list,status:400,notice:'Choisis entre 1 et '+MAX_CALENDARS+' agendas accessibles.'});
        }
        saveAccounts({...state.google,[key]:{...account,selected:ids}});
        return redirect(req,res,ROOT+'?etat=calendars');
      }catch(error){return calendarPage(req,res,key,account,{notice:cliError(error),status:502});}
    });
    app.post(ROOT+'/activer',protect,(req,res)=>{
      if(!config.origin)return res.sendStatus(409);
      store().setShare(box.seal({token:token(),expires:now()+30*DAY},'share'));
      return redirect(req,res,ROOT+'?etat=ready');
    });
    app.post(ROOT+'/desactiver',protect,(req,res)=>{
      store().setShare(null);
      return redirect(req,res,ROOT+'?etat=off');
    });
    app.post(ROOT+'/google',protect,(req,res)=>{
      const key=req.body?.profil===undefined?'prive':req.body.profil;
      if(!profiles.includes(key))return res.sendStatus(400);
      const provider=providers[key];
      if(!provider||!onOrigin(req))return res.sendStatus(409);
      const flow=provider.begin(true);
      const generation=++generations[key];
      flows[key]={state:flow.state,generation,expires:now()+600000};
      res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}).cookie(COOKIE,flow.state,{...cookieOptions,maxAge:600000});
      return res.redirect(flow.url);
    });
    app.get(CALLBACK,async(req,res)=>{
      res.set({'Referrer-Policy':'no-referrer','Cache-Control':'no-store'});
      res.clearCookie(COOKIE,cookieOptions);
      if(!onOrigin(req))return res.sendStatus(404);
      const cookie=readCookies(req)[COOKIE];
      const key=profiles.find(k=>flows[k]?.expires>=now()&&matchesToken(req.query.state,flows[k].state)&&matchesToken(cookie,flows[k].state));
      if(!key)return redirect(req,res,ROOT+'?etat=oauth-session');
      const {generation}=flows[key];
      flows[key]=null;
      if(req.query.error||typeof req.query.code!=='string')return redirect(req,res,ROOT+'?etat=oauth-consent');
      const provider=providers[key],cfg=configs[key];
      let stage='google-unavailable';
      try{
        const credential=await provider.complete({state:req.query.state,code:req.query.code,cookie});
        const today=todayISO(new Date(now()));
        stage='agenda-unavailable';
        await provider.busy(credential,localTime(today,0),localTime(addDays(today,7),0));
        const [email,titles]=await Promise.all([
          provider.accountEmail(credential).catch(()=>''), // Without email consent, calendar access still works.
          provider.events(credential,localTime(today,0),localTime(addDays(today,1),0)).then(()=>true,()=>false),
        ]);
        if(generations[key]!==generation)return redirect(req,res,ROOT+'?etat=oauth-session');
        const state=read();
        saveAccounts({...state.google,[key]:{credential,clientId:cfg.clientId,calendar:cfg.calendar,titles,email,selected:email&&state.google[key]?.email===email?state.google[key].selected:undefined}});
        return redirect(req,res,ROOT+'?etat='+(titles?'connected':'connected-busy'));
      }catch(error){
        const reason=typeof error?.kind==='string'&&Object.hasOwn(googleFlash,error.kind)?error.kind:stage;
        return redirect(req,res,ROOT+'?etat='+reason);
      }
    });
    app.post(ROOT+'/google/deconnecter',protect,(req,res)=>{
      const key=req.body?.profil===undefined?'prive':req.body.profil;
      if(!profiles.includes(key))return res.sendStatus(400);
      ++generations[key];
      flows[key]=null;
      providers[key]?.cancel();
      const state=read();
      delete state.google[key];
      store().setShare(null);
      saveAccounts(state.google);
      return redirect(req,res,ROOT+'?etat=disconnected');
    });
  }
  async function showAvailability(req,res,preview=false) {
      const prefix=preview?req.basePath||'':'';
      const scriptNonce=crypto.randomBytes(16).toString('base64');
      res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
        'X-Robots-Tag':'noindex, nofollow, noarchive',
        'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+scriptNonce+"'; style-src 'self'; frame-ancestors "+(prefix?"'self'":"'none'")+"; base-uri 'none'; form-action 'none'"});
      const invalid=()=>res.status(404).type('text').send('Ce lien de disponibilités est invalide ou expiré.');
      if(!preview&&!onOrigin(req))return invalid();
      const state=read(),share=currentLink(state);
      if(!share||(!preview&&!matchesToken(req.params.token,share.token)))return invalid();
      const today=todayISO(new Date(now())), last=lastShareDay(today);
      const requested=req.query.jour||req.query.semaine;
      const view=req.query.vue==='semaine'||(req.query.vue===undefined&&typeof req.query.semaine==='string')?'semaine':'mois';
      const anchor=typeof requested==='string'&&isValidISODate(requested)&&requested>=today&&requested<=last?requested:today;
      const start=view==='semaine'?monday(anchor):monthStart(anchor);
      const nextPeriod=view==='semaine'?addDays(start,WEEK):monthStart(addDays(start,32));
      const prevPeriod=view==='semaine'?addDays(start,-WEEK):monthStart(addDays(start,-1));
      const days=[];
      for(let d=start;d<nextPeriod&&d<=last;d=addDays(d,1))if(d>=today)days.push(d);
      if(!days.length)return invalid();
      const active=await checkSources(state,[[days[0],addDays(days.at(-1),1)]]);
      let unavailable=state.unreadable||(googleConfigured&&!active.length)||active.some(group=>!group.busy||group.busy.incomplete);
      let busy=active.flatMap(group=>group.busy?.periods||[]);
      const updated=read();
      if(!matchesToken(share.token,currentLink(updated)?.token))return invalid();
      if(state.googleRevision!==updated.googleRevision){busy=[];unavailable=true;}
      const slots=agenda().occupancy(days[0],days.at(-1));
      const table=availability(days,slots,busy,unavailable)
        .map(row=>{
          if(holiday(row.day))return {...row,halves:['Férié','Férié']};
          const weekday=new Date(midnight(row.day)).getUTCDay();
          return weekday===0||weekday===6?{...row,halves:['Fermé','Fermé']}:row;
        });
      const timeline=view==='semaine'?publicWeek(start,days,slots,busy,localTime):[];
      const pathname=preview?prefix+PREVIEW:PUBLIC+'/'+req.params.token;
      const href=(mode,day)=>pathname+'?vue='+mode+'&jour='+day;
      const monthRows=[];
      if(view==='mois'){
        const data=new Map(table.map(row=>[row.day,row]));
        for(let week=monday(start);week<nextPeriod;week=addDays(week,WEEK)){
          monthRows.push(Array.from({length:WEEK},(_,i)=>{
            const day=addDays(week,i);
            const row=data.get(day);
            if(!row)return {number:Number(day.slice(8))};
            const [morning,afternoon]=row.halves;
            const status=morning==='Férié'?'holiday':morning==='Fermé'?'closed':morning==='À vérifier'||afternoon==='À vérifier'?'unknown':
              morning!==afternoon?'partial':morning==='Libre'?'free':'occupied';
            const visual={holiday:'Férié',closed:'Fermé',unknown:'À vérifier',partial:'1/2',free:'Libre',occupied:'Occupé'}[status];
            return {number:Number(day.slice(8)),today:day===today,label:row.label,visual,status,halves:row.halves,link:href('semaine',day)};
          }));
        }
      }
      return res.render('agenda-share-public',{scriptNonce,assetBase:prefix,back:preview?prefix+ROOT:'',table,timeline,monthRows,view,anchor,googleUnavailable:unavailable,
        month:MONTH.format(new Date(midnight(anchor))),today,
        monthLink:href('mois',anchor),weekLink:href('semaine',anchor),
        previous:start>(view==='semaine'?monday(today):monthStart(today))?href(view,prevPeriod<today?today:prevPeriod):'',
        next:nextPeriod<=last?href(view,nextPeriod):'',
      });
  }
  function openPublic(app) {
    app.get(PUBLIC+'/:token',(req,res,next)=>showAvailability(req,res).catch(next));
    app.all(PUBLIC+'/:token',(req,res)=>res.set('Allow','GET, HEAD').sendStatus(405));
  }
  return {openOwner,openPublic,ownerEvents};
}
module.exports={availability,createAgendaShare,localTime,lastShareDay};
