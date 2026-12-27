import fs from 'node:fs';
import { getDocumentProxy, extractText } from 'unpdf';

/** Extrait le texte brut d'un PDF (couche texte). */
export async function extractPdfText(filePath) {
  const data = new Uint8Array(fs.readFileSync(filePath));
  const pdf = await getDocumentProxy(data);
  const { totalPages, text } = await extractText(pdf, { mergePages: true });
  return { pages: totalPages, text: String(text).replace(/\u0000/g, '').trim() };
}
