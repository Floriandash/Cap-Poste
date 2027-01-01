/** Une IA peut-elle traiter cette tâche ? (tolère les faux moteurs des tests, qui n'ont que `available`) */
export const canUse = (llm, task) => Boolean(llm && (typeof llm.availableFor === 'function' ? llm.availableFor(task) : llm.available));

const NAMES = { claude: 'Claude', codex: 'ChatGPT (Codex)', gemini: 'Gemini', ollama: 'Ollama' };
/** « Claude », « ChatGPT (Codex) puis Claude »… : moteurs qui traiteraient la tâche (pour les messages d'attente). */
export function engineNames(llm, task) {
  const chain = llm?.chainOf?.(task) ?? null;
  if (!chain) return 'l’IA';
  const ready = chain.filter((id) => llm.engines[id].available);
  return ready.length ? ready.map((id) => NAMES[id]).join(' puis ') : 'l’IA';
}
