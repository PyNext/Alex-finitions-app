'use strict';

const crypto=require('node:crypto');
const {addDays,isValidISODate,todayISO}=require('./format');
const {monday}=require('./agenda');
const {matchesToken}=require('./agenda-share-store');
const {CALLBACK,googleAgenda}=require('./google-agenda');
const ROOT='/agenda/partage';
const PUBLIC='/disponibilites';
const COOKIE='batibot_agenda_oauth';
const DAY=86400000;
const WINDOW=90;
const WEEK=7;
const MONTH=new Intl.DateTimeFormat('fr-BE',{month:'long',year:'numeric',timeZone:'UTC'});
const monthStart=day=>day.slice(0,7)+'-01';
const LABEL=new Intl.DateTimeFormat('fr-BE',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
const OFFSET=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Brussels',timeZoneName:'longOffset'});
const midnight=day=>Date.parse(day+'T00:00:00Z');
const token=()=>crypto.randomBytes(32).toString('base64url');

function localTime(day,hour) {
  const utc=midnight(day)+hour*3600000;
  // All opening hours used here occur after any Brussels overnight DST change.
  const part=OFFSET.formatToParts(utc).find(x=>x.type==='timeZoneName')?.value;
  const offset=/^GMT([+-])(\d{2}):(\d{2})$/.exec(part||'');
  if(!offset)throw new Error('Fuseau horaire indisponible.');
  return utc-(offset[1]==='-'?-1:1)*(Number(offset[2])*60+Number(offset[3]))*60000;
}

function availability(days,slots,busy) {
  return days.map(day=>({day,label:LABEL.format(new Date(midnight(day))),
    halves:[[8,12],[12,18]].map(([from,to],half)=>{
      const booked=slots.some(s=>(s.start_day<day||(s.start_day===day&&s.start_half<=half))&&
        (s.end_day>day||(s.end_day===day&&s.end_half>=half)));
      if(booked)return 'Occupé';
      if(busy===null)return 'À vérifier';
      return busy.some(event=>event.start<localTime(day,to)&&event.end>localTime(day,from))?'Occupé':'Libre';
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
  const provider=config.google?googleAgenda(config.google,{now,request}):null;
  const ownerCsrf=()=>crypto.createHmac('sha256',secret()).update('batibot-agenda-share-csrf-v1').digest('base64url');
  const onOrigin=req=>Boolean(config.origin&&req.direct&&req.get('host')?.toLowerCase()===new URL(config.origin).host);
  const cookieOptions={httpOnly:true,secure:true,sameSite:'lax',path:CALLBACK};
  function read() {
    const row=store().read();
    return {link:box.open(row.share,'share'),google:box.open(row.google,'google'),googleExpected:Boolean(row.google)};
  }
  const currentLink=(state,at=now())=>state.link?.expires>at?state.link:null;
  const matchesConfig=state=>!!(provider&&state.google&&state.google.clientId===config.google.clientId&&
    state.google.calendar===config.google.calendar&&state.google.credential);
  function openOwner(app) {
    app.get(ROOT,(req,res)=>{
      const state=read(),share=currentLink(state);
      const flash={
        ready:'Le lien est prêt à copier.',
        off:'Le lien est désactivé.',
        connected:'Google Agenda est connecté. Seuls les créneaux occupés sont lus.',
        disconnected:'Google Agenda est déconnecté de Batibot et le lien est désactivé.',
        error:'Connexion Google non terminée. Aucun accès n’a été ajouté.',
      };
      return render(req,res,'agenda-share-owner',{title:'Partager mes disponibilités',csrf:ownerCsrf(),
        link:share&&config.origin?config.origin+PUBLIC+'/'+share.token:'',
        expiry:share?LABEL.format(new Date(midnight(todayISO(new Date(share.expires))))):'',
        canEnable:Boolean(config.origin),googleConfigured:Boolean(provider),googleConnected:matchesConfig(state),
        googleExpected:state.googleExpected,needsDirect:!onOrigin(req),
        directOwner:config.origin?config.origin+ROOT:'',notice:typeof req.query.etat==='string'&&Object.hasOwn(flash,req.query.etat)?flash[req.query.etat]:'',
      });
    });
    function protect(req,res,next) {
      if(!matchesToken(req.body?.csrf,ownerCsrf()))return res.status(403).type('text').send('Action non autorisée.');
      next();
    }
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
      if(!provider||!onOrigin(req))return res.sendStatus(409);
      const flow=provider.begin();
      res.set('Cache-Control','no-store').cookie(COOKIE,flow.state,{...cookieOptions,maxAge:600000});
      return res.redirect(flow.url);
    });
    app.get(CALLBACK,async(req,res)=>{
      res.set({'Referrer-Policy':'no-referrer','Cache-Control':'no-store'});
      res.clearCookie(COOKIE,cookieOptions);
      if(!provider||!onOrigin(req))return res.sendStatus(404);
      try {
        const credential=await provider.complete({state:req.query.state,code:req.query.code,cookie:readCookies(req)[COOKIE]});
        const today=todayISO(new Date(now()));
        await provider.busy(credential,localTime(today,8),localTime(addDays(today,WINDOW),18));
        store().setGoogle(box.seal({credential,clientId:config.google.clientId,calendar:config.google.calendar},'google'));
        return redirect(req,res,ROOT+'?etat=connected');
      }catch{return redirect(req,res,ROOT+'?etat=error');}
    });
    app.post(ROOT+'/google/deconnecter',protect,(req,res)=>{
      provider?.reset();
      store().clearGoogle();
      return redirect(req,res,ROOT+'?etat=disconnected');
    });
  }
  function openPublic(app) {
    app.get(PUBLIC+'/:token',async(req,res)=>{
      res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
        'X-Robots-Tag':'noindex, nofollow, noarchive',
        'Content-Security-Policy':"default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
      const invalid=()=>res.status(404).type('text').send('Ce lien de disponibilités est invalide ou expiré.');
      if(!onOrigin(req))return invalid();
      const state=read();
      if(!matchesToken(req.params.token,currentLink(state)?.token))return invalid();
      const today=todayISO(new Date(now())), last=addDays(today,WINDOW-1);
      const requested=req.query.jour||req.query.semaine;
      const view=req.query.vue==='semaine'||(req.query.vue===undefined&&typeof req.query.semaine==='string')?'semaine':'mois';
      const anchor=typeof requested==='string'&&isValidISODate(requested)&&requested>=today&&requested<=last?requested:today;
      const start=view==='semaine'?monday(anchor):monthStart(anchor);
      const nextPeriod=view==='semaine'?addDays(start,WEEK):monthStart(addDays(start,32));
      const prevPeriod=view==='semaine'?addDays(start,-WEEK):monthStart(addDays(start,-1));
      const days=[];
      for(let d=start;d<nextPeriod&&d<=last;d=addDays(d,1))if(d>=today)days.push(d);
      if(!days.length)return invalid();
      let busy=state.googleExpected?null:[];
      if(matchesConfig(state)){
        try{busy=await provider.busy(state.google.credential,localTime(today,8),localTime(addDays(today,WINDOW),18));}
        catch{ /* Unknown Google slots must never be shown as available. */ }
      }
      const updated=read();
      if(!matchesToken(req.params.token,currentLink(updated)?.token))return invalid();
      if(JSON.stringify(state.google)!==JSON.stringify(updated.google)||state.googleExpected!==updated.googleExpected)busy=null;
      const table=availability(days,agenda().occupancy(days[0],days.at(-1)),busy);
      const pathname=PUBLIC+'/'+req.params.token;
      const href=(mode,day)=>pathname+'?vue='+mode+'&jour='+day;
      const monthRows=[];
      if(view==='mois'){
        const data=new Map(table.map(row=>[row.day,row]));
        for(let week=monday(start);week<nextPeriod;week=addDays(week,WEEK)){
          monthRows.push(Array.from({length:WEEK},(_,i)=>{
            const day=addDays(week,i);
            const inMonth=day>=start&&day<nextPeriod;
            const row=data.get(day);
            if(!row)return {number:inMonth?Number(day.slice(8)):null};
            const [morning,afternoon]=row.halves;
            const status=morning==='À vérifier'||afternoon==='À vérifier'?'unknown':
              morning!==afternoon?'partial':morning==='Libre'?'free':'occupied';
            const visual={unknown:'À vérifier',partial:'½ libre',free:'Libre',occupied:'Occupé'}[status];
            return {number:Number(day.slice(8)),today:day===today,label:row.label,visual,status,halves:row.halves,link:href('semaine',day)};
          }));
        }
      }
      return res.render('agenda-share-public',{table,monthRows,view,anchor,googleUnavailable:busy===null,
        month:MONTH.format(new Date(midnight(anchor))),today,
        monthLink:href('mois',anchor),weekLink:href('semaine',anchor),
        previous:start>(view==='semaine'?monday(today):monthStart(today))?href(view,prevPeriod<today?today:prevPeriod):'',
        next:nextPeriod<=last?href(view,nextPeriod):'',
      });
    });
    app.all(PUBLIC+'/:token',(req,res)=>res.set('Allow','GET, HEAD').sendStatus(405));
  }
  return {openOwner,openPublic};
}
module.exports={availability,createAgendaShare,localTime};
