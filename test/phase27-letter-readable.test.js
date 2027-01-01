import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { naturalCompany, naturalRole, isGarbled } from '../src/util/text.js';
import { docxText } from '../src/util/docx.js';
import { loadLetterStyle, saveTemplate, letterFiles } from '../src/documents/letter-style.js';
import { generateLetter, valuesFor, validateLetter } from '../src/documents/letter.js';
import { buildApplicationEmail } from '../src/documents/application-email.js';
import { tmpDir, seededCtx } from './helpers.js';
import { loadProfile } from '../src/profile/build.js';

/** Mini .docx synthétique (ZIP « deflate » écrit à la main). */
function makeDocx(file, paragraphs) {
  const xml = `<?xml version="1.0"?><w:document><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
  const data = zlib.deflateRawSync(Buffer.from(xml));
  const name = Buffer.from('word/document.xml');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(central.length + name.length, 12); eocd.writeUInt32LE(local.length + name.length + data.length, 16);
  fs.writeFileSync(file, Buffer.concat([local, name, data, central, name, eocd]));
}

test('noms naturels : entreprise en capitales réécrite, poste sans majuscule initiale, sigles conservés', () => {
  assert.equal(naturalCompany('ASSOCIATION FRANCE HORIZON'), 'Association France Horizon');
  assert.equal(naturalCompany('CITY MULTI SERVICES'), 'City Multi Services');
  assert.equal(naturalCompany('GROUPE DE LA POSTE'), 'Groupe de la Poste');
  assert.equal(naturalCompany('SNCF'), 'SNCF');
  assert.equal(naturalCompany('LA VOIX DU NORD'), 'La Voix du Nord');
  assert.equal(naturalCompany('Agence Exemple'), 'Agence Exemple', 'écrit par un humain : inchangé');
  assert.equal(naturalRole('Chargé de communication digitale'), 'chargé de communication digitale');
  assert.equal(naturalRole('Chargé(e) de communication digitale & création de contenu'), 'chargé de communication digitale & création de contenu', 'genre inconnu : forme masculine');
  assert.equal(naturalRole('Chargé(e) de communication digitale', 'féminin'), 'chargée de communication digitale');
  assert.equal(naturalRole('CHARGÉ DE COMMUNICATION'), 'chargé de communication');
  assert.equal(naturalRole('SEO manager'), 'SEO manager');
});

test('texte illisible détecté (docx lu comme du texte) ; un vrai .docx est lu correctement', () => {
  const dir = tmpDir('docx-');
  assert.equal(isGarbled('Madame, Monsieur,\nJe vous écris pour le poste.'), false);
  assert.equal(isGarbled('PK\u0003\u0004\u0014\u0000\u0006\u0000 [Content_Types].xml ÿÿÿ'), true);
  assert.equal(isGarbled('abc�������xyz'), true);
  const f = path.join(dir, 'lettre.docx');
  makeDocx(f, ['Madame, Monsieur,', 'Je vous écris au sujet du poste de {{poste}} &amp; plus.']);
  assert.equal(docxText(f), 'Madame, Monsieur,\n\nJe vous écris au sujet du poste de {{poste}} & plus.');
});

test('modèle de lettre illisible : ignoré à la lecture, refusé à l’enregistrement ; la lettre reste lisible', async () => {
  const dir = tmpDir('tpl-');
  fs.writeFileSync(letterFiles(dir).template, 'PK\u0003\u0004\u0014\u0000 [Content_Types].xml \u0000\u0000 word/document.xml ÿÿÿÿ');
  const st = loadLetterStyle(dir);
  assert.equal(st.hasTemplate, false);
  assert.equal(st.invalidTemplate, true);
  assert.throws(() => saveTemplate(dir, 'a\u0000b\u0000\u0000c'), /illisible/);
  const offer = { title: 'Chargé de communication digitale H/F', company: 'ASSOCIATION FRANCE HORIZON', location: 'Paris', description: 'Communication digitale, réseaux sociaux, newsletters.' };
  const profile = loadProfile((await seededCtx({})).db);
  const v = valuesFor({ offer, profile });
  assert.equal(v.poste, 'chargé de communication digitale');
  assert.equal(v.entreprise, 'Association France Horizon');
  const r = await generateLetter({ offer, profile, llm: null, style: st });
  assert.ok(!isGarbled(r.text));
  assert.match(r.text, /Association France Horizon/);
  assert.ok(validateLetter('PK\u0003\u0004 \u0000\u0000\u0000 xx', { offer, profile }).some((i) => /illisible/.test(i)));
  const mail = buildApplicationEmail({ offer, profile });
  assert.match(mail.body, /au poste de chargé de communication digitale chez Association France Horizon/);
});
