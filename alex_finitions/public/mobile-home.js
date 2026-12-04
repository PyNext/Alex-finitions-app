(function () {
  const status = document.getElementById('mobile-connection');
  if (!status || typeof navigator.onLine !== 'boolean') return;
  function showConnection() {
    status.dataset.online = String(navigator.onLine);
    status.textContent = navigator.onLine ? 'En ligne' : 'Hors ligne';
    status.hidden = false;
  }
  window.addEventListener('online', showConnection);
  window.addEventListener('offline', showConnection);
  showConnection();
})();
