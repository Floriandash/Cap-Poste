import { norm } from '../util/text.js';
import { findCommune } from '../util/geo.js';

const HEADINGS = {
  about: ['a propos de moi', 'profil', 'a propos', 'resume'],
  keySkills: ['competences cles', 'competences'],
  tools: ['competences informatiques', 'outils', 'competences techniques', 'logiciels'],
  languages: ['langues'],
  interests: ['centres d interets', 'centres d\'interets', 'loisirs', 'interets'],
  experience: ['experiences professionnelles', 'experience professionnelle', 'experiences', 'experience'],
  education: ['formations', 'formation', 'diplomes', 'education'],
  contact: ['coordonnees', 'contact'],
};

const TITLE_RE = /^(charg[ée]e?s?|assistant|assistante|responsable|chef|cheffe|community|attach[ée]e?|consultant|consultante|gestionnaire|directeur|directrice|stagiaire|alternant|alternante|r[ée]dacteur|r[ée]dactrice|webmaster|journaliste|designer|graphiste)(?![\p{L}\d])/iu;
const DATE_RANGE = /\b((?:19|20)\d{2})\s*[-–—]\s*((?:19|20)\d{2}|pr[ée]sent|aujourd.hui|actuel(?:lement)?|en cours)\b/i;
const YEAR = /\b((?:19|20)\d{2})\b/;
const LEVEL = /^(langue maternelle|natif|bilingue|courant|interm[ée]diaire|notions?|scolaire|professionnel|[abc][12]\+?)$/i;

function headingKey(line) {
  const n = norm(line);
  if (!n || n.length > 40) return null;
  for (const [key, list] of Object.entries(HEADINGS)) if (list.includes(n)) return key;
  return null;
}

function splitSections(lines) {
  const sections = { header: [] };
  let cur = 'header';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const key = headingKey(line);
    if (key) {
      cur = key;
      sections[cur] ??= [];
      continue;
    }
    (sections[cur] ??= []).push(line);
  }
  return sections;
}

function parsePeriod(s) {
  const r = s.match(DATE_RANGE);
  if (r) return { start: Number(r[1]), end: /^\d/.test(r[2]) ? Number(r[2]) : null, ongoing: !/^\d/.test(r[2]), text: r[0], rest: s.replace(r[0], '').trim() };
  const y = s.match(YEAR);
  if (y) return { start: Number(y[1]), end: Number(y[1]), ongoing: false, text: y[0], rest: s.replace(y[0], '').replace(/\s+\/\s*$/, '').trim() };
  return null;
}

const stripSeparators = (s) => s.replace(/\s*[\/|·-]\s*$/, '').replace(/^\s*[\/|·]\s*/, '').trim();

function parseExperiences(lines) {
  const exps = [];
  let cur = null;
  let bullet = null;
  const closeBullet = () => {
    if (cur && bullet) cur.bullets.push(bullet.join(' ').replace(/\s+/g, ' ').trim());
    bullet = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1];
    const isBullet = /^[•·▪●◦\-–]\s+/.test(line);
    const isEmployerLine = !isBullet && next && TITLE_RE.test(next.replace(/^[•·\s]+/, '')) && !TITLE_RE.test(line);
    if (isEmployerLine) {
      closeBullet();
      const per = parsePeriod(line);
      let name = stripSeparators(per ? per.rest : line);
      let location = null;
      // Dans les CV à deux colonnes, la ville est accolée au nom de l'employeur quand la période est sur la ligne suivante.
      if (!per) {
        const words = name.split(/\s+/);
        for (let k = 1; k <= 2 && words.length > k + 1; k++) {
          const tail = words.slice(-k).join(' ');
          const before = words[words.length - k - 1];
          const c = findCommune(tail);
          if (c && norm(tail) === norm(c.name) && !/^(de|du|des|d'|la|le|les|l'|à|en|sur|aux?)$/i.test(before)) {
            location = c.name;
            name = words.slice(0, -k).join(' ');
            break;
          }
        }
      }
      cur = { employer: stripSeparators(name), title: null, location, period: per, bullets: [] };
      exps.push(cur);
      continue;
    }
    if (!cur) continue;
    if (cur.title === null && TITLE_RE.test(line) && !isBullet) {
      const per = parsePeriod(line);
      cur.title = stripSeparators(per ? per.rest : line);
      if (per && !cur.period) cur.period = per;
      continue;
    }
    if (isBullet) {
      closeBullet();
      bullet = [line.replace(/^[•·▪●◦\-–]\s+/, '')];
    } else if (bullet) {
      bullet.push(line);
    }
  }
  closeBullet();
  return exps.filter((e) => e.title || e.bullets.length);
}

function parseEducation(lines) {
  const out = [];
  let cur = null;
  const bacRe = /\(bac\s*\+\s*\d\)/i;
  const hasBac = lines.some((l) => bacRe.test(l));
  for (const line of lines) {
    const startsEntry = hasBac ? bacRe.test(line) : /^(master|licence|bachelor|mba|but|bts|dut|dipl[oô]me|doctorat|baccalaur[ée]at|ing[ée]nieur)(?![\p{L}\d])/iu.test(line);
    if (startsEntry) {
      const per = parsePeriod(line);
      cur = { degree: stripSeparators(per ? per.rest : line), period: per, details: [] };
      out.push(cur);
    } else if (cur) {
      const per = parsePeriod(line);
      if (per && !cur.period) cur.period = per;
      cur.details.push(per ? stripSeparators(per.rest) : line);
    }
  }
  return out.map((e) => ({ ...e, details: e.details.join(' ').replace(/\s+/g, ' ').trim() }));
}

function parseLanguages(lines) {
  const out = [];
  for (const line of lines) {
    const m = line.match(/^(.+?)\s*[:\-–]\s*(.+)$/);
    if (m) out.push({ name: m[1].trim(), level: m[2].trim() });
    else if (LEVEL.test(line.trim()) && out.length) out[out.length - 1].level = line.trim();
    else out.push({ name: line.trim(), level: null });
  }
  return out;
}

const clean = (l) => l.replace(/^[•·▪●◦\-–]\s*/, '').trim();

/**
 * Parseur déterministe pour un CV « linéaire » (type ATS). Il ne devine rien : chaque valeur
 * renvoyée est une portion du texte source. La qualité du résultat est évaluée par `quality`.
 */
export function parseCvText(text) {
  const lines = String(text).split(/\r?\n/);
  const sec = splitSections(lines);
  const header = sec.header || [];
  const email = (text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/) || [])[0] || null;
  const phone = (text.match(/(?:\+33\s?|0)[1-9](?:[\s.-]?\d{2}){4}/) || [])[0] || null;
  const fullName = header.find((l) => /^[A-ZÀ-ÖØ-Ý][\p{L}'-]+(\s+[A-ZÀ-ÖØ-Ý][\p{L}'-]+){1,3}$/u.test(l) && !email?.includes(l)) || null;
  const headline = header.find((l) => TITLE_RE.test(l) && l !== fullName) || null;
  const cityLine = header.concat(sec.contact || []).find((l) => findCommune(l) && !/@|\d{2}\s\d{2}/.test(l));
  const experiences = parseExperiences(sec.experience || []);
  const education = parseEducation(sec.education || []);
  const keySkills = (sec.keySkills || []).map(clean).filter(Boolean);
  const tools = (sec.tools || []).map(clean).filter(Boolean);
  const parsed = {
    identity: { fullName, email, phone, city: cityLine ? cityLine.replace(/\s*\(\d{2}\)\s*/, '').trim() : null },
    headline,
    summary: (sec.about || []).join(' ').replace(/\s+/g, ' ').trim() || null,
    keySkills,
    tools,
    languages: parseLanguages(sec.languages || []),
    interests: (sec.interests || []).map(clean).filter(Boolean),
    experiences,
    education,
  };
  parsed.quality = {
    experiences: experiences.length,
    withBullets: experiences.filter((e) => e.bullets.length).length,
    ok: experiences.length >= 1 && experiences.every((e) => e.title && e.bullets.length >= 1) && Boolean(fullName),
  };
  return parsed;
}
