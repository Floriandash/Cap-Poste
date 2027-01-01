import { parentPort, workerData } from 'node:worker_threads';

/**
 * Détection d'un moteur IA dans un FIL À PART : les programmes (claude, codex, agy, gemini…) sont interrogés en synchrone
 * (`spawnSync`), ce qui bloquerait le serveur web tout entier. Ici, seul ce fil attend.
 */
const { kind, opts } = workerData;
const load = {
  claude: async () => (await import('./client.js')).detectClaudeCode,
  codex: async () => (await import('./codex-engine.js')).detectCodex,
  gemini: async () => (await import('./gemini-engine.js')).detectGemini,
  antigravity: async () => (await import('./antigravity-engine.js')).detectAntigravity,
  ollama: async () => (await import('./ollama-engine.js')).detectOllama,
  jobspy: async () => { const m = await import('../sources/jobspy.js'); return (o) => m.detectJobspyUncached({ jobspy: { python: o.python } }); },
}[kind];
try {
  parentPort.postMessage((await load())(opts));
} catch (e) {
  parentPort.postMessage({ state: 'missing', reason: `détection impossible : ${String(e.message).split('\n')[0]}` });
}
