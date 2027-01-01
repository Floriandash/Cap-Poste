import { prepareDocuments } from './documents/prepare.js';
import { sendApplication } from './apply.js';

/** Points d'extension câblés pour l'application réelle (les tests peuvent en injecter d'autres). */
export function defaultHooks(extra = {}) {
  return { prepareDocuments, requireLetter: true, sendApplication, ...extra };
}
