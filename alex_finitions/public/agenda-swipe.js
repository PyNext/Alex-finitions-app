'use strict';

const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
const swipeKey='batibot-agenda-slide';
const slide=(x)=>'translate3d('+x+'px,0,0)';

for(const grid of document.querySelectorAll('[data-agenda-swipe]')){
  const surface=grid.querySelector('[data-agenda-slide]')||grid;
  let touch=null, suppressClick=false, moving=false, animation=null;
  const clear=()=>{animation?.cancel();animation=null;surface.style.transform='';};
  const paint=x=>{surface.style.transform=slide(x);};
  const width=()=>grid.getBoundingClientRect().width;
  const arrow=x=>document.querySelector(x<0?'a[data-agenda-next]':'a[data-agenda-previous]');
  const frame=(from,to,ms,done,hold=false)=>{
    clear();
    if(reducedMotion.matches||typeof surface.animate!=='function'){done();return;}
    const run=animation=surface.animate([{transform:slide(from)},{transform:slide(to)}],
      {duration:ms,easing:'cubic-bezier(.22,.7,.25,1)',fill:'forwards'});
    run.onfinish=()=>{if(animation===run){if(!hold)clear();done();}};
  };
  window.addEventListener('pageshow',event=>{
    if(event.persisted){clear();moving=false;touch=null;suppressClick=false;}
  });
  // Only an anchor and a direction are carried into the next page, never the sharing link.
  try{
    const travel=JSON.parse(sessionStorage.getItem(swipeKey)||'null');
    sessionStorage.removeItem(swipeKey);
    if(travel&&travel.query===location.search&&Date.now()-travel.time<3000&&[1,-1].includes(travel.direction))
      frame(-travel.direction*width()*.42,0,200,()=>{});
  }catch{}

  grid.addEventListener('pointerdown',event=>{
    if(event.pointerType!=='touch'||moving)return;
    if(!event.isPrimary){if(touch?.drag)clear();touch=null;return;}
    suppressClick=false;
    // Leave the screen edges to the browser or the phone's Back gesture.
    if(event.clientX<22||event.clientX>window.innerWidth-22)return;
    touch={id:event.pointerId,x:event.clientX,y:event.clientY,drag:false,offset:0};
  },{passive:true});

  grid.addEventListener('pointermove',event=>{
    if(touch?.id!==event.pointerId)return;
    const dx=event.clientX-touch.x,dy=event.clientY-touch.y;
    if(!touch.drag){
      if(Math.abs(dy)>9&&Math.abs(dy)>Math.abs(dx)){touch=null;return;}
      if(Math.abs(dx)<9||Math.abs(dx)<1.5*Math.abs(dy))return;
      touch.drag=true;
      clear();
    }
    const limit=width()*.8;
    touch.offset=Math.max(-limit,Math.min(limit,arrow(dx)?dx:dx*.28));
    if(!reducedMotion.matches)paint(touch.offset);
  },{passive:true});

  grid.addEventListener('pointercancel',event=>{
    if(touch?.id!==event.pointerId)return;
    const {drag,offset}=touch;
    touch=null;
    if(drag)frame(offset,0,160,()=>{});
  },{passive:true});

  grid.addEventListener('pointerup',event=>{
    if(touch?.id!==event.pointerId)return;
    const dx=event.clientX-touch.x,dy=event.clientY-touch.y,{drag,offset}=touch;
    touch=null;
    const completed=Math.abs(dx)>=55&&(drag||Math.abs(dx)>=1.5*Math.abs(dy));
    if(!drag&&!completed)return;
    // Never open a date when finishing or cancelling a swipe.
    suppressClick=true;
    setTimeout(()=>{suppressClick=false;},400);
    const link=completed&&arrow(dx);
    if(!link){frame(offset,0,160,()=>{});return;}
    moving=true;
    const direction=Math.sign(dx);
    frame(offset,direction*Math.min(width(),Math.max(Math.abs(offset),width()*.82)),150,()=>{
      try{sessionStorage.setItem(swipeKey,JSON.stringify({query:new URL(link.href).search,direction,time:Date.now()}));}catch{}
      window.location.assign(link.href);
    },true);
  },{passive:true});

  grid.addEventListener('click',event=>{
    if(suppressClick||moving){event.preventDefault();event.stopPropagation();}
  },true);
}

for(const clock of document.querySelectorAll('[data-agenda-clock]')){
  // Open near the working day without truncating earlier or later hours.
  clock.scrollTop=clock.scrollHeight*7/24;
}
