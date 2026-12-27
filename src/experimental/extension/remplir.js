/* Remplissage d'un formulaire de candidature. Règles :
 *  - seuls les champs VIDES et reconnus avec certitude sont remplis ; tout le reste est listé « à compléter par vous » ;
 *  - jamais une case à cocher, un bouton radio, un choix, un consentement ou une question personnelle ;
 *  - jamais de clic, jamais d'envoi ; un CAPTCHA n'est jamais touché, et une page de vérification arrête tout. */
(function () {
  'use strict';
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9@+]+/g, ' ').trim();
  const BLOCKED = /(^|\.)(linkedin\.com|indeed\.(com|fr)|indeed\.[a-z.]+)$/;

  // une question (salaire, disponibilité, motivation en 3 lignes, situation…) n'est jamais devinée
  const NEVER = /salai|salary|pretention|remuneration|compensation|disponib|availab|notice|preavis|start date|date de|birth|naissance|genre|gender|sexe|civilit|nationalit|handicap|disab|rqth|visa|permis|authori|sponsor|race|ethni|veteran|religion|password|mot de passe|captcha|referr|recommand|parrain|urgence|emergency|souhait|prefer|desired|mobilite|manager|entreprise|company|employeur|employer|ecole|school|recruteur|recruiter|\bami\b|friend|coopt/;
  const RULES = [
    ['email', /\be ?mail\b|courriel|adresse (electronique|mail)/, /^email$/],
    ['phone', /telephone|\bphone\b|\bmobile\b|portable|\btel\b/, /^tel/],
    ['firstName', /\bprenom\b|first name|given name|firstname|\bfname\b/, /^given-name$/],
    ['lastName', /nom de famille|last name|family name|surname|lastname|\blname\b/, /^family-name$/],
    ['fullName', /full name|nom complet|nom et prenom|prenom et nom|prenom nom|nom prenom|your name|votre nom|fullname/, /^name$/],
    ['linkedin', /linked ?in/, null],
    ['city', /\bville\b|\bcity\b|localisation actuelle|current location/, /^address-level2$/],
    ['letter', /lettre de motivation|cover letter|coverletter|lettre d accompagnement/, null],
    ['shortMessage', /additional information|informations complementaires/, null],
  ];
  const CV = /\bcv\b|resume|curriculum/;
  const LETTER = /lettre|cover ?letter|motivation/;

  /** Donnée à mettre dans un champ d'après ses libellés, ou null. Fonction pure (testée). `d` : { type, tag, autocomplete, label, name } */
  function matchField(d) {
    const label = norm(d.label);
    const name = norm(d.name);
    const auto = String(d.autocomplete || '').toLowerCase().trim();
    if (d.type === 'file') {
      const t = label || name;
      const cv = CV.test(label) || CV.test(name);
      const letter = LETTER.test(label) || (!cv && LETTER.test(name));
      if (cv && letter && CV.test(t) && LETTER.test(t)) return null; // champ commun : à vous de choisir
      return letter ? 'letterFile' : cv ? 'cvFile' : null;
    }
    if (/^(votre |your )?message( (au|to the) (recruteur|recruiter|hiring manager))?$/.test(label)) return 'shortMessage';
    if (NEVER.test(label)) return null;
    for (const [key, , ac] of RULES) if (ac && ac.test(auto)) return key;
    // « Nom » seul : nom de famille, sauf si le formulaire n'a pas de champ prénom (voir plus bas)
    const pick = (t) => {
      if (!t) return null;
      if (/^(nom|name)$/.test(t)) return 'name';
      const full = RULES[4][1].test(t);
      if (full) return 'fullName';
      const hit = RULES.find(([, re]) => re.test(t));
      return hit ? hit[0] : null;
    };
    // une vraie question (longue, ou avec « ? ») ne se remplit pas d'après un mot trouvé dedans
    if (/\?/.test(d.label || '') || label.split(' ').length > 9) return null;
    const byLabel = pick(label);
    if (byLabel || label) return byLabel;
    return NEVER.test(name) ? null : pick(name);
  }

  function labelOf(el) {
    const doc = el.ownerDocument;
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((i) => doc.getElementById(i)).filter(Boolean).map((e) => e.textContent).join(' ');
    const own = el.labels && el.labels.length ? [...el.labels].map((l) => { const c = l.cloneNode(true); c.querySelectorAll('input,select,textarea,button').forEach((x) => x.remove()); return c.textContent; }).join(' ') : '';
    const raw = own.trim() || by.trim() || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
    return raw.replace(/\s+/g, ' ').replace(/\s*[*✱]\s*/g, ' ').replace(/\((obligatoire|required|optionnel|facultatif|optional)\)/gi, '').trim();
  }
  /** Titre du bloc qui entoure un champ fichier sans libellé utile (« Joindre »). */
  function around(el) {
    let p = el.parentElement;
    for (let i = 0; p && i < 4; i++, p = p.parentElement) {
      if (p.querySelectorAll('input[type=file]').length > 1 || p.tagName === 'FORM') return '';
      const t = p.textContent.replace(/\s+/g, ' ').trim();
      if (t.length > 160) return '';
      if (CV.test(norm(t)) || LETTER.test(norm(t))) return t;
    }
    return '';
  }
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0; };

  function setValue(el, v) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return el.value === v || el.value.replace(/\D/g, '') === v.replace(/\D/g, '') && /\d{6}/.test(v.replace(/\D/g, ''));
  }
  function setFile(el, f) {
    const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], f.name, { type: 'application/pdf' }));
    el.files = dt.files;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const CHALLENGE = 'iframe[src*="recaptcha/api2/bframe"], iframe[src*="recaptcha/enterprise/bframe"], iframe[src*="hcaptcha"][src*="frame=challenge"], #challenge-form, #challenge-running, #cf-challenge-running';
  const WIDGET = '.g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"]';

  function remplir(data) {
    if (BLOCKED.test(location.hostname)) return { stop: 'LinkedIn et Indeed interdisent ce remplissage : complétez cette page à la main.' };
    if ([...document.querySelectorAll(CHALLENGE)].some(visible)) return { stop: 'Un CAPTCHA est affiché : résolvez-le vous-même, puis recommencez.' };
    const filled = [];
    const left = [];
    const fields = [...document.querySelectorAll('input, textarea, select')].filter((e) => !e.disabled && !e.readOnly);
    const describe = (el) => ({ type: el.type, tag: el.tagName, autocomplete: el.getAttribute('autocomplete'), label: labelOf(el), name: `${el.name || ''} ${el.id || ''}` });
    const keys = new Map(fields.map((el) => [el, matchField(describe(el))]));
    const hasFirst = [...keys.values()].includes('firstName');
    const groups = new Set();
    for (const el of fields) {
      if (['hidden', 'submit', 'button', 'reset', 'image', 'search', 'password'].includes(el.type)) continue;
      const label = labelOf(el) || el.name || '';
      if (el.type === 'file') {
        // les sites cachent souvent le vrai champ fichier derrière un bouton : pas de test de visibilité ici
        const key = keys.get(el) || matchField({ type: 'file', label: around(el), name: '' });
        const f = key === 'cvFile' ? data.cv : key === 'letterFile' ? data.letterFile : null;
        const what = key === 'cvFile' ? 'CV' : key === 'letterFile' ? 'Lettre de motivation (fichier)' : label || 'Pièce jointe';
        if (el.files.length) continue;
        const ok = !el.accept || /pdf|\*/i.test(el.accept);
        if (f && ok) { setFile(el, f); filled.push(what); } else left.push(what);
        continue;
      }
      if (!visible(el)) continue;
      if (el.type === 'radio' || el.type === 'checkbox') {
        const g = el.type === 'radio' ? `r:${el.name}` : `c:${label}`;
        if (groups.has(g)) continue;
        groups.add(g);
        const legend = el.closest('fieldset')?.querySelector('legend')?.textContent;
        if (el.type === 'radio' ? ![...document.getElementsByName(el.name)].some((x) => x.checked) : !el.checked) left.push((legend || label || 'Case à cocher').replace(/\s+/g, ' ').trim().slice(0, 90));
        continue;
      }
      if (el.tagName === 'SELECT') { if (!el.value) left.push(label.slice(0, 90) || 'Liste de choix'); continue; }
      if (el.value.trim()) continue;
      let key = keys.get(el);
      if (key === 'name') key = hasFirst ? 'lastName' : 'fullName';
      const v = key && key !== 'cvFile' && key !== 'letterFile' ? data[key] : null;
      if (v && !(el.maxLength > 0 && v.length > el.maxLength) && !(el.tagName === 'INPUT' && /\n/.test(v)) && setValue(el, v)) filled.push(label.slice(0, 90) || key);
      else left.push(label.slice(0, 90) || 'Champ sans nom');
    }
    const captcha = Boolean(document.querySelector(WIDGET));
    const frames = !filled.length && [...document.querySelectorAll('iframe[src]')].some((f) => visible(f) && f.getBoundingClientRect().height > 300 && new URL(f.src, location.href).origin !== location.origin);
    return { filled, left: [...new Set(left)], captcha, frames };
  }
  globalThis.candidatureRemplir = remplir;
  globalThis.candidatureMatch = matchField;
})();
