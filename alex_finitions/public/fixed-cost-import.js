(function () {
  'use strict';
  for (const form of document.querySelectorAll('[data-candidate]')) {
    const button = form.querySelector('button');
    const status = form.querySelector('[data-candidate-status]');
    if (!button || !status) continue;
    const ignore=form.querySelector('[data-ignore-proposal]');
    ignore?.addEventListener('click',async ()=>{
      if(button.disabled)return;
      button.disabled=true;ignore.disabled=true;
      try{
        const body=new URLSearchParams({proposal:form.elements.proposal.value});
        const response=await fetch(ignore.dataset.ignoreProposal,{method:'POST',headers:{Accept:'application/json'},body});
        if(!response.ok)throw new Error();
        for(const field of form.querySelectorAll('input, button'))field.disabled=true;
        status.textContent='Proposition ignorée. Rien n’a été modifié.';
      }catch{
        status.textContent='Proposition non ignorée. Relance la comparaison.';
        button.disabled=false;ignore.disabled=false;
      }
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      const body = new URLSearchParams(new FormData(form));
      button.disabled = true;
      status.textContent = 'Enregistrement…';
      try {
        const response = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body });
        const result = await response.json();
        if (response.ok && result.ok) {
          status.textContent = form.dataset.savedLabel ? 'Changements enregistrés.' : 'Ajouté aux frais fixes.';
          button.textContent = form.dataset.savedLabel || 'Ajouté';
          for (const field of form.querySelectorAll('input, select')) field.disabled = true;
          return;
        }
        status.textContent = result.errors?.join(' ') || 'Ce frais n’a pas été enregistré.';
      } catch {
        status.textContent = 'Enregistrement non vérifié. Regarde tes frais fixes avant de réessayer.';
      }
      button.disabled = false;
    });
  }
})();
