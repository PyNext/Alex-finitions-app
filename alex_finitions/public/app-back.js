(() => {
  'use strict';
  const base = document.currentScript?.dataset.appBase || '';
  const appPath = /^\/(?:$|(?:menu|a-faire|agenda|documents-octopus|clients|devis|factures|chantiers|articles|reglages|frais-fixes|solde|banque|tva-estimee|achats-peppol|achats-hors-peppol|connexion-octopus)(?:\/|$))/;
  const key = 'batibot-back-v1:' + base, stateKey = 'batibotRoute';
  function local(value) {
    if(typeof value !== 'string' || !value || value.length > 2000) return '';
    try {
      const url = new URL(value,location.origin);
      if(url.origin !== location.origin || url.username || url.password) return '';
      if(base && url.pathname !== base && !url.pathname.startsWith(base+'/')) return '';
      if(!appPath.test(url.pathname.slice(base.length) || '/')) return '';
      return url.pathname+url.search+url.hash;
    } catch { return ''; }
  }
  const read = () => { try { return JSON.parse(sessionStorage.getItem(key)) || {}; } catch { return {}; } };
  const write = data => { try { sessionStorage.setItem(key,JSON.stringify(data)); } catch {} };
  const withoutHash = href => href.split('#')[0];
  const comparable = href => {
    const url = new URL(href,location.origin);
    for (const param of ['ok','zone','rattache','equipe','envoye','modifications','reglages','duree','enregistre']) url.searchParams.delete(param);
    url.searchParams.sort();
    return url.pathname+url.search;
  };
  const validBack = back => back && local(back.url) ? {
    url:local(back.url), native:back.native===true, older:Array.isArray(back.older)?back.older.map(local).filter(Boolean).slice(0,20):[],
  } : null;
  let url = local(location.href);
  if(!url) return;
  const recent = read(), prior = local(recent.url), referrer = local(document.referrer);
  const storedState = history.state?.[stateKey];
  let back = null;
  if(local(storedState?.url) && withoutHash(storedState.url) === withoutHash(url)) {
    back = validBack(storedState.back);
  } else if (recent.returning?.target===withoutHash(url)) {
    const [target,...older] = (Array.isArray(recent.returning.older)?recent.returning.older:[]).map(local).filter(Boolean);
    back = target ? {url:target,native:false,older} : null;
  } else if(prior && referrer && withoutHash(prior)===withoutHash(referrer)) {
    const previousBack = validBack(recent.back);
    if(comparable(prior) === comparable(url)) {
      back = previousBack && {...previousBack,native:false};
    } else if(previousBack&&comparable(previousBack.url)===comparable(url)) {
      // Save returns to the screen that launched the editor. Skip that editor
      // when the user next presses Back from the restored screen.
      const [target,...older]=previousBack.older;
      back=target?{url:target,native:false,older}:null;
    } else {
      back = {url:prior,native:true,older:previousBack?[previousBack.url,...previousBack.older].slice(0,20):[]};
    }
  }
  function remember() {
    url = local(location.href);
    if(!url) return;
    try { history.replaceState({...history.state,[stateKey]:{url,back}},''); } catch {}
    write({url,back});
  }
  remember();
  window.addEventListener('pageshow',remember);
  window.addEventListener('hashchange',remember);
  const arrow = document.querySelector('.mobile-screen-back');
  if(!arrow || !back || withoutHash(back.url)===withoutHash(url)) return;
  arrow.href = back.url;
  arrow.addEventListener('click',event => {
    if(event.defaultPrevented || event.button!==0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if(back.native && history.length>1) history.back();
    else {
      write({returning:{target:withoutHash(back.url),older:back.older}});
      location.replace(back.url);
    }
  });
})();
