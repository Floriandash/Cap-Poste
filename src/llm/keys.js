import path from 'node:path';
import { createVault } from '../mail/accounts/vault.js';

/**
 * Clés d'API des fournisseurs d'IA : MÊME coffre chiffré que les comptes e-mail (AES-256-GCM, droits 0600, hors Git), fichier distinct
 * data/ai-vault.json. Une clé n'est jamais écrite dans .env ni dans un journal, jamais renvoyée à une page (seulement « …abcd »).
 */
export function createKeyStore({ dataDir, passphrase = process.env.TOKEN_ENCRYPTION_KEY || '' }) {
  const vault = createVault({ file: path.join(dataDir, 'ai-vault.json'), keyFile: path.join(dataDir, '.vault-key'), passphrase });
  return {
    get: (id) => vault.get(id)?.key ?? null,
    has: (id) => Boolean(vault.get(id)?.key),
    set: (id, key) => vault.set(id, { key: String(key).trim(), savedAt: new Date().toISOString() }),
    delete: (id) => vault.delete(id),
    ids: () => vault.ids(),
    /** Forme masquée pour l'affichage. */
    hint: (id) => {
      const k = vault.get(id)?.key;
      return k ? `…${k.slice(-4)}` : null;
    },
    get protection() {
      return vault.protection;
    },
  };
}
