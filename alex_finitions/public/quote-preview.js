const viewer = document.querySelector('.quote-mobile-pdf');
const mobile = window.matchMedia('(max-width: 999px)');
if (viewer) {
  function start() {
    if (!mobile.matches) return;
    mobile.removeEventListener('change', start);
    showPdf(viewer);
  }
  mobile.addEventListener('change', start);
  start();
}

async function showPdf(viewer) {
  const canvas = viewer.querySelector('[data-pdf-canvas]');
  const controls = viewer.querySelector('[data-pdf-controls]');
  const label = viewer.querySelector('[data-pdf-page]');
  const message = viewer.querySelector('[data-pdf-message]');
  const previous = viewer.querySelector('[data-pdf-prev]');
  const next = viewer.querySelector('[data-pdf-next]');
  let loading, pdf, shown = 0, busy = false;

  function fail() {
    canvas.hidden = controls.hidden = true;
    canvas.width = canvas.height = 0;
    message.textContent = 'Aperçu indisponible. Tu peux toujours ouvrir le PDF en plein écran.';
    message.hidden = false;
    if (loading) void loading.destroy().catch(() => {});
  }

  async function render(number) {
    if (busy || !pdf || number < 1 || number > pdf.numPages) return;
    busy = true;
    // Keep focus on the pagination button when changing pages.
    controls.setAttribute('aria-busy', 'true');
    try {
      const page = await pdf.getPage(number);
      const fullSize = page.getViewport({ scale: 1 });
      const width = Math.min(800, viewer.clientWidth || 400);
      const viewport = page.getViewport({
        scale: width * Math.min(window.devicePixelRatio || 1, 2) / fullSize.width,
      });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      page.cleanup();
      shown = number;
      label.textContent = 'Page ' + number + ' / ' + pdf.numPages;
      canvas.setAttribute('aria-label', 'Page ' + number + ' du devis');
      previous.disabled = number === 1;
      next.disabled = number === pdf.numPages;
      message.hidden = true;
      canvas.hidden = false;
      controls.hidden = pdf.numPages < 2;
    } catch {
      fail();
    } finally {
      controls.removeAttribute('aria-busy');
      busy = false;
    }
  }

  message.textContent = 'Chargement du PDF…';
  message.hidden = false;
  try {
    const engine = viewer.dataset.engine + '/';
    const { getDocument, GlobalWorkerOptions } = await import(engine + 'pdf.min.mjs');
    GlobalWorkerOptions.workerSrc = engine + 'pdf.worker.min.mjs';
    loading = getDocument({
      url: viewer.dataset.pdf, standardFontDataUrl: engine + 'fonts/',
      isEvalSupported: false, useWasm: false,
    });
    pdf = await loading.promise;
    previous.addEventListener('click', () => render(shown - 1));
    next.addEventListener('click', () => render(shown + 1));
    await render(1);
  } catch {
    fail();
  }
}
