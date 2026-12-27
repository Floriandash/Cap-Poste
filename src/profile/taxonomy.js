import { norm } from '../util/text.js';

/**
 * Taxonomie métier (communication). Sert à :
 *  - repérer des compétences dans un CV (uniquement si un alias y figure réellement) ;
 *  - repérer les compétences demandées dans une offre ;
 *  - comparer les deux (matching).
 * `kind` : tool = outil / logiciel, skill = compétence métier.
 */
const T = (id, label, kind, aliases = [], group = null) => ({ id, label, kind, group, aliases: [label, ...aliases].map(norm) });

export const TAXONOMY = [
  // — compétences métier
  T('com-interne', 'Communication interne', 'skill', ['comm interne', 'communication employes', 'communication collaborateurs', 'intranet', 'lettre interne', 'newsletter interne'], 'interne'),
  T('com-externe', 'Communication externe', 'skill', ['comm externe', 'communication exterieure', 'interne et externe', 'interne externe'], 'externe'),
  T('com-institutionnelle', 'Communication institutionnelle', 'skill', ['institutionnel', 'communication publique', 'communication des institutions'], 'institutionnel'),
  T('com-corporate', 'Communication corporate', 'skill', ['communication d entreprise', 'communication d\'entreprise', 'communication groupe', 'communication financiere'], 'corporate'),
  T('com-digitale', 'Communication digitale', 'skill', ['communication numerique', 'communication web', 'digital', 'marketing digital', 'webmarketing', 'web marketing'], 'digital'),
  T('com-rse', 'Communication RSE', 'skill', ['rse', 'responsabilite societale', 'developpement durable', 'communication responsable', 'mecenat', 'diversite et inclusion'], 'rse'),
  T('com-crise', 'Gestion de crise', 'skill', ['communication de crise', 'gestion de crise', 'messages sensibles'], 'crise'),
  T('relations-presse', 'Relations presse', 'skill', ['relations medias', 'relation presse', 'relations publiques', 'communique de presse', 'communiques de presse', 'dossier de presse', 'dossiers de presse', 'revue de presse', 'attache de presse', 'media relations'], 'presse'),
  T('reseaux-sociaux', 'Réseaux sociaux', 'skill', ['community management', 'community manager', 'social media', 'animation de communautes', 'gestion de reseaux sociaux', 'gestions de reseaux sociaux'], 'social'),
  T('redaction', 'Rédaction éditoriale', 'skill', ['redaction', 'redactionnel', 'ligne editoriale', 'contenus editoriaux', 'creation de contenus', 'creation de contenu', 'content marketing', 'copywriting', 'redacteur', 'redactrice', 'editorial', 'strategie editoriale', 'storytelling', 'brand content', 'production de contenu'], 'redaction'),
  T('marque-employeur', 'Marque employeur', 'skill', ['employer branding', 'attractivite employeur', 'marque employeur'], 'rh'),
  T('evenementiel', 'Événementiel', 'skill', ['evenement', 'evenements', 'evenementiel', 'organisation d evenements', 'organisation d\'evenements', 'seminaire', 'conference', 'salon', 'salons'], 'event'),
  T('newsletter', 'Newsletters / emailing', 'skill', ['newsletter', 'newsletters', 'emailing', 'e-mailing', 'campagnes email', 'email marketing', 'e-mailings'], 'email'),
  T('video', 'Production vidéo', 'skill', ['video', 'montage video', 'production video', 'contenu video', 'motion design', 'tournage', 'reportage'], 'video'),
  T('print', 'Supports print', 'skill', ['print', 'supports de communication', 'plaquette', 'brochure', 'affiche', 'flyer', 'edition', 'publication papier'], 'print'),
  T('veille', 'Veille', 'skill', ['veille', 'veille media', 'veille mediatique', 'veille informationnelle'], 'veille'),
  T('kpi', 'KPI / reporting', 'skill', ['kpi', 'indicateurs de performance', 'reporting', 'tableau de bord', 'analyse des performances', 'mesure de performance', 'analytics', 'bilan'], 'kpi'),
  T('seo', 'SEO', 'skill', ['seo', 'referencement naturel', 'referencement', 'sea', 'sem'], 'seo'),
  T('plan-com', 'Plan / stratégie de communication', 'skill', ['plan de communication', 'strategie de communication', 'plan de com', 'strategie de com', 'campagne de communication', 'campagnes de communication', 'communication de campagne'], 'strategie'),
  T('identite-visuelle', 'Identité visuelle / charte graphique', 'skill', ['identite visuelle', 'charte graphique', 'charte editoriale', 'branding', 'brand'], 'design'),
  T('coordination-agences', 'Coordination agences / prestataires', 'skill', ['agences', 'agence', 'prestataires', 'coordination des prestataires', 'pilotage de prestataires', 'appel d offres', 'cahier des charges'], 'pilotage'),
  T('gestion-projet', 'Gestion de projet', 'skill', ['gestion de projet', 'gestion de projets', 'chef de projet', 'conduite de projet', 'pilotage de projet'], 'pilotage'),
  T('ia', 'IA générative / outils IA', 'skill', ['intelligence artificielle', 'ia generative', 'outils ia', 'chatgpt', 'outils d intelligence artificielle', 'prompt', 'ia '], 'ia'),
  T('webmastering', 'Gestion de site web / CMS', 'skill', ['gestion de site', 'gestion du site web', 'webmaster', 'webmastering', 'mise a jour de site', 'cms', 'contribution web', 'site internet'], 'web'),
  T('journalisme', 'Journalisme', 'skill', ['journalisme', 'journaliste', 'reportage', 'carte de presse', 'interview'], 'redaction'),
  T('podcast', 'Podcast / audio', 'skill', ['podcast', 'podcasts', 'audio', 'radio'], 'video'),
  T('photographie', 'Photographie', 'skill', ['photographie', 'photographe', 'photo reportage', 'prise de vue'], 'design'),
  T('affaires-publiques', 'Affaires publiques / lobbying', 'skill', ['affaires publiques', 'lobbying', 'relations institutionnelles', 'plaidoyer'], 'institutionnel'),
  // — développement commercial (groupe « vente »)
  T('business-dev', 'Business development', 'skill', ['business development', 'business developer', 'developpement commercial', 'developpement des ventes', 'business dev'], 'vente'),
  T('b2b', 'B2B', 'skill', ['b2b', 'btob', 'b to b'], 'vente'),
  T('prospection', 'Prospection', 'skill', ['prospection', 'prospecter', 'cold calling', 'cold call', 'phoning', 'lead generation', 'generation de leads', 'sourcing de clients'], 'vente'),
  T('negociation', 'Négociation / closing', 'skill', ['negociation', 'negocier', 'closing', 'signature de contrats'], 'vente'),
  T('vente', 'Vente', 'skill', ['vente', 'ventes', 'commercial', 'commerciale', 'sales', 'objectifs commerciaux', 'portefeuille clients', 'grands comptes', 'key account', 'chiffre d affaires'], 'vente'),
  T('relation-client', 'Relation client', 'skill', ['relation client', 'relations clients', 'relation et besoins', 'besoins des clients', 'fidelisation', 'customer success', 'suivi client', 'satisfaction client'], 'vente'),
  T('presentation-offre', "Présentation d'offre / pitch", 'skill', ['pitch', 'presentation de l offre', 'valorisation d une offre', 'argumentaire', 'demonstration', 'demo produit'], 'vente'),
  T('partenariats', 'Partenariats', 'skill', ['partenariat', 'partenariats', 'developpement de partenariats'], 'vente'),
  T('acquisition', 'Acquisition', 'skill', ['acquisition', 'growth', 'growth marketing'], 'digital'),
  T('crm', 'CRM', 'tool', ['crm', 'salesforce', 'hubspot', 'pipedrive', 'zoho crm', 'sales navigator', 'dynamics 365'], 'vente'),
  T('anglais', 'Anglais', 'skill', ['anglais', 'english', 'bilingue', 'anglais courant', 'anglais professionnel'], 'langue'),
  // — outils
  T('wordpress', 'WordPress', 'tool', ['wordpress', 'wp'], 'cms'),
  T('drupal', 'Drupal', 'tool', [], 'cms'),
  T('typo3', 'TYPO3', 'tool', ['typo3', 'sitecore', 'joomla', 'wix', 'squarespace'], 'cms'),
  T('canva', 'Canva', 'tool', [], 'design'),
  T('adobe', 'Adobe Creative Cloud', 'tool', ['adobe', 'suite adobe', 'creative cloud'], 'design'),
  T('indesign', 'Adobe InDesign', 'tool', ['indesign'], 'design'),
  T('photoshop', 'Adobe Photoshop', 'tool', ['photoshop'], 'design'),
  T('illustrator', 'Adobe Illustrator', 'tool', ['illustrator'], 'design'),
  T('premiere', 'Adobe Premiere Pro', 'tool', ['premiere pro', 'premiere', 'after effects'], 'video'),
  T('figma', 'Figma', 'tool', [], 'design'),
  T('playplay', 'PlayPlay', 'tool', ['play play'], 'video'),
  T('capcut', 'CapCut', 'tool', [], 'video'),
  T('mailjet', 'Mailjet', 'tool', [], 'email'),
  T('brevo', 'Brevo', 'tool', ['sendinblue'], 'email'),
  T('mailchimp', 'Mailchimp', 'tool', ['sarbacane', 'sendgrid'], 'email'),
  T('visibrain', 'Visibrain', 'tool', ['talkwalker', 'meltwater', 'cision', 'onclusive'], 'veille'),
  T('m365', 'Microsoft 365', 'tool', ['microsoft 365', 'office 365', 'm365', 'pack office', 'suite office', 'microsoft office', 'powerpoint', 'excel', 'word', 'sharepoint', 'teams'], 'bureautique'),
  T('linkedin', 'LinkedIn', 'tool', [], 'social'),
  T('instagram', 'Instagram', 'tool', [], 'social'),
  T('facebook', 'Facebook', 'tool', [], 'social'),
  T('x-twitter', 'X (Twitter)', 'tool', ['twitter'], 'social'),
  T('tiktok', 'TikTok', 'tool', [], 'social'),
  T('youtube', 'YouTube', 'tool', [], 'social'),
  T('hootsuite', 'Outils de planification social media', 'tool', ['hootsuite', 'agorapulse', 'buffer', 'sprout social', 'swello', 'planoly'], 'social'),
  T('analytics-tool', 'Google Analytics / Matomo', 'tool', ['google analytics', 'matomo', 'looker studio', 'data studio'], 'kpi'),
  T('notion', 'Notion / Trello / Asana', 'tool', ['notion', 'trello', 'asana', 'monday', 'jira'], 'pilotage'),
  T('lumapps', 'Outils intranet (LumApps, Jalios…)', 'tool', ['lumapps', 'jalios', 'yammer', 'viva engage', 'workplace', 'slack'], 'interne'),
];

const BY_ID = new Map(TAXONOMY.map((t) => [t.id, t]));
export const skillById = (id) => BY_ID.get(id);

function hasAlias(normText, alias) {
  if (!alias) return false;
  const a = alias.trim();
  if (!normText.includes(a)) return false; // rapide : toutes les règles ci-dessous exigent la présence littérale de l'alias
  if (a.length <= 3) return new RegExp(`(^|[^a-z0-9])${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(normText);
  return normText.includes(` ${a} `) || normText.startsWith(`${a} `) || normText.endsWith(` ${a}`) || normText === a || new RegExp(`(^|[^a-z0-9])${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s|x)?([^a-z0-9]|$)`).test(normText);
}

/** Renvoie les ids de la taxonomie dont un alias apparaît dans le texte. */
export function detectSkills(text) {
  const n = ` ${norm(text)} `;
  const out = [];
  for (const t of TAXONOMY) {
    const hit = t.aliases.find((a) => hasAlias(n, a));
    if (hit) out.push(t.id);
  }
  return out;
}

/** Première ligne du texte où l'un des alias de la compétence apparaît (preuve lisible). */
export function findSkillSnippet(text, id) {
  for (const line of String(text).split(/\r?\n/)) {
    const l = line.trim();
    if (l.length > 2 && detectSkills(l).includes(id)) return l.length > 140 ? l.slice(0, 139) + '…' : l;
  }
  return null;
}
