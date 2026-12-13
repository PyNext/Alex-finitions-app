'use strict';

const listKeys=Object.freeze({
  '/clients':['type','q'],
  '/devis':['statut','q'],
  '/factures':['statut','q'],
  '/articles':[],
});
const origin='https://batibot.invalid';

function listReturn(path, values={}) {
  const params=new URLSearchParams();
  for(const key of listKeys[path]||[]){
    const value=values[key];
    if(typeof value==='string'&&value&&value.length<=160&&!/[\x00-\x1f\x7f]/.test(value))params.set(key,value);
  }
  return path+(params.size?'?'+params:'');
}

function safeSaveReturn(raw, areas) {
  if(typeof raw!=='string'||raw.length>700||!/^\/(?!\/)/.test(raw)||/[\\\x00-\x20\x7f]/.test(raw))return '';
  try{
    const url=new URL(raw,origin);
    if(url.origin!==origin||url.username||url.password||!areas.includes(url.pathname))return '';
    if(url.pathname==='/agenda/demandes')return url.pathname+(/^#demande-[1-9]\d{0,14}$/.test(url.hash)?url.hash:'');
    if(!Object.hasOwn(listKeys,url.pathname))return '';
    return listReturn(url.pathname,Object.fromEntries(url.searchParams));
  }catch{return '';}
}
module.exports={listReturn,safeSaveReturn};
