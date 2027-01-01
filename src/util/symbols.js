// Les icônes d'un modèle Word (police Wingdings) sont des lettres déguisées : sans la police, « ) » s'affiche à la place du téléphone
// et « * » à la place de l'enveloppe.
const WINGDINGS = { 0x22: '✂', 0x28: '☎', 0x29: '✆', 0x2a: '✉', 0x2b: '✉', 0x46: '☞', 0x6c: '●', 0x6e: '■', 0x76: '❖', 0xa7: '▪', 0xd8: '➢', 0xfc: '✓' };
export const wingdings = (c) => (/\s/.test(c) ? c : WINGDINGS[c.charCodeAt(0) & 0xff] ?? '•');

/** Lettres déjà importées : « ) 06 … » redevient « ✆ 06 … », « * nom@… » redevient « ✉ nom@… ». */
export const repairContactSymbols = (text) => String(text ?? '')
  .replace(/(^|[\t|·•]| {2})([ \t]*)[)\uF028\uF029][ \t]*(?=(?:\+33|0)[\d .-]{8,})/gm, '$1$2✆ ')
  .replace(/(^|[\t|·•]| {2})([ \t]*)[*\uF02A\uF02B][ \t]*(?:\|[ \t]*)?(?=[\w.+-]+@[\w-]+\.)/gm, '$1$2✉ ');
