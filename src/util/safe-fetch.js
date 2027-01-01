// Lectures de pages dont l'adresse vient d'ailleurs (annonce collée, site d'emploi, page d'entreprise) : jamais vers votre machine ni
// votre réseau local (redirections comprises), et jamais plus lourdes que prévu.
import { lookup } from 'node:dns/promises';
import net from 'node:net';

const PRIVATE = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(ip, bits, 'ipv6');

const LOCAL_NAME = /(^|\.)(localhost|local|internal|lan|home|home\.arpa)$/;
const isPrivate = (ip, family) => PRIVATE.check(ip, `ipv${family}`);
const refused = () => new Error('adresse locale ou privée : lecture refusée');

/** Refuse les adresses qui ne sont pas publiques. `resolve` : vérifie aussi vers quoi pointe le nom. */
export async function assertPublicUrl(url, { resolve = true } = {}) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw refused();
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const family = net.isIP(host);
  if (family ? isPrivate(host, family) : !host.includes('.') || LOCAL_NAME.test(host)) throw refused();
  if (!family && resolve) {
    const found = await lookup(host, { all: true }).catch(() => []); // nom introuvable : la lecture échouera d'elle-même
    if (found.some((a) => isPrivate(a.address, a.family))) throw refused();
  }
}

/** `fetch` qui contrôle l'adresse à chaque redirection et abandonne un site trop lent. */
export function publicFetch(fetchImpl = fetch, { timeoutMs = 30_000 } = {}) {
  return async (url, init = {}) => {
    let target = String(url);
    const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
    for (let hop = 0; hop < 8; hop++) {
      await assertPublicUrl(target, { resolve: fetchImpl === globalThis.fetch }); // un lecteur de test ne sort pas sur le réseau
      const res = await fetchImpl(target, { ...init, signal, redirect: 'manual' });
      const next = [301, 302, 303, 307, 308].includes(res.status) ? res.headers?.get?.('location') : null;
      if (!next) return res;
      target = new URL(next, target).href;
    }
    throw new Error('trop de redirections');
  };
}

/** Texte de la réponse, lu jusqu'à `max` octets seulement : une page géante ne remplit pas la mémoire. */
export async function limitedText(res, max = 10_000_000) {
  if (!res.body?.getReader) return (await res.text()).slice(0, max);
  const reader = res.body.getReader();
  const chunks = [];
  for (let size = 0; size < max;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, max));
}
