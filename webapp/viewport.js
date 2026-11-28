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
  if (!(image instanceof HTMLImageElement)) return;
  if (image.dataset.fallbackApplied) return;
  if (image.classList.contains('avatar')) {
    image.dataset.fallbackApplied = '1';
    image.src = '/img/avatar-fallback.svg';
  } else if (image.classList.contains('premium-emoji')) {
    const icon = document.createElement('span');
    icon.textContent = image.closest('#settingsBtn') ? '⚙' : '🔍';
    icon.setAttribute('aria-hidden', 'true');
    image.replaceWith(icon);
  }
}, true);
