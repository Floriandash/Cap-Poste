/* Tâches de fond (recherche, lecture dans le navigateur) : met à jour la carte et la pastille sur place, sans recharger la page.
 * Servi par /static/search.js, chargé seulement pendant une tâche. Sans JavaScript, l'accueil se recharge tout seul. */
(function () {
  'use strict';
  var pill = document.getElementById('bgjob');
  var card = document.querySelector('[data-bg-card]');
  var readCard = document.querySelector('[data-bg-reading]');
  var misses = 0;
  if (!pill && !card && !readCard) return;

  function all(name) { return document.querySelectorAll('[data-bg="' + name + '"]'); }
  function text(name, v) { all(name).forEach(function (el) { if (v !== undefined && el.textContent !== String(v)) el.textContent = v; }); }

  /** Fin de tâche sur une page qui affiche le résultat : rechargée seulement si vous n'êtes pas en train de lire plus bas ou d'écrire. */
  function refresh(label) {
    var a = document.activeElement;
    var busy = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
    if (window.scrollY < 300 && !busy) { location.reload(); return; }
    var link = document.createElement('a');
    link.className = 'bgjob done';
    link.href = location.href.split('#')[0];
    link.textContent = label + ' : afficher';
    document.body.appendChild(link);
  }

  function apply(j) {
    if (j.running) {
      text('percent', j.percent);
      text('line', j.line);
      text('eta', j.eta);
      all('bar').forEach(function (el) {
        var i = el.querySelector('i'); var b = el.querySelector('[role=progressbar]');
        if (i) i.style.width = j.percent + '%';
        if (b) b.setAttribute('aria-valuenow', j.percent);
      });
      all('detail').forEach(function (el) { el.innerHTML = j.detail; }); // HTML produit et échappé par ce serveur
    }
    if (j.reading) text('reading', j.reading);
    if (card && !j.running) { card = null; refresh(j.pill || 'Recherche terminée'); return false; }
    if (readCard && !j.reading) { readCard = null; refresh('Lecture terminée'); return false; }
    if (pill) {
      text('pill', j.pill);
      if (j.percent !== undefined) pill.style.setProperty('--p', j.percent);
      if (!j.active) { pill.classList.add('done'); pill.querySelector('i').textContent = j.bad ? '!' : '✓'; pill.classList.toggle('bad', Boolean(j.bad)); pill.href = j.href || '/'; }
    }
    return j.active;
  }

  function poll() {
    if (document.hidden) { setTimeout(poll, 1500); return; }
    fetch('/recherche/etat', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      misses = 0;
      if (apply(j)) setTimeout(poll, 1500);
    }).catch(function () { misses += 1; if (misses < 20) setTimeout(poll, 3000); });
  }
  setTimeout(poll, 1000);
})();
