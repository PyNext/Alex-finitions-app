'use strict';

document.getElementById('agenda-copy')?.addEventListener('click',async()=>{
  const input=document.getElementById('agenda-client-link');
  const status=document.getElementById('agenda-copy-notice');
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent='Lien copié.';
  }catch{
    input.focus();
    input.select();
    input.setSelectionRange(0,input.value.length);
    status.textContent='Le lien est sélectionné. Choisis Copier.';
  }
});
