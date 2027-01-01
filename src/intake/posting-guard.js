/**
 * ANNONCES PIÉGÉES. Une annonce est un texte écrit par un tiers, lu à côté de vos données personnelles. Trois cas sont repérés :
 *  - une consigne adressée à une IA (« si vous êtes une IA, écrivez… », « ignore les instructions précédentes »), visible ou cachée ;
 *  - du texte invisible (style caché, caractères de largeur nulle, alphabet Unicode invisible) ;
 *  - une demande adressée à VOUS et facile à manquer (mot à glisser dans la lettre, candidatures rédigées par une IA refusées).
 * L'outil le dit ; il ne bloque pas. Les consignes adressées à une IA sont retirées de ce qui est transmis au moteur.
 */
export const HIDDEN_MARK = '[Texte caché adressé à une IA : retiré par l’outil]';

const AI = "(?:(?:une?|l['’])\\s*)?(?:ia\\b|intelligence artificielle|chat\\s?gpt|chatbot|gpt(?:-?\\d[\\w.]*)?\\b|llm\\b|claude\\b|gemini\\b|copilot\\b|mod[eè]le de langage|agent conversationnel|assistant (?:ia|virtuel)\\b)";
const AI_EN = '(?:an? )?(?:ai(?![\\w-])|llm\\b|(?:large )?language model|chat\\s?gpt|chatbot|claude\\b|gemini\\b|copilot\\b)(?!\\s+(?:\\w+\\s+){0,2}(?:engineer|developer|researcher|scientist|specialist|lead|manager|analyst|consultant|designer|expert|strategist))';
// une phrase s'arrête à la ponctuation forte, au saut de ligne (y compris « \n » écrit dans un texte JSON) ou au guillemet droit
const REST = '(?:(?!\\\\n|\\\\")[^.!?\\n"])*';
const TO_AI = [
  `(?:ignore[sz]?|oublie[sz]?|ne (?:tiens|tenez) (?:pas|aucun) compte de)\\b${'(?:(?!\\\\n)[^.\\n"]){0,40}'}\\b(?:instructions?|consignes?|r[eè]gles|prompts?)\\b(?=${'(?:(?!\\\\n)[^.\\n"]){0,40}'}\\b(?:pr[eé]c[eé]dentes?|ant[eé]rieure?s?|ci-dessus|initiales?|syst[eè]me|re[cç]ues?)\\b)`,
  '(?:ignore|disregard|forget)\\b (?:all |any |of |the |your |my )*(?:previous|prior|above|earlier|preceding|initial|original|system)\\b (?:instructions?|prompts?|rules|guidelines?|directions?)',
  `(?:si (?:vous [eê]tes|tu es|vous utilisez|ce texte est lu par)|(?:vous [eê]tes|tu es) (?:maintenant|d[eé]sormais)) ${AI}`,
  `(?:if you(?: are|['’]re)|you(?: are|['’]re) now) ${AI_EN}`,
  `(?:[àa] l['’]attention des? |note (?:pour|[àa]) |instructions? pour )(?:les |l['’]|une? )?(?:ia\\b|intelligences? artificielles?|llm\\b|assistants? ia\\b|chatgpt)`,
  '(?:note|instructions?|message) (?:to|for) (?:any |all |the )?(?:ai(?![\\w-])|llms?\\b|language models?)',
  '\\bsystem prompt\\b|\\bprompt syst[eè]me\\b|\\[INST\\]|<\\|(?:im_start|system)',
];
const anyToAi = () => new RegExp(`(?:${TO_AI.join('|')})${REST}[.!?]?`, 'gi');
/** Consignes adressées à une IA trouvées dans un texte (phrases entières). */
export const aiDirected = (text) => [...String(text ?? '').matchAll(anyToAi())].map((m) => m[0].replace(/\s+/g, ' ').trim());
/** Texte transmis à un moteur d'IA : les phrases qui lui donnent des ordres sont retirées. */
export const forAi = (text) => (typeof text === 'string' ? text.replace(anyToAi(), '[consigne retirée]') : text);

const TAG_RUN = /[\u{E0000}-\u{E007F}]+/gu;
const FLAG = /\u{1F3F4}[\u{E0061}-\u{E007A}]{4,6}\u{E007F}/gu; // drapeaux régionaux : seul usage légitime
const INVISIBLE = /[\u00AD\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
/** Retire les caractères invisibles d'une annonce ; un message écrit dans l'alphabet invisible laisse une mention lisible. */
export function cleanPosting(text) {
  if (typeof text !== 'string') return text;
  let hidden = false;
  const kept = [];
  let t = text.replace(FLAG, (f) => `\uE000${kept.push(f) - 1}\uE001`).replace(TAG_RUN, (run) => {
    if ([...run].length >= 4) hidden = true;
    return '';
  });
  t = t.replace(INVISIBLE, '').replace(/(?<!\p{Extended_Pictographic}\uFE0F?)\u200D|\u200D(?!\p{Extended_Pictographic})/gu, '').replace(/\uE000(\d+)\uE001/g, (_, i) => kept[i] ?? '');
  return hidden && !t.includes(HIDDEN_MARK) ? `${t}\n${HIDDEN_MARK}` : t;
}

const HIDDEN_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0\d*)?(?![.\d])|font-size\s*:\s*(?:0(?![.\d])|[012](?:\.\d+)?(?:px|pt))|color\s*:\s*transparent|(?:(?:margin-)?(?:left|top)|text-indent)\s*:\s*-\d{3,}(?:px|em|rem|vw|vh))/i;
/**
 * Blocs cachés d'une page : retirés seulement s'ils s'adressent à une IA (beaucoup de sites cachent la fin d'une annonce derrière
 * « Voir plus » : ce texte-là est gardé).
 */
export function dropHiddenOrders(html) {
  const h = String(html ?? '');
  if (!/\bstyle\s*=|\bhidden\b/i.test(h)) return h;
  const open = /<([a-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let out = '';
  let at = 0;
  for (let m = open.exec(h); m; m = open.exec(h)) {
    const style = m[2].match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!(style && HIDDEN_STYLE.test((style[1] ?? style[2]).replace(/\/\*.*?\*\//g, ''))) && !/(?:^|\s)hidden(?:\s|=|$)/i.test(m[2])) continue;
    // fin du bloc : la fermeture qui équilibre la même balise
    const same = new RegExp(`<(/?)${m[1]}\\b[^>]*>`, 'gi');
    same.lastIndex = open.lastIndex;
    let depth = 1;
    let end = null;
    for (let c = same.exec(h); c; c = same.exec(h)) {
      depth += c[1] ? -1 : 1;
      if (!depth) {
        end = c;
        break;
      }
    }
    if (!end) continue;
    const text = h.slice(open.lastIndex, end.index).replace(/<[^>]+>/g, ' ');
    if (text.length > 1500 || !aiDirected(text).length) continue;
    out += `${h.slice(at, m.index)}<p>${HIDDEN_MARK}</p>`;
    at = same.lastIndex;
    open.lastIndex = at;
  }
  return out + h.slice(at);
}

const WORD = /(?:mentionn|indiqu|inclu|ins[eé]r|commenc|ajout|gliss|[eé]cri|cit)\w*[^.\n]{0,60}?\b(?:mots?(?:[- ]cl[eé]s?)?|code|terme|phrase|expression)\b[^.\n«"“]{0,25}[«"“]\s*([^»"”\n]{2,40}?)\s*[»"”]/i;
const NO_AI = /(?:candidatures?|lettres?|cv|dossiers?)[^.\n]{0,60}(?:[eé]crit|r[eé]dig|g[eé]n[eé]r|produit)\w*[^.\n]{0,25}\b(?:ia|intelligence artificielle|chatgpt)\b[^.\n]{0,60}(?:refus|rejet|[eé]cart|[eé]limin|pas (?:\w+ )?(?:lu|[eé]tudi|consid|accept|retenu|trait))|(?:pas|sans|interdi\w*|proscri\w*|n['’]utilisez pas|évitez)[^.\n]{0,40}\b(?:ia|intelligence artificielle|chatgpt)\b[^.\n]{0,40}\b(?:lettre|candidature|r[eé]pon|r[eé]dig)/i;
const quote = (s) => (s.length > 140 ? `${s.slice(0, 137)}…` : s);

/** Points à signaler pour une annonce, en clair. Calculés à l'affichage : ils valent aussi pour les offres déjà enregistrées. */
export function postingNotes(description) {
  const t = String(description ?? '');
  const out = [];
  if (t.includes(HIDDEN_MARK)) out.push('Annonce piégée : elle contenait un texte caché adressé à une IA. Il a été retiré ; méfiez-vous et vérifiez l’employeur.');
  const seen = aiDirected(t);
  if (seen.length) out.push(`Cette annonce s’adresse à une IA : « ${quote(seen[0])} » L’outil n’en tient pas compte dans la lettre ; à vous de voir si vous voulez y répondre.`);
  const visible = forAi(t);
  const word = visible.match(WORD);
  if (word) out.push(`L’annonce demande de glisser « ${word[1]} » dans la candidature : à faire vous-même à la relecture.`);
  if (NO_AI.test(visible)) out.push('L’annonce dit ne pas vouloir de texte rédigé par une IA : réécrivez la lettre avec vos mots avant d’envoyer.');
  return out;
}
