import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Liste des comptes e-mail : data/mail-accounts.json (0600, hors Git). AUCUN secret ici (ils sont dans le coffre) :
 * adresse, fournisseur, méthode (imap), permissions accordées, activation, état de synchronisation.
 */
const PUBLIC_FIELDS = ['id', 'address', 'provider', 'method', 'label', 'enabled', 'imap', 'scopes', 'createdAt', 'lastSyncAt', 'lastError', 'needsReauth', 'sync', 'smtp', 'sendEnabled'];

export function createAccountRegistry({ file }) {
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')).accounts ?? [];
    } catch {
      return [];
    }
  };
  const write = (accounts) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ v: 1, accounts }, null, 2), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  };
  const clean = (a) => Object.fromEntries(PUBLIC_FIELDS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
  return {
    list: () => read(),
    get: (id) => read().find((a) => a.id === id) ?? null,
    find: (address, method) => read().find((a) => a.address.toLowerCase() === String(address).toLowerCase() && (!method || a.method === method)) ?? null,
    add(account) {
      const accounts = read();
      const a = { id: `acc_${crypto.randomBytes(5).toString('hex')}`, enabled: true, createdAt: new Date().toISOString(), sync: {}, ...clean(account) };
      accounts.push(a);
      write(accounts);
      return a;
    },
    update(id, patch) {
      const accounts = read();
      const i = accounts.findIndex((a) => a.id === id);
      if (i < 0) return null;
      accounts[i] = { ...accounts[i], ...clean(patch), id };
      write(accounts);
      return accounts[i];
    },
    /** Remplace seulement l'état de synchronisation. */
    setSync(id, sync, extra = {}) {
      return this.update(id, { sync, ...extra });
    },
    remove(id) {
      const accounts = read();
      const next = accounts.filter((a) => a.id !== id);
      if (next.length === accounts.length) return false;
      write(next);
      return true;
    },
    clear() {
      fs.rmSync(file, { force: true });
    },
  };
}
