'use strict';

const {addDays}=require('./format');
const fixed=Object.freeze({
  '01-01':'Nouvel An',
  '05-01':'Fête du Travail',
  '07-21':'Fête nationale',
  '08-15':'Assomption',
  '11-01':'Toussaint',
  '11-11':'Armistice',
  '12-25':'Noël',
});
const pad=n=>String(n).padStart(2,'0');
function easter(year) {
  // Meeus/Jones/Butcher, Gregorian civil dates.
  const a=year%19,b=Math.floor(year/100),c=year%100,d=Math.floor(b/4),e=b%4;
  const f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d-g+15)%30;
  const i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451);
  const x=h+l-7*m+114;
  return year+'-'+pad(Math.floor(x/31))+'-'+pad(x%31+1);
}
function holiday(day) {
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return '';
  const md=day.slice(5);
  if(Object.hasOwn(fixed,md))return fixed[md];
  const sunday=easter(Number(day.slice(0,4)));
  if(day===addDays(sunday,1))return 'Lundi de Pâques';
  if(day===addDays(sunday,39))return 'Ascension';
  if(day===addDays(sunday,50))return 'Lundi de Pentecôte';
  return '';
}
module.exports={holiday};
