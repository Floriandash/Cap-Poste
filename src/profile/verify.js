import { norm } from '../util/text.js';

/** Forme « compacte » : sans accents, sans ponctuation, sans espaces — tolère les artefacts d'extraction PDF. */
export const compact = (s) => norm(s).replace(/[^a-z0-9]/g, '');

export function buildCorpus(texts) {
  return texts.map((t) => ({ raw: t, compact: compact(t) }));
}

/** La valeur figure-t-elle (à la ponctuation / aux espaces près) dans au moins un CV ? */
export function isSupported(value, corpus) {
  const c = compact(value);
  if (!c) return true;
  return corpus.some((d) => d.compact.includes(c));
}

/**
 * Corrige les artefacts d'extraction (« laligne », « en- communication ») en retrouvant le même passage,
 * correctement espacé, dans un autre CV. Renvoie la valeur d'origine si aucune version meilleure n'existe.
 */
export function repairSpacing(value, corpus) {
  const c = compact(value);
  if (c.length < 8) return value;
  for (const doc of corpus) {
    // table de correspondance : indice dans la chaîne compacte → indice dans le texte brut
    const map = [];
    let comp = '';
    const raw = doc.raw;
    for (let i = 0; i < raw.length; i++) {
      const ch = norm(raw[i]).replace(/[^a-z0-9]/g, '');
      if (ch) {
        for (const x of ch) {
          comp += x;
          map.push(i);
        }
      }
    }
    const at = comp.indexOf(c);
    if (at >= 0) {
      const start = map[at];
      const end = map[at + c.length - 1] + 1;
      let candidate = raw.slice(start, end).replace(/\s+/g, ' ').trim();
      // la forme compacte ignore la ponctuation : on restitue celle qui encadre la valeur d'origine (« …Canva) », « … »)
      const lead = value.match(/^[^\p{L}\p{N}]*/u)[0].trim();
      const tail = value.match(/[^\p{L}\p{N}]*$/u)[0].trim();
      if (lead && !candidate.startsWith(lead)) candidate = lead + candidate;
      if (tail && !candidate.endsWith(tail)) candidate += tail;
      if (candidate && !/\b\w+-\s/.test(candidate.slice(1))) return candidate;
    }
  }
  return value;
}

/**
 * Passe en revue un profil structuré : tout élément textuel introuvable dans les CV est retiré
 * et signalé. Garantit qu'aucune expérience / compétence / diplôme n'a été inventé(e).
 */
export function verifyProfile(profile, texts) {
  const corpus = buildCorpus(texts);
  const removed = [];
  const keep = (value, path) => {
    if (isSupported(value, corpus)) return true;
    removed.push({ path, value });
    return false;
  };
  const p = structuredClone(profile);
  p.experiences = (p.experiences || [])
    .map((e, i) => {
      const okEmployer = keep(e.employer, `experiences[${i}].employer`);
      const okTitle = keep(e.title, `experiences[${i}].title`);
      if (!okEmployer || !okTitle) {
        removed.push({ path: `experiences[${i}]`, value: `${e.employer} — ${e.title} (expérience entière retirée)` });
        return null;
      }
      e.bullets = (e.bullets || []).filter((b, j) => keep(b.text ?? b, `experiences[${i}].bullets[${j}]`));
      return e;
    })
    .filter(Boolean);
  p.education = (p.education || []).filter((d, i) => keep(d.degree, `education[${i}].degree`));
  for (const d of p.education) if (d.details && !isSupported(d.details, corpus)) (removed.push({ path: 'education.details', value: d.details }), (d.details = ''));
  if (p.skills) {
    p.skills.key = (p.skills.key || []).filter((v, i) => keep(v, `skills.key[${i}]`));
    p.skills.tools = (p.skills.tools || []).filter((v, i) => keep(v, `skills.tools[${i}]`));
  }
  p.languages = (p.languages || []).filter((l, i) => keep(l.name, `languages[${i}].name`));
  p.interests = (p.interests || []).filter((v, i) => keep(v, `interests[${i}]`));
  if (p.summary && !isSupported(p.summary, corpus)) {
    removed.push({ path: 'summary', value: p.summary });
    p.summary = null;
  }
  return { profile: p, removed, ok: removed.length === 0 };
}

/**
 * Compare les entités du profil avec les autres CV et signale les formulations divergentes
 * (ex. « Maison de quartier de Nanterre » vs « Maison de Nanterre »).
 */
export function findDiscrepancies(profile, texts) {
  const out = [];
  const corpus = buildCorpus(texts);
  const tokens = (s) => new Set(norm(s).split(' ').filter((w) => w.length > 1));
  // Les lignes extraites de CV à deux colonnes sont souvent concaténées : on mesure donc la part des
  // mots de la valeur du profil retrouvée dans la ligne (et non un Jaccard dilué par le bruit).
  const containment = (a, b) => [...a].filter((x) => b.has(x)).length / (a.size || 1);
  const window = (line, a) => {
    const words = line.split(/\s+/);
    const hit = words.map((w) => a.has(norm(w).replace(/ /g, '')) || norm(w).split(' ').some((t) => a.has(t)));
    const first = hit.indexOf(true);
    const last = hit.lastIndexOf(true);
    return words.slice(Math.max(0, first), Math.min(words.length, last + 4)).join(' ').replace(/[\s/,;-]+$/, '');
  };
  const candidates = [
    ...(profile.experiences || []).map((e) => ({ kind: 'employeur', value: e.employer })),
    ...(profile.education || []).flatMap((d) => (d.details ? [{ kind: 'formation', value: d.details }] : [])),
  ];
  for (const c of candidates) {
    if (corpus.every((d) => d.compact.includes(compact(c.value)))) continue;
    const tv = tokens(c.value);
    for (const d of corpus) {
      if (d.compact.includes(compact(c.value))) continue;
      let best = { score: 0, line: null };
      for (const line of d.raw.split(/\r?\n/)) {
        const sc = containment(tv, tokens(line));
        if (sc > best.score) best = { score: sc, line: window(line.trim(), tv) };
      }
      if (best.score >= 0.7 && tv.size >= 3) out.push({ kind: c.kind, profileValue: c.value, otherCv: best.line });
    }
  }
  const seen = new Set();
  return out.filter((d) => {
    const k = `${d.profileValue}|${d.otherCv}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}
