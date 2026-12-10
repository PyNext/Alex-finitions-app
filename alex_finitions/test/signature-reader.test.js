'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

test('le lecteur de signature affiche toutes les pages du PDF dans l’ordre et garde le lien de secours',async()=>{
  const {showPdf}=await import('../public/signature-demo-reader.mjs');
  const pages={clientWidth:375,children:[],append(el){this.children.push(el);}};
  const status={hidden:false,textContent:'Ouvre le PDF'};
  const createElement=tag=>({tag,children:[],setAttribute(key,value){this[key]=value;},append(...nodes){this.children.push(...nodes);}});
  const reader={dataset:{enginePath:'/devis-essai-lecteur',pdfUrl:'/devis-essai/x/devis.pdf'},ownerDocument:{createElement},
    querySelector:s=>s==='[data-pdf-status]'?status:pages};
  const shown=[];
  const opts={};
  const engine={
    GlobalWorkerOptions:{},
    getDocument(settings){
      Object.assign(opts,settings);
      return {promise:Promise.resolve({numPages:3,getPage:async n=>({
        getViewport:({scale})=>({width:600*scale,height:850*scale}),
        render:()=>{shown.push(n);return {promise:Promise.resolve()};},
      })})};
    },
  };
  await showPdf(reader,engine,{pixelRatio:3});
  assert.equal(engine.GlobalWorkerOptions.workerSrc,'/devis-essai-lecteur/pdf.worker.min.mjs');
  assert.equal(opts.isEvalSupported,false);
  assert.equal(opts.enableXfa,false);
  assert.deepEqual(shown,[1,2,3]);
  assert.deepEqual(pages.children.map(x=>x.children[1].textContent),['Page 1 / 3','Page 2 / 3','Page 3 / 3']);
  assert.ok(pages.children.every(x=>x.children[0].width===750));
  assert.equal(status.hidden,true);
});
