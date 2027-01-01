import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { getDocumentProxy, extractText } from 'unpdf';
import { norm } from '../util/text.js';

/**
 * Certains PDF regroupent plusieurs VARIANTES d'un même CV d'une page (un design par page) : les envoyer tels quels
 * transmettrait des doublons. Détection : au moins 2 pages, chacune portant sa propre section « expériences professionnelles »
 * (la suite d'un CV long n'a pas de titre de section d'expériences).
 */
export async function pageTexts(file) {
  const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(file)));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.map((t) => String(t).replace(/\u0000/g, '').trim());
}

export const looksLikeVariants = (texts) => texts.length >= 2 && texts.every((t) => /experiences? professionnelles?/.test(norm(t)));

/**
 * @returns {Promise<null | {pages:number, variants:{file:string, text:string, page:number}[]}>}
 * `null` = PDF normal (non séparé). Les fichiers sont écrits dans `outDir` (réutilisés s'ils existent déjà).
 */
export async function splitVariants(file, outDir) {
  const texts = await pageTexts(file);
  if (!looksLikeVariants(texts)) return null;
  const bytes = fs.readFileSync(file);
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  fs.mkdirSync(outDir, { recursive: true });
  const base = path.basename(file, path.extname(file));
  const variants = [];
  for (let i = 0; i < texts.length; i++) {
    const out = path.join(outDir, `${base}-p${i + 1}.pdf`);
    if (!fs.existsSync(out)) {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const [page] = await doc.copyPages(src, [i]);
      doc.addPage(page);
      fs.writeFileSync(out, await doc.save());
    }
    variants.push({ file: out, text: texts[i], page: i + 1 });
  }
  return { pages: texts.length, variants };
}
