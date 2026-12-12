'use strict';

for(const grid of document.querySelectorAll('[data-agenda-swipe]')){
  let touch=null;
  let suppressClick=false;

  grid.addEventListener('pointerdown',event=>{
    if(event.pointerType!=='touch')return;
    if(!event.isPrimary){touch=null;return;}
    suppressClick=false;
    // Leave the screen edges to the browser or the phone's Back gesture.
    if(event.clientX<22||event.clientX>window.innerWidth-22)return;
    touch={id:event.pointerId,x:event.clientX,y:event.clientY};
  },{passive:true});

  grid.addEventListener('pointercancel',event=>{
    if(touch?.id===event.pointerId)touch=null;
  },{passive:true});

  grid.addEventListener('pointerup',event=>{
    if(touch?.id!==event.pointerId)return;
    const dx=event.clientX-touch.x,dy=event.clientY-touch.y;
    touch=null;
    if(Math.abs(dx)<55||Math.abs(dx)<1.5*Math.abs(dy))return;
    const link=document.querySelector(dx<0?'a[data-agenda-next]':'a[data-agenda-previous]');
    // A long swipe must never accidentally open a date when the range ends.
    suppressClick=true;
    setTimeout(()=>{suppressClick=false;},400);
    if(link)window.location.assign(link.href);
  },{passive:true});

  grid.addEventListener('click',event=>{
    if(suppressClick){event.preventDefault();event.stopPropagation();}
  },true);
}

for(const clock of document.querySelectorAll('[data-agenda-clock]')){
  // Open near the working day without truncating earlier or later hours.
  clock.scrollTop=clock.scrollHeight*7/24;
}
