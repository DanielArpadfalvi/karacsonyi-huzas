'use strict';
// A jogi oldalakba beírja az üzemeltető adatait a config.js-ből.
(() => {
  const cfg = window.HUZAS_CONFIG || {};
  const fill = (selector, value) => document.querySelectorAll(selector).forEach(el => { el.textContent = value; });
  fill('[data-app]', cfg.appName || 'Ajándékhúzó');
  fill('[data-operator]', cfg.operator || '(az üzemeltető neve még nincs megadva)');
  fill('[data-updated]', cfg.updated || '');
  document.querySelectorAll('[data-contact]').forEach(el => {
    if (cfg.contact) {
      el.textContent = cfg.contact;
      el.href = `mailto:${cfg.contact}`;
    } else {
      el.textContent = '(az elérhetőség még nincs megadva)';
      el.removeAttribute('href');
    }
  });
  document.title = `${document.title} – ${cfg.appName || 'Ajándékhúzó'}`;
})();
