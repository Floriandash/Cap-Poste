import fs from 'node:fs';
import zlib from 'node:zlib';
import { removeAll, trimLineEnds } from './text.js';
import { repairContactSymbols, wingdings } from './symbols.js';

/** Lit une entrée d'une archive ZIP (format des .docx / .odt) sans dépendance : répertoire central, puis décompression « deflate ». */
export function zipEntry(buf, wanted, { maxBytes = 200 * 1024 * 1024 } = {}) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('archive illisible');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && buf.readUInt32LE(p) === 0x02014b50; n++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    if (name === wanted) {
      const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const data = buf.subarray(start, start + csize);
      // plafond de taille à la décompression : protège contre une archive « bombe » (taille annoncée bien plus petite que réelle)
      if (method === 0) return data;
      try {
        return zlib.inflateRawSync(data, { maxOutputLength: maxBytes });
      } catch (e) {
        throw new Error(`entrée « ${name} » trop volumineuse ou corrompue`);
      }
    }
    p += 46 + nlen + elen + clen;
  }
  return null;
}

/** Noms des fichiers d'une archive ZIP (hors dossiers). */
export function zipNames(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('archive illisible');
  const names = [];
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0, count = buf.readUInt16LE(eocd + 10); n < count && buf.readUInt32LE(p) === 0x02014b50; n++) {
    const nlen = buf.readUInt16LE(p + 28);
    names.push(buf.toString('utf8', p + 46, p + 46 + nlen));
    p += 46 + nlen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return names.filter((x) => !x.endsWith('/'));
}

const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Symboles Wingdings d'un document Word remplacés par leurs vrais caractères (téléphone, enveloppe, puces). */
const readSymbols = (xml) => xml
  .replace(/<w:sym ([^<>]*)\/>/g, (all, attrs) => {
    const code = /w:char="([0-9A-Fa-f]{4})"/.exec(attrs);
    return code && /w:font="Wingdings"/.test(attrs) ? `<w:t>${wingdings(String.fromCharCode(parseInt(code[1], 16)))}</w:t>` : all;
  })
  .split('</w:r>').map((run) => (/w:(?:ascii|hAnsi)="Wingdings"/.test(run)
    ? run.replace(/(<w:t(?: [^<>]*)?>)([^<]*)/g, (all, open, text) => open + [...text].map(wingdings).join(''))
    : run)).join('</w:r>');

/** Texte d'un fichier Word (.docx) ou OpenDocument (.odt) : paragraphes séparés par une ligne vide. */
export function docxText(file) {
  const buf = fs.readFileSync(file);
  const word = zipEntry(buf, 'word/document.xml');
  if (word) {
    return repairContactSymbols(trimLineEnds(unescapeXml(removeAll(readSymbols(word.toString('utf8')).replace(/<w:tab\/>/g, '\t').replace(/<w:br\/>/g, '\n').replace(/<\/w:p>/g, '\n\n'), /<[^>]+>/g)))
      .replace(/\n{3,}/g, '\n\n').trim());
  }
  const odt = zipEntry(buf, 'content.xml');
  if (odt) return unescapeXml(removeAll(odt.toString('utf8').replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n').replace(/<\/text:(p|h)>/g, '\n\n'), /<[^>]+>/g)).replace(/\n{3,}/g, '\n\n').trim();
  throw new Error('ce fichier n’est pas un document Word ou OpenDocument lisible');
}
