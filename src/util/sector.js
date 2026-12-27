import { norm } from './text.js';

/** Secteur : champ de la source s'il existe, sinon règles de mots-clés lisibles (jamais deviné par IA). */
const RULES = [
  ['Institution / public', /(ministere|tribunal|mairie|prefecture|collectivite|region ile|conseil departemental|conseil regional|etablissement public|haute autorite|agence regionale|assemblee|fonction publique|service public|organisme public)/],
  ['Association / fondation', /(association|fondation|\bong\b|economie sociale|mecenat)/],
  ['Énergie', /(energie|electricite|gaz|petrole|nucleaire|renouvelable|photovolta)/],
  ['Santé', /(sante|hopital|clinique|pharma|laboratoire|medical)/],
  ['Banque / assurance', /(banque|assurance|mutuelle|credit|finance|gestion d actifs)/],
  ['Numérique / tech', /(logiciel|saas|numerique|\btech\b|informatique|cloud|data)/],
  ['Conseil / agence', /(agence|cabinet|conseil|consulting)/],
  ['Médias / culture', /(media|presse|edition|culture|musee|audiovisuel)/],
  ['Industrie / transport', /(industrie|transport|logistique|automobile|aeronautique|construction)/],
];

export function sectorOf({ company, title, description, rawMeta }) {
  const fromSource = rawMeta?.secteurActiviteLibelle;
  if (fromSource) return String(fromSource);
  const t = norm(`${company ?? ''} ${title ?? ''} ${String(description ?? '').slice(0, 1200)}`);
  return RULES.find(([, re]) => re.test(t))?.[0] ?? 'Non renseigné';
}
