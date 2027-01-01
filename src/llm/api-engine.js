import { nb } from '../util/accord.js';
import { parseJsonAnswer, schemaPrompt, GUARD_TEXT } from './common.js';
import { toStrictJsonSchema } from './codex-engine.js';
import { API_PROVIDERS, modelVar, API_PRIVACY } from './providers.js';

/**
 * Moteur « clé d'API » (option) : OpenAI, Claude (API), Gemini (API), Mistral, Grok, DeepSeek, Kimi, Perplexity ou tout service compatible OpenAI.
 *   POST {base}/chat/completions   Authorization: Bearer <clé>   { model, messages, temperature:0, response_format? }
 *   GET  {base}/models              → modèles disponibles (sauf Perplexity)
 * Réponse validée par le schéma Zod comme pour les autres moteurs (mêmes garde-fous anti-invention) ; un seul nouvel essai si le JSON est invalide.
 * La clé vient du coffre chiffré (keys.js) ; aucun appel réseau n'a lieu à la détection.
 */
export class ApiUnavailableError extends Error {
  unavailable = true;
}

const statusReason = (provider, status) => {
  if (status === 401 || status === 403) return `clé refusée par ${provider} (révoquée ou invalide) : enregistrez-en une nouvelle`;
  if (status === 402) return `solde ou crédit insuffisant chez ${provider}`;
  if (status === 429) return `limite de requêtes ou de crédit atteinte chez ${provider} : désactivé pour cette exécution`;
  return null;
};

const baseOf = (id, ai) => String(id === 'custom' ? ai.customUrl : API_PROVIDERS[id].base || '').replace(/\/$/, '');
const modelOf = (id, ai) => ai.apiModels?.[id] || API_PROVIDERS[id].model;

/**
 * @param {string} id  identifiant du fournisseur (clé de API_PROVIDERS)
 * @param {object} ai  config.ai (apiModels, customUrl, customName, timeoutMs)
 * @param {object} deps { keys, fetchImpl }
 */
export function createApiEngine(id, ai, { keys, fetchImpl = fetch } = {}) {
  const p = API_PROVIDERS[id];
  const name = id === 'custom' && ai.customName ? ai.customName : p.label;
  let tripped = null;
  const stats = { calls: 0, errors: 0 };
  const key = () => keys?.get(id) ?? null;
  const detect = () => {
    if (!baseOf(id, ai)) return { state: 'no-url', reason: 'Adresse du service non renseignée (AI_CUSTOM_URL, ex. https://openrouter.ai/api/v1)' };
    if (!key() && !p.keyOptional) return { state: 'no-key', reason: `Aucune clé d'API enregistrée pour ${name} (bouton « Configurer »)` };
    return { state: 'ready', version: key() ? `clé ${keys.hint(id)}` : 'sans clé', authMethod: 'api_key', model: modelOf(id, ai) };
  };
  const headers = () => ({ 'content-type': 'application/json', ...(key() ? { authorization: `Bearer ${key()}` } : {}) });
  const engine = {
    id,
    label: name,
    kind: 'api',
    caps: { pdf: false },
    stats,
    privacy: API_PRIVACY(id),
    get model() {
      return modelOf(id, ai);
    },
    get detection() {
      return detect();
    },
    reset() {
      tripped = null;
    },
    get reason() {
      const d = detect();
      return d.state !== 'ready' ? d.reason : tripped;
    },
    get available() {
      return engine.reason === null;
    },
    /** Modèles proposés par le fournisseur (appel réseau, à la demande). */
    async listModels() {
      if (!p.models) return { ok: false, models: [], message: `${name} ne fournit pas de liste de modèles : saisissez le nom du modèle` };
      if (detect().state !== 'ready') return { ok: false, models: [], message: detect().reason };
      try {
        const res = await fetchImpl(`${baseOf(id, ai)}/models`, { headers: headers(), signal: AbortSignal.timeout(20000) });
        if (!res.ok) return { ok: false, models: [], message: statusReason(name, res.status) ?? `${name} a répondu ${res.status}` };
        const body = await res.json();
        const models = (body.data ?? body.models ?? []).map((m) => String(m.id ?? m.name ?? '').replace(/^models\//, '')).filter(Boolean).sort();
        return { ok: true, models, message: nb`${models.length} modèle(s)` };
      } catch (e) {
        return { ok: false, models: [], message: `${name} injoignable (${e.cause?.code ?? e.message})` };
      }
    },
    async call({ system, text, schema, model: wanted = null, report = null }) {
      const why = engine.reason;
      if (why) throw new ApiUnavailableError(why);
      const usual = modelOf(id, ai);
      let model = wanted || usual;
      const sys = `${system}\n\n${GUARD_TEXT}\n\n${schemaPrompt(schema)}`;
      const ask = async (extra = '', format = p.format) => {
        stats.calls += 1;
        const rf = format === 'strict' ? { type: 'json_schema', json_schema: { name: 'reponse', strict: true, schema: toStrictJsonSchema(schema) } }
          : format === 'schema' ? { type: 'json_schema', json_schema: { schema: toStrictJsonSchema(schema) } }
            : format === 'object' ? { type: 'json_object' } : null;
        let res;
        try {
          res = await fetchImpl(`${baseOf(id, ai)}/chat/completions`, {
            method: 'POST', headers: headers(), signal: AbortSignal.timeout(ai.timeoutMs),
            body: JSON.stringify({ model, ...(p.sampling === false ? {} : { temperature: 0 }), ...(rf ? { response_format: rf } : {}), messages: [{ role: 'system', content: `${sys}${extra}` }, { role: 'user', content: text }] }),
          });
        } catch (e) {
          if (e?.name === 'TimeoutError') throw new Error(`${name} n’a pas répondu en ${Math.round(ai.timeoutMs / 1000)} s`);
          tripped = `${name} injoignable (${e.cause?.code ?? e.message})`;
          throw new ApiUnavailableError(tripped);
        }
        const r = statusReason(name, res.status);
        if (r) {
          tripped = r;
          throw new ApiUnavailableError(r);
        }
        if (res.status === 400 && rf) return report?.({ retry: true }), ask(extra, 'none'); // format de sortie non géré par ce modèle : consigne dans le texte seulement
        if (res.status === 404 && model !== usual && usual) {
          report?.({ retry: true });
          model = usual; // modèle léger ou performant inconnu du fournisseur : modèle habituel, sans désactiver le moteur
          return ask(extra, format);
        }
        if (res.status === 404) {
          tripped = `Modèle « ${model} » introuvable chez ${name} : choisissez-en un autre (« Lister les modèles »)`;
          throw new ApiUnavailableError(tripped);
        }
        if (!res.ok) throw new Error(`${name} a répondu ${res.status}`);
        const body = await res.json();
        report?.({ model, tokensIn: body?.usage?.prompt_tokens ?? 0, tokensOut: body?.usage?.completion_tokens ?? 0 });
        return parseJsonAnswer(body?.choices?.[0]?.message?.content, schema);
      };
      let r = await ask();
      if (!r.ok) report?.({ retry: true });
      if (!r.ok) r = await ask('\nTA RÉPONSE PRÉCÉDENTE ÉTAIT INVALIDE : renvoie uniquement l’objet JSON demandé.');
      if (!r.ok) {
        stats.errors += 1;
        throw new Error(`Réponse ${name} ${r.error}`);
      }
      return r.data;
    },
  };
  return engine;
}
export { modelVar };
