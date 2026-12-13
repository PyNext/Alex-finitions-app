'use strict';

const {addDays}=require('./format');
const {holiday}=require('./belgian-holidays');
const zone='Europe/Brussels';
const dateLabel=new Intl.DateTimeFormat('fr-BE',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
const shortLabel=new Intl.DateTimeFormat('fr-BE',{weekday:'short',timeZone:'UTC'});
const clock=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:zone});
const civil=day=>new Date(day+'T00:00:00Z');
const minute=ms=>{
  const [h,m]=clock.format(ms).split(':').map(Number);
  return h*60+m;
};
const formatTime=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');

function merge(ranges) {
  const output=[];
  for(const [from,to] of ranges.sort((a,b)=>a[0]-b[0])){
    const last=output.at(-1);
    if(last&&from<=last[1])last[1]=Math.max(last[1],to);
    else output.push([from,to]);
  }
  return output;
}

function publicWeek(start,days,slots,periods,localTime) {
  const allowed=new Set(days);
  return Array.from({length:7},(_,i)=>{
    const day=addDays(start,i),date=civil(day);
    const column={id:'jour-'+day,available:allowed.has(day),weekday:shortLabel.format(date),
      number:Number(day.slice(8)),label:dateLabel.format(date),weekend:i>=5,holiday:'',blocks:[]};
    if(!column.available)return column;
    column.holiday=holiday(day);
    if(column.holiday||column.weekend)return column;
    const min=localTime(day,0),max=localTime(addDays(day,1),0);
    const ranges=[];
    for(const period of periods) {
      if(period.start>=max||period.end<=min)continue;
      const from=Math.max(period.start,min),to=Math.min(period.end,max);
      const startMinute=from===min?0:minute(from);
      const endMinute=to===max?1440:minute(to)+(to%60000!==0?1:0);
      // Civil-time ruler: on the night the clock repeats, keep the occupied
      // block visible even if the wall-clock end is earlier than the start.
      const end=endMinute>startMinute?endMinute:Math.min(1440,startMinute+Math.ceil((to-from)/60000));
      if(end>startMinute)ranges.push([startMinute,end]);
    }
    for(const slot of slots) {
      if(slot.start_day>day||slot.end_day<day)continue;
      const opening=slot.booking?(slot.period==='apres-midi'?780:540):slot.start_day===day&&slot.start_half===1?720:480;
      const closing=slot.booking?(slot.period==='matin'?780:1020):slot.end_day===day&&slot.end_half===0?720:1080;
      if(opening<closing)ranges.push([opening,closing]);
    }
    column.blocks=merge(ranges).map(([from,to],j)=>({
      id:column.id+'-'+j,from,to,height:to-from,label:formatTime(from)+'–'+formatTime(to),
    }));
    return column;
  });
}
module.exports={publicWeek,formatTime};
