import './setup-base.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './helpers.js';
import { zip } from '../src/documents/docx.js';
import { docxText } from '../src/util/docx.js';
import { repairContactSymbols } from '../src/util/symbols.js';
import { readModelUpload, saveLetterModel, listLetterModels } from '../src/documents/library.js';
import { renderLetterPdf } from '../src/documents/render.js';

const run = (text, font) => `<w:r>${font ? `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const DOCX = zip([{ name: 'word/document.xml', data: Buffer.from(`<w:document><w:body>
<w:p>${run(')', 'Wingdings')}${run(' 06 12 34 56 78')}</w:p>
<w:p><w:r><w:sym w:font="Wingdings" w:char="F02A"/></w:r>${run(' marie@exemple.fr')}</w:p>
<w:p>${run('Objet : un poste (CDI) * à pourvoir.')}</w:p></w:body></w:document>`) }]);

test('modèle Word : les icônes Wingdings du téléphone et de l’e-mail sont restituées', () => {
  const file = path.join(tmpDir(), 'lettre.docx');
  fs.writeFileSync(file, DOCX);
  const text = docxText(file);
  assert.match(text, /✆ 06 12 34 56 78/);
  assert.match(text, /✉ marie@exemple\.fr/);
  assert.match(text, /un poste \(CDI\) \* à pourvoir/, 'le texte normal ne change pas');
});

test('lettres déjà importées : « ) » et « * » devant des coordonnées sont réparés, rien d’autre', async () => {
  assert.equal(repairContactSymbols(') 06 12 34 56 78\t* | marie@exemple.fr'), '✆ 06 12 34 56 78\t✉ marie@exemple.fr');
  for (const ok of ['1) 2019 : stage', 'Le * renvoie à la note', '(poste en CDI)']) assert.equal(repairContactSymbols(ok), ok);
  const dir = tmpDir();
  saveLetterModel(dir, { label: 'Ancien', text: ') 06 12 34 56 78\n* marie@exemple.fr\n\nMadame, Monsieur, je vous propose ma candidature.' });
  assert.match(listLetterModels(dir)[0].text, /✆ 06 12[^]*✉ marie@/);
  assert.match(await readModelUpload({ filename: 'l.docx', data: DOCX }), /✆ 06/);
});

test('PDF de la lettre : les lignes avec symboles se produisent sans erreur', async () => {
  const profile = { identity: { full_name: 'Marie Exemple', email: 'marie@exemple.fr', phone: '06 12 34 56 78', city: 'Suresnes' } };
  const pdf = await renderLetterPdf({ text: '✆ 06 12 34 56 78\n✉ marie@exemple.fr\n\nMadame, Monsieur,', profile, offer: { title: 'Acheteur', company: 'Test' } });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
});
