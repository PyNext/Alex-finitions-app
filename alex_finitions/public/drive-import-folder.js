'use strict';

(() => {
  for(const field of document.querySelectorAll('[data-drive-import-folder]')) {
    const open=field.querySelector('[data-folder-open]'),accept=field.querySelector('[data-folder-accept]'),
      close=field.querySelector('[data-folder-close]'),panel=field.querySelector('[data-folder-panel]'),
      list=field.querySelector('[data-folder-list]'),status=field.querySelector('[data-folder-status]'),
      input=open.form?.querySelector('input[type="file"]');
    if(!input)continue;
    const multi=input.multiple, cap=multi?5:1, max=Number(field.dataset.max), route=field.dataset.route;
    let items=[],generation=0,busy=false;
    const selected=()=>Array.from(list.querySelectorAll('input:checked')).map(x=>items[Number(x.value)]);
    const update=()=>{const n=selected().length;accept.disabled=busy||!n||n>cap;
      if(!busy)status.textContent=n>cap?'Choisis au maximum cinq fichiers.':'';};
    function hide(){generation++;busy=false;open.setAttribute('aria-expanded','false');panel.hidden=true;open.disabled=false;}
    async function read(url){
      const response=await fetch(url,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(18000)});
      if(!response.ok)throw Error();
      return response;
    }
    open.addEventListener('click',async()=>{
      if(panel.hidden===false){hide();status.textContent='';return;}
      if(typeof DataTransfer!=='function'){status.textContent='Utilise Fichiers sur cet appareil.';return;}
      const token=++generation;
      list.replaceChildren();items=[];busy=true;update();panel.hidden=false;open.setAttribute('aria-expanded','true');
      status.textContent='Ouverture du dossier Drive…';
      try{
        const result=await (await read(route)).json();
        if(token!==generation)return;
        items=result.files;
        items.forEach((file,index)=>{
          const label=document.createElement('label'),choice=document.createElement('input');
          choice.type=multi?'checkbox':'radio';choice.value=String(index);
          choice.addEventListener('change',()=>{
            if(!multi&&choice.checked) for(const it of list.querySelectorAll('input:checked'))if(it!==choice)it.checked=false;
            update();
          });
          label.append(choice,document.createTextNode(' '+file.name));
          list.append(label);
        });
        busy=false;update();
        if(!items.length)status.textContent='Aucun fichier compatible dans Imports Batibot.';
        else if(result.more)status.textContent='Seuls les fichiers les plus récents sont affichés.';
      }catch{if(token===generation){hide();status.textContent='Le dossier Drive est inaccessible. Tu peux toujours utiliser Fichiers.';}}
    });
    accept.addEventListener('click',async()=>{
      const files=selected();if(busy||!files.length||files.length>cap)return;
      const token=++generation,previous=Array.from(input.files);
      busy=true;update();status.textContent='Lecture des fichiers choisis…';
      try {
        const transfer=new DataTransfer();
        for(const file of files) {
          if(!/^[\w-]{8,200}$/.test(file.id))throw Error();
          const response=await read(route+'/'+file.id+'?file=1');
          const blob=await response.blob();
          if(!blob.size||blob.size>max)throw Error();
          if(token!==generation)return;
          transfer.items.add(new File([blob],file.name,{type:blob.type}));
        }
        if(input.files.length!==previous.length||previous.some((item,index)=>item!==input.files[index])) {
          hide();status.textContent='Ton choix dans Fichiers a été conservé.';return;
        }
        input.files=transfer.files;
        input.dispatchEvent(new Event('change',{bubbles:true}));
        hide();status.textContent=files.map(x=>x.name).join(', ')+' · Vérifie puis valide le formulaire.';
      }catch{if(token===generation){busy=false;update();status.textContent='Impossible de lire la sélection. Aucun fichier ajouté.';}}
    });
    close.addEventListener('click',()=>{hide();status.textContent='';});
  }
})();
