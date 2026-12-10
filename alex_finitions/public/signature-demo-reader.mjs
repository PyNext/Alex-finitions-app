export async function showPdf(reader, engine, {pixelRatio=1}={}) {
  const { getDocument,GlobalWorkerOptions }=engine;
  const path=reader.dataset.enginePath;
  const status=reader.querySelector('[data-pdf-status]');
  const container=reader.querySelector('[data-pdf-pages]');
  const dom=reader.ownerDocument;
  GlobalWorkerOptions.workerSrc=path+'/pdf.worker.min.mjs';
  const task=getDocument({
    url:reader.dataset.pdfUrl,isEvalSupported:false,useWasm:false,
    enableXfa:false,stopAtErrors:true,
  });
  const doc=await task.promise;
  const ratio=Math.min(2,Math.max(1,pixelRatio||1));
  for(let n=1;n<=doc.numPages;n++){
    const page=await doc.getPage(n);
    const original=page.getViewport({scale:1});
    const width=Math.max(280,Math.min(800,container.clientWidth||680));
    const viewport=page.getViewport({scale:(width/original.width)*ratio});
    const figure=dom.createElement('figure');
    figure.className='pdf-sheet';
    const canvas=dom.createElement('canvas');
    canvas.width=Math.ceil(viewport.width);
    canvas.height=Math.ceil(viewport.height);
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label','Page '+n+' du devis. Texte accessible via « Ouvrir le PDF ».');
    await page.render({canvas,viewport}).promise;
    const caption=dom.createElement('figcaption');
    caption.textContent='Page '+n+' / '+doc.numPages;
    figure.append(canvas,caption);
    container.append(figure);
  }
  status.hidden=true;
}

if(typeof document!=='undefined'){
  const form=document.querySelector('[data-signing-form]');
  if(form){
    const button=form.querySelector('button[type=submit]');
    const check=()=>{button.disabled=form.elements.name.value.trim().length<2||!form.elements.accept.checked;};
    form.addEventListener('input',check);
    form.addEventListener('change',check);
    check();
  }
  const viewer=document.querySelector('[data-signing-pdf]');
  if(viewer){
    const status=viewer.querySelector('[data-pdf-status]');
    const path=viewer.dataset.enginePath;
    try{
      await showPdf(viewer,await import(path+'/pdf.min.mjs'),{pixelRatio:window.devicePixelRatio});
    }catch{
      status.hidden=false; // Le lien natif fourni par la page reste utilisable.
    }
  }
}
