import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildConfig } from '../src/config.js';
import { seededCtx, withLetterModel } from './helpers.js';
import { approve, prepareApplication } from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';

const offer = (i, o = {}) => ({ source: 'fake', sourceId: `d${i}`, url: `https://x/${i}`, title: 'Chargé de communication interne H/F', company: `Groupe ${i}`, location: '92 - COURBEVOIE', contractType: 'CDI', description: 'Communication interne, newsletters, événements internes, WordPress, Canva. 3 ans.', contactEmail: `rh${i}@g.fr`, publishedAt: new Date().toISOString(), ...o });
const src = (offers) => [{ name: 'fake', enabled: true, fetch: async () => offers }];

test('adresse de notification reprise du CV si non configurée', async () => {
  const { applyProfileEmailFallback } = await import('../src/config.js');
  const cfg = buildConfig({});
  assert.equal(cfg.candidate.notifyEmail, '');
  applyProfileEmailFallback(cfg, { identity: { email: 'jeanne.exemple@example.org' } });
  assert.equal(cfg.candidate.email, 'jeanne.exemple@example.org');
  assert.equal(cfg.candidate.notifyEmail, 'jeanne.exemple@example.org');
  const explicit = buildConfig({ NOTIFY_EMAIL: 'autre@example.org' });
  applyProfileEmailFallback(explicit, { identity: { email: 'jeanne.exemple@example.org' } });
  assert.equal(explicit.candidate.notifyEmail, 'autre@example.org', 'une valeur explicite n’est jamais écrasée');
});
