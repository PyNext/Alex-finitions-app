const inline = document.getElementById('devis-preview');
const peppolPdf = document.querySelector('[data-peppol-pdf]');
if (peppolPdf) showPdf(peppolPdf);
const standalone = document.querySelector('.quote-mobile-pdf');
if (inline) {
  const form = inline.closest('form');
  let stop;
  function sync() {
    if (!inline.hidden && !stop) stop = showPdf(inline, form);
    if (inline.hidden && stop) {
      stop();
      stop = null;
    }
  }
  new MutationObserver(sync).observe(inline, { attributes: true, attributeFilter: ['hidden'] });
  sync();
}
if (standalone) {
  const mobile = window.matchMedia('(max-width: 999px)');
  function start() {
    if (!mobile.matches) return;
    mobile.removeEventListener('change', start);
    showPdf(standalone);
  }
  mobile.addEventListener('change', start);
  start();
}

function showPdf(viewer, form) {
  // A fast tab change may leave a cancelled render briefly in flight.
  // Give each session its own canvas so it cannot overwrite the next one.
  const oldCanvas = viewer.querySelector('[data-pdf-canvas]');
  const canvas = oldCanvas.cloneNode(false);
  canvas.hidden = true;
  canvas.width = canvas.height = 0;
  oldCanvas.replaceWith(canvas);
  const controls = viewer.querySelector('[data-pdf-controls]');
  const label = viewer.querySelector('[data-pdf-page]');
  const message = viewer.querySelector('[data-pdf-message]');
  const previous = viewer.querySelector('[data-pdf-prev]');
  const next = viewer.querySelector('[data-pdf-next]');
  const actions = viewer.querySelector('[data-pdf-actions]');
  const abort = new AbortController();
  let loading, pdf, objectUrl, shown = 0, busy = false;

  function fail(detail) {
    if (abort.signal.aborted) return;
    canvas.hidden = controls.hidden = true;
    message.textContent = detail || viewer.dataset.pdfFallback || (actions?.hidden
      ? 'Impossible de charger l’aperçu. Réessaie dans l’onglet Visualisation.'
      : 'Aperçu indisponible. Tu peux toujours ouvrir le PDF en plein écran.');
    message.hidden = false;
    if (loading) void loading.destroy().catch(() => {});
  }

  async function render(number) {
    if (abort.signal.aborted || busy || !pdf || number < 1 || number > pdf.numPages) return;
    busy = true;
    controls.setAttribute('aria-busy', 'true');
    try {
      const page = await pdf.getPage(number);
      if (abort.signal.aborted) return;
      const fullSize = page.getViewport({ scale: 1 });
      const width = Math.min(800, viewer.clientWidth || 400);
      const viewport = page.getViewport({
        scale: Math.min(width * Math.min(window.devicePixelRatio || 1, 2) / fullSize.width, 2400 / Math.max(fullSize.width, fullSize.height)),
      });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      if (abort.signal.aborted) return;
      page.cleanup();
      shown = number;
      label.textContent = 'Page ' + number + ' / ' + pdf.numPages;
      canvas.setAttribute('aria-label', 'Page ' + number + (viewer.dataset.pdfLabel || ' du devis'));
      previous.disabled = number === 1;
      next.disabled = number === pdf.numPages;
      message.hidden = true;
      canvas.hidden = false;
      controls.hidden = pdf.numPages < 2;
    } catch {
      fail();
    } finally {
      if (!abort.signal.aborted) controls.removeAttribute('aria-busy');
      busy = false;
    }
  }

  async function start() {
    controls.hidden = true;
    message.textContent = 'Chargement du PDF…';
    message.hidden = false;
    if (actions) actions.hidden = true;
    try {
      let source;
      if (form) {
        const response = await fetch(viewer.dataset.pdfPost, {
          method: 'POST', body: new URLSearchParams(new FormData(form)), signal: abort.signal,
        });
        const type = response.headers.get('content-type') || '';
        if (response.status === 400 && type.includes('application/json')) {
          const { errors } = await response.json();
          return fail(errors.join(' '));
        }
        if (!response.ok || !type.includes('application/pdf')) return fail();
        const blob = await response.blob();
        if (abort.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        viewer.querySelector('[data-pdf-open]').href = objectUrl;
        const download = viewer.querySelector('[data-pdf-download]');
        download.href = objectUrl;
        download.download = viewer.dataset.filename;
        actions.hidden = false;
        source = { data: new Uint8Array(await blob.arrayBuffer()) };
      } else if (viewer.hasAttribute('data-peppol-pdf')) {
        const response = await fetch(viewer.dataset.pdf, {signal:abort.signal,cache:'no-store'});
        if(!response.ok || response.headers.get('content-type')?.split(';')[0]!=='application/pdf') return fail();
        source = { data: new Uint8Array(await response.arrayBuffer()) };
      } else {
        source = { url: viewer.dataset.pdf };
      }
      const engine = viewer.dataset.engine + '/';
      const { getDocument, GlobalWorkerOptions } = await import(engine + 'pdf.min.mjs');
      if (abort.signal.aborted) return;
      GlobalWorkerOptions.workerSrc = engine + 'pdf.worker.min.mjs';
      loading = getDocument({
        ...source, standardFontDataUrl: engine + 'fonts/', isEvalSupported: false, useWasm: false, maxImageSize: 16000000,
      });
      pdf = await loading.promise;
      if (!abort.signal.aborted) await render(1);
    } catch {
      fail();
    }
  }

  previous.addEventListener('click', () => render(shown - 1), { signal: abort.signal });
  next.addEventListener('click', () => render(shown + 1), { signal: abort.signal });
  void start();
  return () => {
    abort.abort();
    controls.removeAttribute('aria-busy');
    if (loading) void loading.destroy().catch(() => {});
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  };
}
