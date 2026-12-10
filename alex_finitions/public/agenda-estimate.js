'use strict';

(() => {
  const block=document.querySelector('[data-agenda-estimate]');
  const form=document.querySelector('.agenda-editor');
  if(!block||!form)return;
  const trigger=block.querySelector('button');
  const message=block.querySelector('[role=status]');
  trigger.hidden=false;
  trigger.addEventListener('click',()=>{
    const fields=form.elements;
    if(fields.chantier_id.value!==block.dataset.agendaProject) {
      message.textContent='Ce n’est plus le chantier de ce devis. Choisis les dates manuellement.';
      return;
    }
    const start=fields.start_day.value;
    const half=Number(fields.start_half.value);
    const count=Number(block.dataset.agendaEstimate);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(start)||![0,1].includes(half)||!Number.isInteger(count)||count<1)return;
    const day=new Date(start+'T00:00:00Z');
    const weekday=day.getUTCDay();
    const last=half+count-1;
    const offset=Math.floor(last/2);
    if(weekday<1||weekday+offset>5) {
      message.textContent='La durée ne tient pas avant le week-end. Tu peux répartir le travail en plusieurs créneaux.';
      return;
    }
    day.setUTCDate(day.getUTCDate()+offset);
    const end=day.toISOString().slice(0,10);
    if(end>fields.end_day.max)return;
    fields.end_day.value=end;
    fields.end_half.value=String(last%2);
    message.textContent='Date de fin recalculée. Vérifie les dates avant d’enregistrer.';
  });
})();
