'use strict';

(() => {
  const scope='https://www.googleapis.com/auth/drive.file';
  let libraries;
  function load(src) {
    return new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src=src;
      script.async=true;
      script.referrerPolicy='origin';
      const timer=setTimeout(()=>{ script.remove();reject(new Error('charger')); },12000);
      script.onload=()=>{clearTimeout(timer);resolve();};
      script.onerror=()=>{clearTimeout(timer);script.remove();reject(new Error('charger'));};
      document.head.appendChild(script);
    });
  }
  function prepare() {
    if(!libraries) libraries=Promise.all([
      window.gapi ? undefined : load('https://apis.google.com/js/api.js'),
      window.google?.accounts?.oauth2 ? undefined : load('https://accounts.google.com/gsi/client'),
    ]).then(()=>new Promise((resolve,reject)=>{
      window.gapi.load('picker',{callback:resolve,onerror:reject,timeout:10000,ontimeout:reject});
    })).catch(e=>{libraries=null;throw e;});
    return libraries;
  }
  class TooLarge extends Error {}
  async function selectedFile(doc,token,max) {
    const id=doc?.id;
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new Error('identifiant');
    const req={headers:{Authorization:'Bearer '+token},cache:'no-store',credentials:'omit',
      referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(20000)};
    const resource='https://www.googleapis.com/drive/v3/files/'+id;
    const metadata=await fetch(resource+'?fields=name,mimeType,size&supportsAllDrives=true',req);
    if(!metadata.ok) throw new Error('accès');
    const {name,mimeType,size}=await metadata.json();
    if(mimeType!=='application/pdf'||typeof name!=='string') throw new Error('pdf');
    if(!/^\d+$/.test(String(size))||Number(size)>max) throw new TooLarge();
    const media=await fetch(resource+'?alt=media&supportsAllDrives=true',req);
    if(!media.ok||!media.body) throw new Error('accès');
    const reader=media.body.getReader(), chunks=[];
    let length=0;
    try {
      for(;;) {
        const {done,value}=await reader.read();
        if(done) break;
        length+=value.byteLength;
        if(length>max) { await reader.cancel(); throw new TooLarge(); }
        chunks.push(value);
      }
    } finally {reader.releaseLock();}
    const blob=new Blob(chunks,{type:'application/pdf'});
    if(await blob.slice(0,5).text()!=='%PDF-') throw new Error('pdf');
    const cleaned=name.replace(/[\/\\\u0000-\u001f\u007f]/g,'-').trim().slice(0,160).replace(/\.pdf$/i,'');
    return new File([blob],(cleaned||'Facture')+'.pdf',{type:'application/pdf'});
  }
  for(const button of document.querySelectorAll('[data-drive-pick]')) {
    const status=button.closest('[data-drive-field]')?.querySelector('[data-drive-status]');
    const input=button.form?.querySelector('input[type="file"]');
    if(!input||!status) continue;
    const max=Number(button.dataset.max);
    if(!Number.isSafeInteger(max)||max<1) continue;
    let loaded=false;
    const done=message=>{status.textContent=message;button.disabled=false;};
    const unavailable='Google Drive ne s’ouvre pas. Si tu es dans Home Assistant, essaie Batibot dans Safari, ou utilise Fichiers.';
    input.addEventListener('change',()=>{status.textContent='';});
    button.addEventListener('click',()=>{
      if(button.disabled) return;
      button.disabled=true;
      if(!window.isSecureContext||typeof DataTransfer!=='function') {
        return done('Le sélecteur Google Drive nécessite un navigateur compatible en HTTPS. Fichiers reste disponible.');
      }
      if(!loaded) {
        status.textContent='Préparation de Google Drive…';
        void prepare().then(()=>{
          loaded=true;
          done('Google Drive est prêt. Touche de nouveau le bouton pour choisir ton PDF.');
        }).catch(()=>done(unavailable));
        return;
      }
      status.textContent='Ouverture de Google Drive…';
      try {
        const client=window.google.accounts.oauth2.initTokenClient({
          client_id:button.dataset.client,scope,include_granted_scopes:false,
          error_callback:()=>done(unavailable),
          callback:response=>{
            if(response?.error||!response?.access_token) return done('Google Drive n’a pas été autorisé. Aucun fichier ajouté.');
            const p=window.google.picker, token=response.access_token;
            try {
              const view=new p.DocsView(p.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false).setMimeTypes('application/pdf');
              // The callback only prepares the local form. It never submits or deposits the file.
              new p.PickerBuilder().addView(view).setAppId(button.dataset.app).setDeveloperKey(button.dataset.key)
                .setOrigin(window.location.origin).setOAuthToken(token).setCallback(async selection=>{
                  const action=selection[p.Response.ACTION];
                  if(action===p.Action.CANCEL) return done('Sélection annulée.');
                  if(action!==p.Action.PICKED) return;
                  status.textContent='Lecture du PDF choisi…';
                  const original=Array.from(input.files);
                  try {
                    const file=await selectedFile(selection[p.Response.DOCUMENTS]?.[0],token,max);
                    if(input.files.length!==original.length||original.some((item,index)=>input.files[index]!==item)) {
                      return done('Tu as déjà choisi un autre fichier. Ce choix a été conservé.');
                    }
                    const transfer=new DataTransfer();
                    transfer.items.add(file);
                    input.files=transfer.files;
                    input.dispatchEvent(new Event('change',{bubbles:true}));
                    done('PDF sélectionné : '+file.name+'. Vérifie puis valide le formulaire.');
                  } catch(e) {
                    done(e instanceof TooLarge ? 'Ce PDF dépasse la limite de '+Math.floor(max/1048576)+' Mo.' :
                      'Impossible de lire ce PDF dans Google Drive. Tu peux toujours utiliser Fichiers.');
                  }
                }).build().setVisible(true);
            } catch {done(unavailable);}
          },
        });
        client.requestAccessToken({prompt:''});
      } catch {done(unavailable);}
    });
  }
})();
