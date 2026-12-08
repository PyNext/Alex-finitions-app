(function () {
  'use strict';
  function refreshBankCount(area) {
    const count=area.querySelectorAll('[data-pending-bank-candidate]').length;
    const badge=area.querySelector('.proposal-badge');
    if(count && badge) {
      badge.textContent=count>99?'99+':String(count);
      badge.setAttribute('aria-label',count===1?'1 proposition':`${count} propositions`);
    } else badge?.remove();
    area.querySelector('[data-no-bank-candidates]').hidden=Boolean(count);
    area.querySelector('[data-bank-candidate-heading]').hidden=!count;
  }
  for (const form of document.querySelectorAll('[data-candidate]')) {
    const button = form.querySelector('button[type="submit"]');
    const status = form.querySelector('[data-candidate-status]');
    if (!button || !status) continue;
    const ignore=form.querySelector('[data-ignore-proposal]');
    const dismiss=form.querySelector('[data-dismiss-bank]');
    dismiss?.addEventListener('click',async ()=>{
      if(button.disabled)return;
      const wasFocused=document.activeElement===dismiss;
      button.disabled=dismiss.disabled=true;
      try {
        const response=await fetch(dismiss.dataset.dismissBank,{method:'POST',headers:{Accept:'application/json'},
          body:new URLSearchParams({candidate:dismiss.value})});
        if(!response.ok || !(await response.json()).ok)throw new Error();
        const area=form.closest('[data-bank-candidates]');
        const links=[...area.querySelectorAll('[data-dismiss-bank]:not(:disabled)')];
        form.remove();
        refreshBankCount(area);
        const feedback=area.querySelector('[data-bank-dismiss-status]');
        const review=document.createElement('a');
        review.href=area.dataset.ignoredUrl;
        review.textContent='Propositions ignorées';
        feedback.replaceChildren('Proposition ignorée. ',review);
        if(wasFocused)(links[0]||review).focus();
      } catch {
        form.closest('[data-bank-candidates]').querySelector('[data-bank-dismiss-status]').textContent='Proposition non ignorée. Réessaie ou rouvre les propositions.';
        button.disabled=dismiss.disabled=false;
      }
    });
    ignore?.addEventListener('click',async ()=>{
      if(button.disabled)return;
      button.disabled=true;ignore.disabled=true;
      try{
        const body=new URLSearchParams({proposal:form.elements.proposal.value});
        const response=await fetch(ignore.dataset.ignoreProposal,{method:'POST',headers:{Accept:'application/json'},body});
        if(!response.ok)throw new Error();
        const area=form.closest('[data-bank-candidates]');
        form.remove();
        refreshBankCount(area);
        area.querySelector('[data-bank-dismiss-status]').textContent='Proposition ignorée.';
      }catch{
        status.textContent='Proposition non ignorée. Rouvre les propositions.';
        button.disabled=false;ignore.disabled=false;
      }
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      const body = new URLSearchParams(new FormData(form));
      button.disabled = true;
      if(dismiss)dismiss.disabled=true;
      status.textContent = 'Enregistrement…';
      try {
        const response = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body });
        const result = await response.json();
        if (response.ok && result.ok) {
          status.textContent = form.dataset.savedLabel ? 'Changements enregistrés.' : 'Ajouté aux frais fixes.';
          button.textContent = form.dataset.savedLabel || 'Ajouté';
          for (const field of form.querySelectorAll('input, select')) field.disabled = true;
          form.removeAttribute('data-pending-bank-candidate');
          refreshBankCount(form.closest('[data-bank-candidates]'));
          return;
        }
        status.textContent = result.errors?.join(' ') || 'Ce frais n’a pas été enregistré.';
      } catch {
        status.textContent = 'Enregistrement non vérifié. Regarde tes frais fixes avant de réessayer.';
      }
      button.disabled = false;
      if(dismiss)dismiss.disabled=false;
    });
  }
  if(location.hash==='#fixed-cost-ignored') {
    const ignored=document.getElementById('fixed-cost-ignored');
    if(ignored)ignored.open=true;
  }
})();
