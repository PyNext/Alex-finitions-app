'use strict';

const DEFAULT_RATES=Object.freeze({hourly:5000,half:32000,day:40000});
const TRAVEL_CENTS=3000;
const ESTIMATE_VAT=21;
const eur=new Intl.NumberFormat('fr-BE',{style:'currency',currency:'EUR'});
const integer=new Intl.NumberFormat('fr-BE',{maximumFractionDigits:0});
const decimal=new Intl.NumberFormat('fr-BE',{minimumFractionDigits:2,maximumFractionDigits:2});
const formatRate=cents=>(cents%100?decimal:integer).format(cents/100);
const centsAreValid=value=>Number.isSafeInteger(value)&&value>=0&&value<=9999999;
function parseRate(value) {
  if(typeof value!=='string')return null;
  const match=/^(\d{1,5})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if(!match)return null;
  const cents=Number(match[1])*100+Number((match[2]||'').padEnd(2,'0'));
  return centsAreValid(cents)?cents:null;
}
function readRates(value) {
  return Object.fromEntries(Object.keys(DEFAULT_RATES).map(key=>[key,centsAreValid(value?.[key])?value[key]:DEFAULT_RATES[key]]));
}
function estimate(cents,travel=true) {
  const net=cents+(travel?TRAVEL_CENTS:0);
  return {htva:formatRate(net),ttc:eur.format(Math.round(net*(100+ESTIMATE_VAT)/100)/100)};
}
module.exports={DEFAULT_RATES,TRAVEL_CENTS,ESTIMATE_VAT,parseRate,readRates,estimate,centsAreValid,formatRate};
