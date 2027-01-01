import { accorder } from '../util/accord.js';

const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => MAP[c]);

class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}
export const raw = (s) => new Raw(String(s));

/** Gabarit HTML à échappement automatique : toute valeur interpolée est échappée, sauf `raw()` et les fragments `html`. Les « (s) » du texte sont accordés. */
export function html(strings, ...vals) {
  let out = '';
  accorder(strings, vals).forEach((s, i) => {
    out += s;
    if (i < vals.length) {
      const v = vals[i];
      out += Array.isArray(v) ? v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('') : v instanceof Raw ? v.s : esc(v);
    }
  });
  return new Raw(out);
}
