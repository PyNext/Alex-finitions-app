'use strict';

const { addDays }=require('./format');
const fmt=new Intl.NumberFormat('fr-BE',{maximumFractionDigits:2});
const folded=s=>String(s||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/œ/g,'oe').trim();
const hourly=/^(?:h|hr|heure|heures)$/;
const labour=/\b(?:main[\s-]*d[\s’'-]*oeuvre|heures? (?:de )?(?:travail|ouvrier|pose)|(?:pose|peinture|montage|demontage|installation) a l.heures?)\b/;
const normaliseDays=s=>typeof s==='string'?s.trim().replace(',','.'):'';
function parseDays(raw){
  const s=normaliseDays(raw);
  if(!s)return null;
  if(!/^\d{1,3}(?:\.[05])?$/.test(s)||Number(s)<0.5||Number(s)>365)return NaN;
  return Number(s)*2;
}
function estimate(lines,manualHalves=null,people=1) {
  const count=Number.isInteger(people)&&people>=1&&people<=99?people:1;
  let milli=0;
  for(const line of lines){
    if(line.line_type!=='poste'||Number(line.is_optional)===1||!hourly.test(folded(line.unit))||!labour.test(folded(line.description)))continue;
    if(Number.isSafeInteger(line.quantity_milli)&&line.quantity_milli>0)milli+=line.quantity_milli;
  }
  const calculated=milli?Math.ceil(milli/(count*4000)):null;
  const halves=manualHalves??(calculated<=730?calculated:null);
  return {people:count,manualHalves,hours:milli?fmt.format(milli/1000):'',halves,days:halves?fmt.format(halves/2):'',manualValue:manualHalves?fmt.format(manualHalves/2):''};
}
function suggestion(day,startHalf,halves){
  if(!halves)return null;
  const last=startHalf+halves-1;
  const end=addDays(day,Math.floor(last/2));
  // Do not turn two workdays around a weekend into four reserved calendar days.
  const weekday=new Date(day+'T00:00:00Z').getUTCDay();
  if(weekday<1||weekday>5||Math.floor(last/2)+weekday>5)return null;
  return {end_day:end,end_half:last%2};
}
function createPlanningEstimateStore(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS quote_planning_duration(
    quote_id INTEGER PRIMARY KEY REFERENCES quotes(id) ON DELETE CASCADE,
    halves INTEGER NOT NULL CHECK(halves BETWEEN 1 AND 730)
  );`);
  return {
    get:id=>sql.prepare('SELECT halves FROM quote_planning_duration WHERE quote_id=?').get(id)?.halves??null,
    set(id,value){
      if(value===null)return sql.prepare('DELETE FROM quote_planning_duration WHERE quote_id=?').run(id);
      return sql.prepare(`INSERT INTO quote_planning_duration(quote_id,halves) VALUES(?,?)
        ON CONFLICT(quote_id) DO UPDATE SET halves=excluded.halves`).run(id,value);
    },
  };
}
module.exports={ createPlanningEstimateStore,estimate,parseDays,suggestion };
