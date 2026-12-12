'use strict';

const {addDays,todayISO}=require('./format');
const clock=new Intl.DateTimeFormat('fr-BE',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Europe/Brussels'});
const time=ms=>clock.format(ms).replace(/[^\d:]/g,':').replace(/:+/g,':');
const dateKey=ms=>todayISO(new Date(ms));
const labels=Object.freeze({prive:'Privé',pro:'Pro'});
function googleSlots(events,profile) {
  return events.map(event=>{
    const start=event.allDay?event.startDay:dateKey(event.start);
    const end=event.allDay?addDays(event.endDayExclusive,-1):dateKey(event.end-1);
    const startClock=event.allDay?'':time(event.start),endClock=event.allDay?'':time(event.end);
    return {start_day:start,end_day:end,start_half:event.allDay?0:Number(startClock>='12:00'),
      end_half:event.allDay?1:Number(time(event.end-1)>='12:00'),status:'google-'+profile,name:event.title,
      google:true,profile:labels[profile],displayTime:event.allDay?'':startClock+'–'+endClock,allDay:event.allDay,
      transparent:event.transparent};
  });
}
module.exports={googleSlots,labels};
