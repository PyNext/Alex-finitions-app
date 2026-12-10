'use strict';

const { addDays, formatDate, isValidISODate, todayISO } = require('./format');
const { suggestion } = require('./planning-estimate');
const statuses = Object.freeze({ provisional: 'Provisoire', confirmed: 'Confirmé' });
const id = value => typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : 0;
const date = value => typeof value === 'string' && isValidISODate(value) && value >= '2000-01-10' && value <= '2099-12-20' ? value : '';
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
    const full=groups[0].length===groups[1].length && groups[0].every((s,j)=>s.id===groups[1][j].id);
    return { day,label:formatDay.format(new Date(day+'T00:00:00Z')),today:day===today,
      groups:full ? [{label:'Journée',slots:groups[0]}] : [{label:'Matin',slots:groups[0]},{label:'Après-midi',slots:groups[1]}] };
  });
}
function installAgenda(app,{projects,render,redirect,planningFor=()=>null}) {
  const root='/agenda';
  const link=day=>root+'?semaine='+day;
  const notFound=res=>res.status(404).type('text').send('Créneau introuvable.');
  const fields=(body={})=>({
    chantier_id:id(body.chantier_id),start_day:date(body.start_day),end_day:date(body.end_day),
    start_half:body.start_half==='0'||body.start_half==='1'?Number(body.start_half):null,
    end_half:body.end_half==='0'||body.end_half==='1'?Number(body.end_half):null,
    status:Object.hasOwn(statuses,body.status)?body.status:'',
  });
  const weekOf=req=>monday(date(req.query.semaine)||todayISO());
  const editor=(req,res,{values,key=0,week,errors=[],proposal=null})=>{
    const current=key ? projects().agenda.get(key) : null;
    const projectList=projects().list().filter(p=>!p.archived || p.id===current?.chantier_id);
    return render(req,res,'agenda-form',{title:key?'Modifier le créneau':'Planifier un chantier',values,key,backUrl:link(week),week,projectList,statuses,errors,proposal});
  };
  app.get(root,(req,res)=>{
    const start=weekOf(req),end=addDays(start,6);
    const slots=projects().agenda.list(start,end);
    return render(req,res,'agenda',{title:'Agenda',start,end,weekLabel:formatDate(start)+' au '+formatDate(end),
      prev:date(addDays(start,-7)),next:date(addDays(start,7)),statuses,duration,
      days:planningDays(start,slots,todayISO()),saved:req.query.enregistre==='1',removed:req.query.retire==='1'});
  });
  app.get(root+'/nouveau',(req,res)=>{
    const week=weekOf(req), day=date(req.query.jour)|| (week===monday(todayISO())?todayISO():week);
    const half=req.query.demi==='0'?0:req.query.demi==='1'?1:null;
    const projectId=id(req.query.chantier), project=projectId&&projects().get(projectId);
    const planning=project?.quote_id&&!project.archived ? planningFor(project.quote_id,project) : null;
    const preset=half===null&&planning ? suggestion(day,0,planning.halves) : null;
    const validPreset=preset&&date(preset.end_day)?preset:null;
    return editor(req,res,{values:{chantier_id:projectId,start_day:day,end_day:validPreset?.end_day??day,
      start_half:half??0,end_half:validPreset?.end_half??half??1,status:'provisional'},week,
      proposal:half===null&&planning ? { ...planning,quoteId:project.quote_id,prefilled:!!validPreset } : null});

  });
  app.get(root+'/:id/modifier',(req,res)=>{
    const key=id(req.params.id), slot=key&&projects().agenda.get(key);
    if(!slot) return notFound(res);
    return editor(req,res,{values:slot,key,week:weekOf(req)});
  });
  function save(req,res,key=0){
    const current=key?projects().agenda.get(key):null;
    if(key&&!current)return notFound(res);
    const s=fields(req.body),week=monday(date(req.body.week)||s.start_day||todayISO());
    const p=s.chantier_id&&projects().get(s.chantier_id);
    const errors=[];
    if(!p||(p.archived&&p.id!==current?.chantier_id)) errors.push('Sélectionne un chantier actif.');
    if(!s.start_day||!s.end_day||s.start_half===null||s.end_half===null||tick(s.end_day,s.end_half)<tick(s.start_day,s.start_half)) errors.push('La fin doit être à la même date ou après le début.');
    if(!s.status)errors.push('Choisis Provisoire ou Confirmé.');
    if(!errors.length && projects().agenda.list(s.start_day,s.end_day).some(x=>x.id!==key&&x.chantier_id===s.chantier_id&&tick(x.start_day,x.start_half)<=tick(s.end_day,s.end_half)&&tick(s.start_day,s.start_half)<=tick(x.end_day,x.end_half))) errors.push('Ce chantier a déjà un créneau qui recouvre cette période.');
    if(errors.length)return editor(req,res.status(400),{values:s,key,week,errors});
    projects().agenda.save(key,s);
    return redirect(req,res,link(monday(s.start_day))+'&enregistre=1');
  }
  app.post(root,(req,res)=>save(req,res));
  app.post(root+'/:id/modifier',(req,res)=>id(req.params.id)?save(req,res,id(req.params.id)):notFound(res));
  app.post(root+'/:id/retirer',(req,res)=>{
    const key=id(req.params.id);
    if(!key||!projects().agenda.remove(key))return notFound(res);
    return redirect(req,res,link(monday(date(req.body.week)||todayISO()))+'&retire=1');
  });
}
module.exports={ createAgendaStore, installAgenda, monday, planningDays, duration };
