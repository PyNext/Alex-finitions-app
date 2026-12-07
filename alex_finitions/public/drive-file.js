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
  const csvMimes=['text/csv','application/csv','application/vnd.ms-excel','text/plain'];
  const formats={
    pdf:{mimes:['application/pdf'],extension:'.pdf',name:'Facture',mime:'application/pdf',label:'PDF'},
    csv:{mimes:csvMimes,extension:'.csv',name:'Extrait-bancaire',mime:'text/csv',label:'CSV'},
  };
  async function selectedFile(doc,token,max,format) {
    const id=doc?.id;
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new Error('identifiant');
    const req={headers:{Authorization:'Bearer '+token},cache:'no-store',credentials:'omit',
      referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(20000)};
    const resource='https://www.googleapis.com/drive/v3/files/'+id;
    const metadata=await fetch(resource+'?fields=name,mimeType,size&supportsAllDrives=true',req);
    if(!metadata.ok) throw new Error('accès');
    const {name,mimeType,size}=await metadata.json();
    if(typeof name!=='string'||!format.mimes.includes(mimeType)||
      (format.extension==='.csv'&&!name.toLowerCase().endsWith('.csv'))) throw new Error('format');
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
    const blob=new Blob(chunks,{type:format.mime});
    if(!length||(format.extension==='.pdf'&&await blob.slice(0,5).text()!=='%PDF-')) throw new Error('format');
    if(format.extension==='.csv') {
      const prefix=new Uint8Array(await blob.slice(0,4096).arrayBuffer());
      // Support text exports, including valid UTF-16 BOMs, but never archives or native spreadsheets by extension alone.
      const utf16=(prefix[0]===0xff&&prefix[1]===0xfe)||(prefix[0]===0xfe&&prefix[1]===0xff);
      if(!utf16&&prefix.some(b=>b===0||(b<32&&b!==9&&b!==10&&b!==13))) throw new Error('format');
    }
    const cleaned=name.replace(/[\/\\\u0000-\u001f\u007f]/g,'-').trim().slice(0,160);
    const stem=cleaned.toLowerCase().endsWith(format.extension)?cleaned.slice(0,-format.extension.length):cleaned;
    return new File([blob],(stem||format.name)+format.extension,{type:format.mime});
  }
  for(const button of document.querySelectorAll('[data-drive-pick]')) {
    const status=button.closest('[data-drive-field]')?.querySelector('[data-drive-status]');
    const input=button.form?.querySelector('input[type="file"]');
    if(!input||!status) continue;
    const max=Number(button.dataset.max);
    const isCsv=button.dataset.format==='csv', format=isCsv?formats.csv:formats.pdf;
    const maxFiles=isCsv&&input.multiple?5:1;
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
          done('Google Drive est prêt. Touche de nouveau le bouton pour choisir '+(isCsv?'tes CSV.':'ton PDF.'));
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
              const view=new p.DocsView(p.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false).setMimeTypes(format.mimes.join(','));
              // The callback only prepares the local form. It never submits or deposits the file.
              const picker=new p.PickerBuilder();
              if(maxFiles>1) picker.enableFeature(p.Feature.MULTISELECT_ENABLED);
              picker.addView(view).setAppId(button.dataset.app).setDeveloperKey(button.dataset.key)
                .setOrigin(window.location.origin).setOAuthToken(token).setCallback(async selection=>{
                  const action=selection[p.Response.ACTION];
                  if(action===p.Action.CANCEL) return done('Sélection annulée.');
                  if(action!==p.Action.PICKED) return;
                  const docs=selection[p.Response.DOCUMENTS];
                  if(!Array.isArray(docs)||!docs.length||docs.length>maxFiles) return done('Choisis '+(maxFiles===1?'un seul fichier.':'jusqu’à cinq CSV.'));
                  status.textContent='Lecture '+(isCsv?'des CSV choisis…':'du PDF choisi…');
                  const original=Array.from(input.files);
                  try {
                    const files=[];
                    const seen=new Set();
                    for(const doc of docs) {
                      if(seen.has(doc?.id)) throw new Error('doublon');
                      seen.add(doc?.id);
                      files.push(await selectedFile(doc,token,max,format));
                    }
                    if(input.files.length!==original.length||original.some((item,index)=>input.files[index]!==item)) {
                      return done('Tu as déjà choisi un autre fichier. Ce choix a été conservé.');
                    }
                    const transfer=new DataTransfer();
                    for(const file of files) transfer.items.add(file);
                    input.files=transfer.files;
                    input.dispatchEvent(new Event('change',{bubbles:true}));
                    done(format.label+(files.length===1?' sélectionné : ':' sélectionnés : ')+files.map(file=>file.name).join(', ')+'. Vérifie puis valide le formulaire.');
                  } catch(e) {
                    done(e instanceof TooLarge ? 'Un fichier dépasse la limite de '+Math.floor(max/1048576)+' Mo.' :
                      'Impossible de lire '+(isCsv?'cette sélection de CSV':'ce PDF')+' dans Google Drive. Tu peux toujours utiliser Fichiers.');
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
