import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from './helpers.js';
import { lookbackDays, saveLookbackDays, DEFAULT_LOOKBACK_DAYS } from '../src/mail/settings.js';

test('fenêtre de lecture des e-mails : 30 jours par défaut, réglable de 1 à 90 jours', () => {
  const dir = tmpDir();
  assert.equal(DEFAULT_LOOKBACK_DAYS, 30);
  assert.equal(lookbackDays(dir), 30);
  assert.equal(saveLookbackDays(dir, '15'), 15);
  assert.equal(lookbackDays(dir), 15);
  assert.throws(() => saveLookbackDays(dir, 0), /1 à 90/);
  assert.throws(() => saveLookbackDays(dir, 120), /1 à 90/);
});
