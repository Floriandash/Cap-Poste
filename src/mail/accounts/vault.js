import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * COFFRE LOCAL des secrets des comptes e-mail (mots de passe d'application ; aussi réutilisé pour les clés d'API d'IA).
 *  - fichier unique data/mail-vault.json, droits 0600, hors Git (dossier data/ ignoré) ;
 *  - chiffré en AES-256-GCM : clé dérivée (scrypt) de TOKEN_ENCRYPTION_KEY si elle est définie, sinon d'une clé aléatoire créée au premier usage
 *    dans data/.vault-key (0600). Ce second cas protège le fichier de secrets pris isolément (sauvegarde, copie, synchronisation) mais PAS contre
 *    quelqu'un qui lit tout le dossier data/ : définissez TOKEN_ENCRYPTION_KEY pour une vraie séparation ;
 *  - jamais de mot de passe principal : uniquement des mots de passe d'application ou des jetons révocables.
 */
export function createVault({ file, keyFile = path.join(path.dirname(file), '.vault-key'), passphrase = process.env.TOKEN_ENCRYPTION_KEY || '' } = {}) {
  const secret = () => {
    if (passphrase) return { mode: 'passphrase', value: passphrase };
    if (!fs.existsSync(keyFile)) {
      fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    }
    return { mode: 'keyfile', value: fs.readFileSync(keyFile, 'utf8').trim() };
  };
  const derive = (salt, s = secret()) => crypto.scryptSync(s.value, salt, 32);
  // Le déchiffrement (scrypt, ≈ 60 ms) n'est refait que si le fichier ou la clé ont changé : sans cela chaque lecture d'une clé
  // (affichage d'une page, appel IA) relançait la dérivation de clé, des dizaines de fois par page.
  let memo = null;
  const stamp = () => {
    try {
      const st = fs.statSync(file);
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return null;
    }
  };
  const read = () => {
    const st = stamp();
    if (st === null) return {};
    const sec = secret();
    if (memo && memo.stamp === st && memo.secret === sec.value) return structuredClone(memo.data);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const salt = Buffer.from(raw.salt, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', derive(salt, sec), Buffer.from(raw.iv, 'base64'));
    d.setAuthTag(Buffer.from(raw.tag, 'base64'));
    const data = JSON.parse(Buffer.concat([d.update(Buffer.from(raw.data, 'base64')), d.final()]).toString('utf8'));
    memo = { stamp: st, secret: sec.value, data };
    return structuredClone(data);
  };
  const write = (data, s = secret()) => {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', derive(salt, s), iv);
    const enc = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ v: 1, enc: 'aes-256-gcm', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: enc.toString('base64') }), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    memo = { stamp: stamp(), secret: s.value, data: structuredClone(data) };
  };
  return {
    file,
    /** 'passphrase' (TOKEN_ENCRYPTION_KEY) ou 'keyfile' (clé locale générée) */
    get protection() {
      return passphrase ? 'passphrase' : 'keyfile';
    },
    get(id) {
      return read()[id] ?? null;
    },
    set(id, value) {
      const d = read();
      d[id] = value;
      write(d);
    },
    /** Fusionne des champs dans l'entrée existante. */
    update(id, patch) {
      const d = read();
      d[id] = { ...(d[id] ?? {}), ...patch };
      write(d);
      return d[id];
    },
    delete(id) {
      const d = read();
      if (!(id in d)) return false;
      delete d[id];
      write(d);
      return true;
    },
    has: (id) => id in read(),
    ids: () => Object.keys(read()),
    /** Supprime le coffre et sa clé locale (déconnexion de tous les comptes). */
    destroy() {
      fs.rmSync(file, { force: true });
      fs.rmSync(keyFile, { force: true });
      memo = null;
    },
  };
}

/**
 * Change la protection du coffre : `from` / `to` = phrase de chiffrement, ou '' pour la clé locale (data/.vault-key).
 * Nécessaire quand TOKEN_ENCRYPTION_KEY est ajoutée, changée ou retirée après la création du coffre.
 */
export function reencryptVault({ file, keyFile, from = '', to = '' }) {
  const old = createVault({ file, keyFile, passphrase: from });
  const data = Object.fromEntries(old.ids().map((id) => [id, old.get(id)]));
  if (!Object.keys(data).length) {
    fs.rmSync(file, { force: true });
    return 0;
  }
  const nv = createVault({ file: `${file}.new`, keyFile, passphrase: to });
  for (const [id, v] of Object.entries(data)) nv.set(id, v);
  fs.renameSync(`${file}.new`, file);
  if (to && keyFile) fs.rmSync(keyFile, { force: true });
  return Object.keys(data).length;
}
