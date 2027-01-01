/**
 * Mise en forme du texte d'une annonce pour la lecture : intertitres, listes et paragraphes. Les mots de l'annonce ne changent jamais ;
 * seuls les puces en début de ligne (« - », « • ») et les retours à la ligne deviennent de la mise en page.
 */
import { html } from './html.js';

const BULLET = /^\s*(?:[-–—•·*▪◦●►✓✔➢➤]|\d{1,2}[.)])\s+(?=\S)/u;
const HEADING = /^(?:(?:le|la|les|l['’]|votre|vos|notre|nos|ton|tes|description|profil|à propos)\b.{0,60}|(?:missions?|avantages|compétences|formation|qualifications?|expérience|rémunération|salaire|conditions|contexte|poste|entreprise|candidature|processus)\b.{0,50})$/iu;
const upper = (s) => /\p{Lu}{3}/u.test(s) && s === s.toUpperCase();
const isHeading = (s) => s.length <= 70 && !/[.;,!]$/.test(s) && (/[:?]$/.test(s) ? s.split(' ').length <= 9 : upper(s) || (HEADING.test(s) && s.split(' ').length <= 6));

/** Texte d'un seul tenant : un paragraphe toutes les trois phrases environ. */
function paragraphs(s) {
  if (s.length < 500) return [s];
  const out = [];
  let cur = '';
  let n = 0;
  for (const part of s.split(/(?<=[.!?])\s+(?=[\p{Lu}«])/u)) {
    cur = cur ? `${cur} ${part}` : part;
    n += 1;
    if (n >= 3 || cur.length > 420) { out.push(cur); cur = ''; n = 0; }
  }
  return cur ? [...out, cur] : out;
}

/** @returns {{kind: 'h'|'p'|'ul', text?: string, items?: string[]}[]} */
export function adBlocks(text) {
  const out = [];
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const s = line.trim();
    if (!s) { if (out.length) out.push({ kind: 'gap' }); continue; }
    const last = out.at(-1);
    if (BULLET.test(line)) {
      const item = s.replace(BULLET, '');
      const list = last?.kind === 'gap' ? out.at(-2) : last;
      if (list?.kind === 'ul') { if (last.kind === 'gap') out.pop(); list.items.push(item); } else out.push({ kind: 'ul', items: [item] });
    } else if (isHeading(s)) out.push({ kind: 'h', text: s.replace(/\s*:$/, '') });
    else for (const p of paragraphs(s)) out.push({ kind: 'p', text: p });
  }
  return out.filter((b) => b.kind !== 'gap');
}

export const adText = (text) => html`<div class="ad">${adBlocks(text).map((b) => (b.kind === 'h' ? html`<h3>${b.text}</h3>` : b.kind === 'ul' ? html`<ul>${b.items.map((i) => html`<li>${i}</li>`)}</ul>` : html`<p>${b.text}</p>`))}</div>`;
