'use strict';

document.getElementById('agenda-copy')?.addEventListener('click',async()=>{
  const input=document.getElementById('agenda-client-link');
  const status=document.getElementById('agenda-copy-notice');
  let copied=false;
  try {
    await navigator.clipboard.writeText(input.value);
    copied=true;
  }catch{
    input.hidden=false;
    input.focus();
    input.select();
    input.setSelectionRange(0,input.value.length);
    try { copied=Boolean(document.execCommand('copy')); }catch { /* The selected link can still be copied manually. */ }
  }
  input.hidden=copied;
  status.hidden=false;
  status.textContent=copied?'Lien copié.':'Copie le lien sélectionné.';
});
