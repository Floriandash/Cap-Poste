/* Fenêtre de l'extension : demande le dossier à l'application locale (127.0.0.1), puis remplit l'onglet affiché, sur votre clic. */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const say = (t, bad) => { $('etat').textContent = t; $('etat').className = bad ? 'bad' : ''; };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = (tab && tab.url) || '';
  if (!/^https?:/.test(url)) return say('Ouvrez d’abord la page du formulaire.', true);

  // la clé n'est envoyée qu'au programme qui prouve la connaître déjà : un autre programme à l'écoute ne la reçoit jamais
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  async function proven(port) {
    const n = hex(crypto.getRandomValues(new Uint8Array(16)));
    const j = await (await fetch(`http://127.0.0.1:${port}/extension/preuve?n=${n}`)).json();
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(CANDIDATURE.cle), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return j.preuve === hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${n}:${port}`)));
  }
  // l'application prend le port suivant si le sien est occupé
  async function ask(path) {
    for (let i = 0; i < 20; i++) {
      try {
        if (!(await proven(CANDIDATURE.port + i))) continue;
        const r = await fetch(`http://127.0.0.1:${CANDIDATURE.port + i}${path}`, { headers: { 'X-Candidature-Cle': CANDIDATURE.cle } });
        const j = await r.json();
        if (j && j.app === 'candidature') return j;
      } catch { /* port suivant */ }
    }
    return null;
  }
  const info = await ask(`/extension/dossiers?url=${encodeURIComponent(url)}`);
  if (!info) return say('Application introuvable : ouvrez Cap Poste sur cet ordinateur, puis recommencez.', true);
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
