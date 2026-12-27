/* Fenêtre de l'extension : demande le dossier à l'application locale (127.0.0.1), puis remplit l'onglet affiché, sur votre clic. */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const say = (t, bad) => { $('etat').textContent = t; $('etat').className = bad ? 'bad' : ''; };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = (tab && tab.url) || '';
  if (!/^https?:/.test(url)) return say('Ouvrez d’abord la page du formulaire.', true);

  // l'application prend le port suivant si le sien est occupé
  async function ask(path) {
    for (let i = 0; i < 20; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${CANDIDATURE.port + i}${path}`, { headers: { 'X-Candidature-Cle': CANDIDATURE.cle } });
        const j = await r.json();
        if (j && j.app === 'candidature') return j;
      } catch { /* port suivant */ }
    }
    return null;
  }
  const info = await ask(`/extension/dossiers?url=${encodeURIComponent(url)}`);
  if (!info) return say('Application introuvable : ouvrez Candidature sur cet ordinateur, puis recommencez.', true);
  if (info.message) return say(info.message, true);

  for (const d of [{ id: '', label: 'Aucun : seulement mes coordonnées' }, ...info.dossiers]) {
    const o = document.createElement('option');
    o.value = d.id;
    o.textContent = d.label;
    o.selected = String(d.id) === String(info.choisi || '');
    $('dossier').append(o);
  }
  $('dossier').hidden = $('lab').hidden = false;
  say(info.choisi ? 'Dossier reconnu d’après cette page.' : info.dossiers.length ? 'Choisissez le dossier validé qui correspond.' : 'Aucun dossier validé : CV et lettre ne seront pas joints.');
  $('go').disabled = false;

  $('go').addEventListener('click', async () => {
    $('go').disabled = true;
    say('Remplissage…');
    const data = await ask(`/extension/dossier?id=${encodeURIComponent($('dossier').value)}&url=${encodeURIComponent(url)}`);
    if (!data || data.message) { $('go').disabled = false; return say((data && data.message) || 'L’application ne répond plus.', true); }
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['remplir.js'] });
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (d) => window.candidatureRemplir(d), args: [data] });
      show(r.result);
    } catch {
      say('Cette page ne se laisse pas remplir : complétez-la à la main.', true);
    }
    $('go').disabled = false;
  });

  function list(title, items) {
    if (!items.length) return;
    const p = document.createElement('p');
    p.textContent = title;
    const ul = document.createElement('ul');
    for (const t of items) { const li = document.createElement('li'); li.textContent = t; ul.append(li); }
    $('bilan').append(p, ul);
  }
  function show(r) {
    $('bilan').textContent = '';
    if (r.stop) return say(r.stop, true);
    say(r.filled.length ? `${r.filled.length} champ(s) rempli(s).` : 'Aucun champ reconnu sur cette page.');
    list('Remplis :', r.filled);
    list('À compléter par vous :', r.left);
    if (r.captcha) list('Avant d’envoyer :', ['Un CAPTCHA protège ce formulaire : il est à résoudre par vous.']);
    if (r.frames) list('À savoir :', ['Le formulaire semble être dans un cadre d’un autre site : ouvrez-le dans son propre onglet pour le remplir.']);
  }
})();
