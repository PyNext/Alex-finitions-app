'use strict';

const { addDays, isValidISODate, todayISO } = require('./format');
const { holiday }=require('./belgian-holidays');
const { suggestion } = require('./planning-estimate');
const statuses = Object.freeze({ provisional: 'Provisoire', confirmed: 'Confirmé' });
const id = value => typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : 0;
const firstDay='2000-01-10', lastDay='2099-12-20';
const date = value => typeof value === 'string' && isValidISODate(value) && value >= firstDay && value <= lastDay ? value : '';
const epoch = day => Date.parse(day + 'T00:00:00Z') / 86400000;
const tick = (day, half) => 2 * epoch(day) + Number(half);
const monday = day => addDays(day, -(new Date(day + 'T00:00:00Z').getUTCDay()+6)%7);
const formatDay = new Intl.DateTimeFormat('fr-BE',{weekday:'long',day:'numeric',month:'short',timeZone:'UTC'});
const fmt = new Intl.NumberFormat('fr-BE',{maximumFractionDigits:1});
function duration(slot) {
  const days = (tick(slot.end_day,slot.end_half)-tick(slot.start_day,slot.start_half)+1)/2;
  return fmt.format(days) + (days > 1 ? ' jours' : ' jour');
}
function createAgendaStore(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS chantier_planning (
      id INTEGER PRIMARY KEY,
      chantier_id INTEGER NOT NULL REFERENCES chantiers(id) ON DELETE CASCADE,
      start_day TEXT NOT NULL, end_day TEXT NOT NULL,
      start_half INTEGER NOT NULL CHECK(start_half IN (0,1)),
      end_half INTEGER NOT NULL CHECK(end_half IN (0,1)),
      status TEXT NOT NULL CHECK(status IN ('provisional','confirmed')),
      CHECK (start_day < end_day OR (start_day = end_day AND start_half <= end_half)),
      UNIQUE(chantier_id,start_day,start_half,end_day,end_half)
    );
    CREATE INDEX IF NOT EXISTS idx_planning_dates ON chantier_planning(start_day,end_day);
  `);
  const selection = `SELECT s.*,p.name FROM chantier_planning s JOIN chantiers p ON p.id=s.chantier_id`;
  return {
    list: (from,through) => sql.prepare(selection + ' WHERE start_day <= ? AND end_day >= ? ORDER BY start_day,start_half,s.id').all(through,from),
    occupancy: (from,through) => sql.prepare('SELECT start_day,end_day,start_half,end_half FROM chantier_planning WHERE start_day <= ? AND end_day >= ?').all(through,from),
    get: key => sql.prepare(selection + ' WHERE s.id=?').get(key),
    save: (key,s) => {
      const fields=[s.chantier_id,s.start_day,s.end_day,s.start_half,s.end_half,s.status];
      return key ? sql.prepare('UPDATE chantier_planning SET chantier_id=?,start_day=?,end_day=?,start_half=?,end_half=?,status=? WHERE id=?').run(...fields,key)
        : sql.prepare('INSERT INTO chantier_planning(chantier_id,start_day,end_day,start_half,end_half,status) VALUES(?,?,?,?,?,?)').run(...fields);
    },
    remove: key => sql.prepare('DELETE FROM chantier_planning WHERE id=?').run(key).changes,
  };
}
function planningDays(start,slots,today) {
  return Array.from({length:7},(_,i)=>{
    const day=addDays(start,i);
    const groups=[0,1].map(half=>slots.filter(s=>tick(s.start_day,s.start_half)<=tick(day,half)&&tick(s.end_day,s.end_half)>=tick(day,half)));
    const full=groups[0].length===groups[1].length && groups[0].every((s,j)=>s===groups[1][j]);
    return { day,label:formatDay.format(new Date(day+'T00:00:00Z')),today:day===today,
      groups:full ? [{label:'Journée',slots:groups[0]}] : [{label:'Matin',slots:groups[0]},{label:'Après-midi',slots:groups[1]}] };
  });
}
const clampDay=day=>day<firstDay?firstDay:day>lastDay?lastDay:day;
const monthLabel = new Intl.DateTimeFormat('fr-BE',{month:'long',year:'numeric',timeZone:'UTC'});
const shortMonth = new Intl.DateTimeFormat('fr-BE',{month:'short',timeZone:'UTC'});
const asUTC=day=>new Date(day+'T00:00:00Z');
const monthStart=day=>day.slice(0,7)+'-01';
function shiftMonth(day,offset) {
  const d=asUTC(monthStart(day));
  d.setUTCMonth(d.getUTCMonth()+offset);
  const y=d.getUTCFullYear(),m=d.getUTCMonth();
  d.setUTCDate(Math.min(Number(day.slice(8)),new Date(Date.UTC(y,m+1,0)).getUTCDate()));
  return d.toISOString().slice(0,10);
}
// Place bars in the first non-overlapping lane of each week.
function monthBars(start,slots) {
  const end=addDays(start,6);
  const ends=[];
  return slots.filter(s=>s.start_day<=end&&s.end_day>=start)
    .sort((a,b)=>a.start_day.localeCompare(b.start_day)||a.start_half-b.start_half).map(slot=>{
    const col=slot.start_day<start?0:epoch(slot.start_day)-epoch(start);
    const last=slot.end_day>end?6:epoch(slot.end_day)-epoch(start);
    let lane=ends.findIndex(x=>x<col);
    if(lane===-1)lane=ends.length;
    ends[lane]=last;
    return {slot,col:col+1,span:last-col+1,lane:lane+2};
  });
}
function weekCalendar(start,slots) {
  const end=addDays(start,6);
  const full=[], partial=[[],[]];
  for(const slot of slots){
    if(slot.google){
      if(slot.allDay||slot.start_day!==slot.end_day)full.push(slot);
      else for(let h=slot.start_half;h<=slot.end_half;h++)partial[h].push({day:slot.start_day,slot});
      continue;
    }
    const first=slot.start_half===1?addDays(slot.start_day,1):slot.start_day;
    const last=slot.end_half===0?addDays(slot.end_day,-1):slot.end_day;
    if(first<=last && first<=end && last>=start) full.push({...slot,start_day:first,end_day:last,original:slot});
    if(slot.end_half===0) partial[0].push({day:slot.end_day,slot});
    if(slot.start_half===1) partial[1].push({day:slot.start_day,slot});
  }
  return {bars:monthBars(start,full),halves:partial.map(items=>Array.from({length:7},(_,i)=>
    items.filter(x=>x.day===addDays(start,i)).map(x=>x.slot)))};
}
function installAgenda(app,{projects,render,redirect,planningFor=()=>null,googleEvents=async()=>({slots:[],warning:""}),bookingSlots=()=>[]}) {
  const root='/agenda';
  const viewOf=value=>value==='mois'?'mois':'semaine';
  const link=(day,view='semaine')=>view==='mois'?root+'?vue=mois&jour='+day:root+'?semaine='+monday(day)+(day===monday(day)?'':'&jour='+day);
  const period=req=>date(req.query.jour)||date(req.query.semaine)||todayISO();
  const notFound=res=>res.status(404).type('text').send('Créneau introuvable.');
  const fields=(body={})=>({
    chantier_id:id(body.chantier_id),start_day:date(body.start_day),end_day:date(body.end_day),
    start_half:body.start_half==='0'||body.start_half==='1'?Number(body.start_half):null,
    end_half:body.end_half==='0'||body.end_half==='1'?Number(body.end_half):null,
    status:Object.hasOwn(statuses,body.status)?body.status:'',
  });
  const editor=(req,res,{values,key=0,anchor,view='semaine',errors=[],proposal=null})=>{
    const current=key ? projects().agenda.get(key) : null;
    const projectList=projects().list().filter(p=>!p.archived || p.id===current?.chantier_id);
    return render(req,res,'agenda-form',{title:key?'Modifier le créneau':'Planifier un chantier',values,key,backUrl:link(anchor,view),
      week:monday(anchor),anchor,view,projectList,statuses,errors,proposal});
  };
  app.get(root,async(req,res,nextMiddleware)=>{
    try {
    const today=todayISO(), anchor=period(req);
    const view=req.query.vue==='mois'||(req.query.vue===undefined&&!date(req.query.semaine)&&!date(req.query.jour))?'mois':'semaine';
    const month=monthStart(anchor), start=monday(view==='mois'?month:anchor);
    const end=view==='mois'?addDays(monday(addDays(shiftMonth(month,1),-1)),6):addDays(start,6);
    const google=await googleEvents(start,end);
    const slots=[...projects().agenda.list(start,end),...bookingSlots(start,end),...google.slots];
    const prev=clampDay(view==='mois'?shiftMonth(anchor,-1):addDays(anchor,-7));
    const next=clampDay(view==='mois'?shiftMonth(anchor,1):addDays(anchor,7));
    const arg='vue='+view+'&origine='+anchor;
    const makeDay=(day,i)=>({day,label:formatDay.format(asUTC(day)),number:Number(day.slice(8)),today:day===today,
      selected:day===anchor,otherMonth:monthStart(day)!==month,weekend:i>=5,holiday:holiday(day),available:!!date(day)});
    const monthWeeks=[];
    if(view==='mois') for(let day=start;day<=end;day=addDays(day,7)) monthWeeks.push({
      days:Array.from({length:7},(_,i)=>makeDay(addDays(day,i),i)),bars:monthBars(day,slots),
    });
    const overlap=view==='semaine'?planningDays(start,slots.filter(s=>!s.transparent),today).map(d=>d.groups.some(g=>g.slots.length>1)):[];
    return render(req,res,'agenda',{title:'Agenda',view,start,end,anchor,periodLabel:view==='mois'?monthLabel.format(asUTC(anchor)):
      Number(start.slice(8))+(monthStart(start)!==monthStart(end)?' '+shortMonth.format(asUTC(start)):'')+' au '+Number(end.slice(8))+' '+shortMonth.format(asUTC(end))+' '+end.slice(0,4),
      prev:prev!==anchor?link(prev,view):'',next:next!==anchor?link(next,view):'',link, todayLink:link(today,view),
      arg,statuses,duration,monthWeeks,google,formatDay,asUTC,calendar:view==='semaine'?weekCalendar(start,slots):null,overlap,
      days:Array.from({length:7},(_,i)=>makeDay(addDays(start,i),i)),saved:req.query.enregistre==='1',removed:req.query.retire==='1'});
    } catch(error) { return nextMiddleware(error); }
  });
  app.get(root+'/nouveau',(req,res)=>{
    const view=viewOf(req.query.vue), anchor=date(req.query.origine)||period(req), day=date(req.query.jour)||anchor;
    const half=req.query.demi==='0'?0:req.query.demi==='1'?1:null;
    const projectId=id(req.query.chantier), project=projectId&&projects().get(projectId);
    const planning=project?.quote_id&&!project.archived ? planningFor(project.quote_id,project) : null;
    const preset=half===null&&planning ? suggestion(day,0,planning.halves) : null;
    const validPreset=preset&&date(preset.end_day)?preset:null;
    return editor(req,res,{values:{chantier_id:projectId,start_day:day,end_day:validPreset?.end_day??day,
      start_half:half??0,end_half:validPreset?.end_half??half??1,status:'provisional'},anchor,view,
      proposal:half===null&&planning ? { ...planning,quoteId:project.quote_id,prefilled:!!validPreset } : null});

  });
  app.get(root+'/:id/modifier',(req,res)=>{
    const key=id(req.params.id), slot=key&&projects().agenda.get(key);
    if(!slot) return notFound(res);
    return editor(req,res,{values:slot,key,anchor:date(req.query.origine)||period(req),view:viewOf(req.query.vue)});
  });
  function save(req,res,key=0){
    const current=key?projects().agenda.get(key):null;
    if(key&&!current)return notFound(res);
    const s=fields(req.body),view=viewOf(req.body.vue),anchor=date(req.body.origine)||date(req.body.week)||s.start_day||todayISO();
    const p=s.chantier_id&&projects().get(s.chantier_id);
    const errors=[];
    if(!p||(p.archived&&p.id!==current?.chantier_id)) errors.push('Sélectionne un chantier actif.');
    if(!s.start_day||!s.end_day||s.start_half===null||s.end_half===null||tick(s.end_day,s.end_half)<tick(s.start_day,s.start_half)) errors.push('La fin doit être à la même date ou après le début.');
    if(!s.status)errors.push('Choisis Provisoire ou Confirmé.');
    if(!errors.length && projects().agenda.list(s.start_day,s.end_day).some(x=>x.id!==key&&x.chantier_id===s.chantier_id&&tick(x.start_day,x.start_half)<=tick(s.end_day,s.end_half)&&tick(s.start_day,s.start_half)<=tick(x.end_day,x.end_half))) errors.push('Ce chantier a déjà un créneau qui recouvre cette période.');
    if(errors.length)return editor(req,res.status(400),{values:s,key,anchor,view,errors});
    projects().agenda.save(key,s);
    const returnDay=key&&date(req.body.origine)?anchor:view==='mois'||date(req.body.origine)?s.start_day:monday(s.start_day);
    return redirect(req,res,link(returnDay,view)+'&enregistre=1');
  }
  app.post(root,(req,res)=>save(req,res));
  app.post(root+'/:id/modifier',(req,res)=>id(req.params.id)?save(req,res,id(req.params.id)):notFound(res));
  app.post(root+'/:id/retirer',(req,res)=>{
    const key=id(req.params.id);
    if(!key||!projects().agenda.remove(key))return notFound(res);
    return redirect(req,res,link(date(req.body.origine)||monday(date(req.body.week)||todayISO()),viewOf(req.body.vue))+'&retire=1');
  });
}
module.exports={ createAgendaStore, installAgenda, monday, planningDays, duration };
