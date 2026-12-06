'use strict';
const form = document.querySelector('[data-vat-form]');
if (form) {
  const keys=['supplier','reference','day','gross','vat','job_reference'];
  form.querySelector('[data-vat-all]').addEventListener('click',()=>{
    form.elements.deductible.value=form.elements.vat.value;
  });
  const taxNote=form.querySelector('[data-vat-regime]');
  form.elements.vat_regime?.addEventListener('change',()=>{
    if(form.elements.vat_regime.value==='normal') return;
    if(form.elements.vat.value&&Number(form.elements.vat.value.replace(',','.'))!==0){
      taxNote.textContent='Vérifie le document : les montants de TVA doivent être zéro pour ce traitement.';
      return;
    }
    form.elements.vat.value='0,00';form.elements.deductible.value='0,00';
  });
  form.querySelector('[data-vat-suggest-rate]')?.addEventListener('click',()=>{
    const raw=form.elements.gross.value.trim().replace(',','.');
    if(form.elements.vat_regime.value!=='normal'||!/^\d{1,9}(?:\.\d{1,2})?$/.test(raw)||Number(raw)<=0){
      taxNote.textContent='Saisis le total TVAC de la facture et choisis TVA selon la facture.';
      return;
    }
    if(!form.elements.vat.value) form.elements.vat.value=(Math.round(Math.round(Number(raw)*100)*21/121)/100).toFixed(2).replace('.',',');
    taxNote.textContent='Vérifie ce montant sur la facture avant de confirmer la TVA déductible.';
  });
  const button=form.querySelector('[data-vat-read]');
  const message=form.querySelector('[data-vat-read-status]');
  button.addEventListener('click',async ()=>{
    const file=form.elements.document.files[0];
    const photo=form.querySelector('[data-vat-source-photo]')?.value;
    if(!file&&!photo){message.textContent='Choisis d’abord un justificatif.';return;}
    const data=new FormData();
    if(file) data.append('document',file);
    else { data.append('expense',form.elements.chantier_id.value); data.append('photo',photo); }
    button.disabled=true;message.textContent='Lecture locale en cours…';
    try {
      const response=await fetch(button.dataset.vatRead,{method:'POST',body:data});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error||'Lecture impossible.');
      let count=0;
      for(const key of keys) if(result[key]&&form.elements[key]&&!form.elements[key].value && (key!=='day'||result.day>=form.elements.day.min&&result.day<=form.elements.day.max)){
        form.elements[key].value=result[key];count++;
      }
      if(result.job_reference && form.elements.job_reference?.value) form.querySelector('[data-suggest-project]')?.click();
      message.textContent=count?'Champs proposés : vérifie-les sur la facture et complète la TVA déductible.':'Aucun nouveau champ lu avec certitude. Vérifie et complète la facture à la main.';
    } catch (error) { message.textContent=error.message||'Lecture impossible.'; }
    finally {button.disabled=false;}
  });
}
if(form?.elements.project_id) {
  const selector=form.elements.project_id;
  const category=form.elements.bucket;
  const matchBox=form.querySelector('[data-project-matches]');
  const suggest=form.querySelector('[data-suggest-project]');
  const fixed=form.elements.fixed_id;
  matchBox.addEventListener('click',event=>{
    const button=event.target.closest('[data-vat-project]');
    if(!button) return;
    selector.value=button.dataset.vatProject;
    if(selector.value) { category.value='chantier';fixed.value=''; }
    selector.focus();
  });
  category.addEventListener('change',()=>{
    if(category.value!=='chantier')selector.value='';
    if(category.value!=='frais_fixe')fixed.value='';
  });
  selector.addEventListener('change',()=>{
    if(selector.value) {category.value='chantier';fixed.value='';}
    else if(category.value==='chantier')category.value='a_classer';
  });
  fixed.addEventListener('change',()=>{if(fixed.value){category.value='frais_fixe';selector.value='';}});
  suggest.addEventListener('click',async ()=>{
    const reference=form.elements.job_reference.value.trim();
    if(!reference) {matchBox.textContent='Ajoute la référence indiquée sur la facture.';return;}
    suggest.disabled=true;
    matchBox.textContent='Recherche parmi les chantiers…';
    try {
      const result=await fetch(suggest.dataset.suggestProject,{method:'POST',body:new URLSearchParams({job_reference:reference})});
      if(!result.ok)throw new Error();
      const {matches}=await result.json();
      matchBox.textContent='';
      const hint=document.createElement('p');hint.className='hint';
      hint.textContent=matches.length?'Chantiers proposés. Sélectionne celui qui correspond :':'Aucun chantier proposé. Choisis-en un manuellement ou garde « À classer ».';
      matchBox.append(hint);
      if(!matches.length)return;
      const list=document.createElement('ul');list.className='vat-rows';matchBox.append(list);
      for(const row of matches) {
        const li=document.createElement('li'), info=document.createElement('div'), label=document.createElement('strong');
        label.textContent=row.name;info.append(label);
        for(const str of [[row.client,row.address,row.quote?'Devis '+row.quote:''].filter(Boolean).join(' · '),row.reason]) {
          const line=document.createElement('small');line.textContent=str;info.append(line);
        }
        const button=document.createElement(row.draftQuoteId?'a':'button');button.className='secondary';
        if(row.draftQuoteId) {
          button.className='btn secondary';button.href=suggest.dataset.projectCreate+'?devis='+encodeURIComponent(row.draftQuoteId);
          button.target='_blank';button.rel='noopener';button.textContent='Créer le chantier';
        } else {
          button.type='button';button.dataset.vatProject=String(row.id);button.textContent='Choisir';
        }
        li.append(info,button);list.append(li);
      }
    }catch{matchBox.textContent='Recherche impossible. Choisis dans la liste des chantiers.';}
    finally{suggest.disabled=false;}
  });
}
for(const button of document.querySelectorAll('[data-vat-check]')) button.addEventListener('click',async()=>{
  button.disabled=true;
  try {
    const response=await fetch(button.dataset.action,{method:'POST',body:new URLSearchParams({period:button.dataset.period,hash:button.dataset.vatCheck})});
    if(!response.ok) throw new Error();
    const label=document.createElement('small');label.textContent='Vérifié';button.replaceWith(label);
    const count=document.querySelector('[data-vat-count]');if(count)count.textContent=String(Math.max(0,Number(count.textContent)-1));
  }catch{button.disabled=false;button.textContent='Réessayer';}
});
