/* Script commun de l'interface (servi par /static/app.js, chargé seulement par les pages qui en ont besoin).
 * Aucune dépendance. Chaque comportement a un repli sans JavaScript (formulaires classiques). */
(function () {
  'use strict';
  var csrf = function () { var i = document.querySelector('input[name=_csrf]'); return i ? i.value : ''; };

  /** POST urlencodé avec le jeton CSRF ; renvoie le JSON du serveur. */
  function post(path, data) {
    var b = new URLSearchParams();
    b.set('_csrf', csrf());
    Object.keys(data || {}).forEach(function (k) { if (data[k] !== undefined && data[k] !== null) b.set(k, data[k]); });
    return fetch(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-requested-with': 'app' }, body: b })
      .then(function (r) { return r.json().catch(function () { return { ok: false, message: 'Réponse illisible' }; }); })
      .catch(function () { return { ok: false, message: 'Le serveur ne répond pas' }; });
  }
  window.CAND = { post: post, csrf: csrf };

  // formulaires qui demandent une confirmation (refus, archivage…)
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f && f.dataset && f.dataset.confirm && !window.confirm(f.dataset.confirm)) e.preventDefault();
  });
  // boutons qui demandent une confirmation (suppression d'une liste, d'une note…)
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button[data-confirm]') : null;
    if (b && !window.confirm(b.dataset.confirm)) e.preventDefault();
  });
  // listes déroulantes qui valident toutes seules (changement de vue, de filtre)
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || !t.matches || !t.form) return;
    if (t.matches('select[data-autosubmit]')) t.form.submit();
    // un fichier choisi part aussitôt : le bouton reste grisé pendant l'envoi
    else if (t.matches('input[type=file][data-autosubmit]') && t.files && t.files.length) { t.form.classList.add('busy'); t.form.submit(); }
  });
  // boutons « Copier » (écran « À valider », dépôt sur un site) : copie le texte relu, sans rien soumettre
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button[data-copy]') : null;
    if (!b) return;
    var src = document.getElementById(b.dataset.copy);
    if (!src || !navigator.clipboard) return;
    navigator.clipboard.writeText(src.textContent).then(function () { var n = Array.prototype.slice.call(b.childNodes); b.textContent = '✓ Copié'; setTimeout(function () { b.replaceChildren.apply(b, n); }, 1500); });
  });
  // raccourcis clavier de l'écran « À valider » (jamais pour valider : la validation reste un clic)
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    var a = document.querySelector('a[data-key="' + String(e.key).toLowerCase() + '"]');
    if (a) { e.preventDefault(); a.click(); }
  });
  // compte à rebours des envois programmés (la page se recharge d'elle-même toutes les 20 s)
  (function countdown() {
    var els = document.querySelectorAll('.countdown[data-left]');
    if (!els.length) return;
    var t0 = Date.now();
    setInterval(function () {
      els.forEach(function (el) {
        var s = Math.max(0, Number(el.dataset.left) - Math.round((Date.now() - t0) / 1000));
        el.textContent = s >= 60 ? Math.floor(s / 60) + ' min ' + String(s % 60).padStart(2, '0') + ' s' : s + ' s';
      });
    }, 1000);
  })();
  // ——— Kanban : glisser-déposer d'une carte vers une colonne (les règles métier sont vérifiées par le serveur) ———
  (function kanban() {
    var board = document.getElementById('kanban');
    if (!board) return;
    var toast = document.getElementById('kb-toast');
    var timer = null;
    function say(msg, bad) {
      if (!toast) return;
      toast.textContent = msg;
      toast.className = 'kb-toast' + (bad ? ' bad' : '');
      toast.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(function () { toast.hidden = true; }, 5000);
    }
    function refuse(card, msg) {
      say(msg, true);
      if (card) { card.classList.add('refused'); setTimeout(function () { card.classList.remove('refused'); }, 900); }
    }
    function move(job, to, extra, card) {
      window.CAND.post('/kanban/deplacer', Object.assign({ job: job, to: to }, extra)).then(function (r) {
        if (r.ok) {
          say(r.message || 'Déplacé.');
          setTimeout(function () { location.reload(); }, r.prepare || /Préparation/.test(r.message || '') ? 1800 : 600);
        } else if (r.needs === 'confirm') {
          if (window.confirm(r.message)) move(job, to, Object.assign({}, extra, { confirm: '1' }), card);
        } else if (r.needs === 'date') {
          var d = window.prompt(r.message + '\nFormat : AAAA-MM-JJ HH:MM', new Date().toISOString().slice(0, 10) + ' 10:00');
          if (d && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(d.trim())) move(job, to, Object.assign({}, extra, { at: d.trim().replace(' ', 'T') }), card);
          else if (d) refuse(card, 'Date non reconnue : utilisez AAAA-MM-JJ HH:MM.');
        } else {
          refuse(card, r.message || 'Déplacement impossible.');
        }
      });
    }
    var dragged = null;
    board.addEventListener('dragstart', function (e) {
      var card = e.target.closest && e.target.closest('.kb-card');
      if (!card) return;
      dragged = card;
      card.classList.add('dragging');
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', card.dataset.job); }
    });
    board.addEventListener('dragend', function () {
      if (dragged) dragged.classList.remove('dragging');
      dragged = null;
      board.querySelectorAll('.kb-col.over').forEach(function (c) { c.classList.remove('over'); });
    });
    board.addEventListener('dragover', function (e) {
      var col = e.target.closest && e.target.closest('.kb-col');
      if (!col || !dragged) return;
      e.preventDefault();
      board.querySelectorAll('.kb-col.over').forEach(function (c) { if (c !== col) c.classList.remove('over'); });
      col.classList.add('over');
    });
    board.addEventListener('drop', function (e) {
      var col = e.target.closest && e.target.closest('.kb-col');
      if (!col || !dragged) return;
      e.preventDefault();
      var card = dragged;
      col.classList.remove('over');
      if (col.dataset.col === card.dataset.col) return;
      move(card.dataset.job, col.dataset.col, {}, card);
    });
  })();
  // ——— Planning : glisser une tâche sur un autre jour (le serveur valide la date) ———
  (function planning() {
    var week = document.getElementById('planning');
    if (!week) return;
    var toast = document.getElementById('pl-toast');
    var dragged = null;
    week.addEventListener('dragstart', function (e) {
      var t = e.target.closest && e.target.closest('.pl-task');
      if (!t) return;
      dragged = t;
      t.classList.add('dragging');
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.dataset.task); }
    });
    week.addEventListener('dragend', function () {
      if (dragged) dragged.classList.remove('dragging');
      dragged = null;
      week.querySelectorAll('.pl-day.over').forEach(function (d) { d.classList.remove('over'); });
    });
    week.addEventListener('dragover', function (e) {
      var d = e.target.closest && e.target.closest('.pl-day');
      if (!d || !dragged) return;
      e.preventDefault();
      week.querySelectorAll('.pl-day.over').forEach(function (x) { if (x !== d) x.classList.remove('over'); });
      d.classList.add('over');
    });
    week.addEventListener('drop', function (e) {
      var d = e.target.closest && e.target.closest('.pl-day');
      if (!d || !dragged) return;
      e.preventDefault();
      d.classList.remove('over');
      var task = dragged.dataset.task;
      window.CAND.post('/organisation/deplacer', { task: task, to: d.dataset.day }).then(function (r) {
        if (r.ok) { location.reload(); return; }
        if (toast) { toast.textContent = r.message || 'Déplacement impossible.'; toast.hidden = false; }
      });
    });
  })();

  /* Un lien vers une partie repliée l'ouvre (page d'une offre). */
  function openTarget() {
    var t = location.hash.length > 1 && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (t && t.tagName === 'DETAILS' && !t.open) { t.open = true; t.scrollIntoView(); }
  }
  window.addEventListener('hashchange', openTarget);
  openTarget();
})();
/* Page « Offres » sur grand écran : l'annonce s'affiche à droite sans quitter la liste. Sans script ou sur téléphone, la ligne ouvre la page de l'offre. */
(function offers() {
  'use strict';
  var box = document.querySelector('[data-offers]');
  if (!box) return;
  var side = box.querySelector('.offer-side');
  var list = box.querySelector('.offer-list');
  var toast = document.getElementById('kb-toast');
  var listUrl = box.dataset.list || '/all';
  var ticket = 0;
  var timer = null;
  var wide = function () { return side && side.offsetParent !== null; };
  var rows = function () { return Array.prototype.slice.call(list.querySelectorAll('.offer-row')); };
  function say(text, undo) {
    if (!toast) return;
    toast.textContent = text + ' ';
    if (undo) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = 'Annuler'; b.className = 'link'; b.onclick = undo;
      toast.appendChild(b);
    }
    toast.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(function () { toast.hidden = true; }, 8000);
  }
  function open(row) {
    var mine = ++ticket;
    var id = row.dataset.offer;
    rows().forEach(function (r) { r.classList.toggle('on', r === row); if (r === row) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current'); });
    side.classList.add('loading');
    return fetch('/offer/' + id + '/apercu?back=' + encodeURIComponent(listUrl), { headers: { 'x-requested-with': 'app' } })
      .then(function (r) { if (!r.ok) throw new Error('réponse ' + r.status); return r.text(); })
      .then(function (t) {
        if (mine !== ticket) return;
        side.innerHTML = t;
        side.classList.remove('loading');
        side.scrollTop = 0;
        if (side.getBoundingClientRect().top < 0) box.scrollIntoView({ block: 'start' });
        history.replaceState(null, '', listUrl + '&offre=' + id);
      })
      .catch(function () { if (mine === ticket) location.href = '/offer/' + id; });
  }
  list.addEventListener('click', function (e) {
    var row = e.target.closest('.offer-row');
    if (!row || !wide() || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    e.preventDefault();
    open(row);
  });
  list.addEventListener('offer-focus', function (e) { if (wide()) open(e.target); }); // touches j et k
  // écarter ou garder : l'offre quitte la liste, la suivante s'ouvre, et le geste peut être annulé
  side.addEventListener('submit', function (e) {
    var f = e.target;
    var m = /act-(dismiss|garder|reopen)/.exec(f.className || '');
    if (!m || !wide()) return;
    e.preventDefault();
    var data = {};
    Array.prototype.forEach.call(f.elements, function (x) { if (x.name && x.name !== '_csrf') data[x.name] = x.value; });
    var row = list.querySelector('.offer-row.on');
    window.CAND.post(f.getAttribute('action'), data).then(function (r) {
      if (!r.ok) { say(r.message || 'Action impossible.'); return; }
      var next = row && (row.nextElementSibling || row.previousElementSibling);
      if (row) row.remove();
      // les nombres des onglets suivent le geste
      var to = m[1] === 'dismiss' ? 'ecartees' : m[1] === 'reopen' || data.on === '0' ? 'regarder' : 'gardees';
      [[document.querySelector('.utabs a.on small'), -1], [document.querySelector('.utabs [data-tab="' + to + '"] small'), 1]].forEach(function (x) { if (x[0]) x[0].textContent = Number(x[0].textContent) + x[1]; });
      var id = /\/offer\/(\d+)\//.exec(f.getAttribute('action'))[1];
      var reverse = m[1] === 'dismiss' ? ['reopen', {}] : m[1] === 'garder' ? ['garder', { on: data.on === '0' ? '1' : '0' }] : ['dismiss', {}];
      say(r.message, function () { window.CAND.post('/offer/' + id + '/' + reverse[0], reverse[1]).then(function () { location.href = listUrl + '&offre=' + id; }); });
      if (next) open(next); else location.href = listUrl;
    });
  });
})();
