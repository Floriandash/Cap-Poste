import { nb } from '../util/accord.js';
import { spawnSync } from 'node:child_process';
import { parseJsonAnswer, schemaPrompt, GUARD_TEXT } from './common.js';
import { toStrictJsonSchema } from './codex-engine.js';

/**
 * Moteur Ollama : modèles locaux (aucun compte, aucun abonnement, aucune donnée ne quitte l'ordinateur). API HTTP d'Ollama :
 *   GET  {hôte}/api/tags   → modèles installés
 *   POST {hôte}/api/chat   { model, messages, stream:false, format:<schéma JSON>, options:{temperature:0} } → { message:{content} }
 * Par défaut l'hôte doit être l'ordinateur lui-même (127.0.0.1) : un hôte distant exige OLLAMA_ALLOW_REMOTE=true (vos CV y seraient envoyés).
 * Les modèles locaux sont en général moins fiables que Claude / Codex / Gemini en français : ils servent de secours ou d'économie, jamais de juge unique
 * (les garde-fous anti-invention s'appliquent comme pour les autres moteurs).
 */
export class OllamaUnavailableError extends Error {
  unavailable = true;
}

const isLocal = (host) => {
  try {
    const h = new URL(host).hostname;
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(h);
  } catch {
    return false;
  }
};

/** Détection synchrone (sous-processus Node pour interroger /api/tags sans bloquer l'application). */
export function detectOllama({ host = 'http://127.0.0.1:11434', model = '', allowRemote = false, spawnSyncImpl = spawnSync } = {}) {
  if (!isLocal(host) && !allowRemote) return { state: 'refused', reason: `Ollama sur un hôte distant (${host}) : refusé par défaut, vos CV y seraient envoyés. Utilisez l’hôte local ou définissez OLLAMA_ALLOW_REMOTE=true` };
  const script = `fetch(process.argv[1]+'/api/tags',{signal:AbortSignal.timeout(3000)}).then(r=>r.json()).then(j=>{console.log(JSON.stringify((j.models||[]).map(m=>m.name)))}).catch(e=>{console.error(e.cause?.code||e.message);process.exit(2)})`;
  const r = spawnSyncImpl(process.execPath, ['-e', script, host], { encoding: 'utf8', timeout: 8000 });
  if (r.status !== 0) return { state: 'missing', reason: `Ollama ne répond pas sur ${host} : installez-le (https://ollama.com), lancez « ollama serve » puis « ollama pull <modèle> »` };
  let models = [];
  try {
    models = JSON.parse(r.stdout);
  } catch {
    /* réponse inattendue */
  }
  if (!models.length) return { state: 'no-model', reason: 'Ollama est lancé mais aucun modèle n’est installé : « ollama pull qwen2.5:7b » (ou un autre modèle)' };
  const wanted = model && models.find((m) => m === model || m.startsWith(`${model}:`));
  if (model && !wanted) return { state: 'no-model', reason: `Modèle « ${model} » absent d’Ollama (installés : ${models.slice(0, 5).join(', ')}) : « ollama pull ${model} »` };
  return { state: 'ready', version: nb`${models.length} modèle(s)`, authMethod: 'local', model: wanted || models[0], models };
}

/**
 * @param {object} ai    config.ai (ollamaHost, ollamaModel, timeoutMs)
 * @param {object} deps  { fetchImpl, detect }
 */
export function createOllamaEngine(ai, { fetchImpl = fetch, detect = detectOllama } = {}) {
  const host = (ai.ollamaHost || 'http://127.0.0.1:11434').replace(/\/$/, '');
  let detection = null;
  let tripped = null;
  const stats = { calls: 0, errors: 0 };
  const getDetection = () => {
    if (detection) return detection;
    const d = detect({ host, model: ai.ollamaModel, allowRemote: Boolean(ai.ollamaAllowRemote) });
    if (d.state !== 'checking') detection = d;
    return d;
  };
  return {
    id: 'ollama',
    label: 'Ollama (local)',
    kind: 'local',
    caps: { pdf: false },
    stats,
    get model() {
      return ai.ollamaModel || getDetection().model || 'aucun modèle';
    },
    get detection() {
      return getDetection();
    },
    reset() {
      detection = null;
      tripped = null;
    },
    get reason() {
      const d = getDetection();
      if (d.state !== 'ready') return d.reason;
      return tripped;
    },
    get available() {
      return this.reason === null;
    },
    async call({ system, text, schema, model: wanted = null, report = null }) {
      const why = this.reason;
      if (why) throw new OllamaUnavailableError(why);
      const model = wanted || ai.ollamaModel || getDetection().model;
      const ask = async (extra = '') => {
        stats.calls += 1;
        let res;
        try {
          res = await fetchImpl(`${host}/api/chat`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: AbortSignal.timeout(ai.timeoutMs),
            body: JSON.stringify({
              model,
              stream: false,
              format: toStrictJsonSchema(schema),
              options: { temperature: 0 },
              messages: [
                { role: 'system', content: `${system}\n\n${GUARD_TEXT}\n\n${schemaPrompt(schema)}${extra}` },
                { role: 'user', content: text },
              ],
            }),
          });
        } catch (e) {
          if (e?.name === 'TimeoutError') throw new Error(`Ollama n’a pas répondu en ${Math.round(ai.timeoutMs / 1000)} s`);
          tripped = `Ollama inutilisable (${e.cause?.code ?? e.message})`;
          throw new OllamaUnavailableError(tripped);
        }
        if (res.status === 404) {
          tripped = `Modèle « ${model} » introuvable dans Ollama : « ollama pull ${model} »`;
          throw new OllamaUnavailableError(tripped);
        }
        if (!res.ok) throw new Error(`Ollama a répondu ${res.status}`);
        const body = await res.json();
        report?.({ model, tokensIn: body?.prompt_eval_count ?? 0, tokensOut: body?.eval_count ?? 0 });
        return parseJsonAnswer(body?.message?.content, schema);
      };
      let r = await ask();
      if (!r.ok) report?.({ retry: true });
      if (!r.ok) r = await ask('\nTA RÉPONSE PRÉCÉDENTE ÉTAIT INVALIDE : renvoie uniquement l’objet JSON demandé.');
      if (!r.ok) {
        stats.errors += 1;
        throw new Error(`Réponse Ollama ${r.error}`);
      }
      return r.data;
    },
  };
}
