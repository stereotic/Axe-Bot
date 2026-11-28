// Не даём мобильному WebView менять масштаб, сохраняя прокрутку и свайпы.
document.addEventListener('touchmove', event => {
  if (event.touches.length > 1) event.preventDefault();
}, { passive: false });
for (const name of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick']) {
  document.addEventListener(name, event => event.preventDefault(), { passive: false });
}

// При сбое Telegram API показываем локальный аватар вместо пустого квадрата.
document.addEventListener('error', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.classList.contains('avatar')) return;
  if (image.dataset.fallbackApplied) return;
  image.dataset.fallbackApplied = '1';
  image.src = '/img/avatar-fallback.svg';
}, true);
