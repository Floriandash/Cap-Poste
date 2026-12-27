import { detectSkills, skillById } from './profile/taxonomy.js';

/**
 * ENTRETIEN PAR ÉTAPE. Un appel de présélection, un entretien avec l'équipe et un entretien final ne se préparent pas pareil : le plan
 * change l'ordre et le choix des questions, le but de l'échange et ce que vous pouvez demander. Le retour que VOUS notez après un tour
 * sert au suivant ; rien n'est supposé sur ce qui s'est dit.
 */
export const STAGES = {
  telephone: {
    label: 'Premier contact (téléphone ou RH)',
    goal: 'Vérifier que vous correspondez et que l’essentiel est compatible. Souvent 15 à 30 minutes : des réponses courtes.',
    tips: ['Gardez l’annonce et votre CV sous les yeux.', 'Préparez vos conditions avant l’appel : salaire, disponibilité, télétravail.', 'Terminez en demandant la suite et le délai.'],
    first: ['Présentation', 'Motivation', 'Conditions', 'Langues'],
    extra: () => [['Parcours', 'Pourquoi cherchez-vous un nouveau poste ?', 'À formuler par vous : une raison vraie, tournée vers ce que vous cherchez, sans critiquer un employeur.'], ['Conditions', 'Avez-vous d’autres candidatures en cours ?', 'Répondez franchement et simplement ; vous n’avez pas à nommer les entreprises.']],
    ask: () => ['Comment se déroule la suite, et qui vais-je rencontrer ?', 'Quel est le délai de décision ?', 'Le poste est-il une création ou un remplacement ?', 'Quelle est la fourchette de salaire prévue ?', 'Quelle est l’organisation du télétravail et des horaires ?'],
  },
  equipe: {
    label: 'Entretien avec l’équipe ou le manager',
    goal: 'Montrer comment vous travaillez, exemples à l’appui. C’est l’étape des questions précises et des mises en situation.',
    tips: ['Un exemple par compétence : contexte, ce que vous avez fait, résultat.', 'Apportez deux ou trois réalisations montrables.', 'Dites « je » pour votre part, « nous » pour l’équipe.'],
    first: ['Compétence', 'Expérience', 'Situation', 'Réussite', 'Faiblesse'],
    extra: () => [['Méthode', 'Comment vous y prendriez-vous pendant votre premier mois ?', 'À construire par vous à partir de l’annonce : écouter, comprendre l’existant, puis une première action utile.'], ['Situation', 'Racontez un désaccord au travail et comment vous l’avez réglé.', 'Choisissez un exemple réel. Restez sur les faits et sur ce que vous avez fait pour avancer.']],
    ask: (tools) => ['À quoi ressemble une semaine type à ce poste ?', 'Quelles seront les trois priorités des six premiers mois ?', tools.length ? `Quels outils utilisez-vous au quotidien (${tools.slice(0, 3).join(', ')}…) ?` : 'Quels outils utilisez-vous au quotidien ?', 'Avec qui travaillerai-je le plus ?', 'Qu’est-ce qui a bien marché, et moins bien, sur ce poste jusqu’ici ?'],
  },
  final: {
    label: 'Entretien final (direction)',
    goal: 'Confirmer l’envie des deux côtés et s’accorder sur les conditions. On parle vision, projection et décision.',
    tips: ['Relisez ce qui a été dit aux tours précédents et restez cohérent.', 'Ayez votre fourchette de salaire et votre date de début en tête.', 'Dites clairement si le poste vous intéresse.'],
    first: ['Motivation', 'Conditions', 'Réussite', 'Expérience'],
    extra: () => [['Projection', 'Où vous voyez-vous dans trois ans ?', 'À formuler par vous : ce que vous voulez apprendre et la responsabilité que vous visez, en lien avec ce poste.'], ['Projection', 'Pourquoi devrions-nous vous choisir ?', 'Reprenez deux besoins cités dans l’annonce et, pour chacun, un exemple réel de votre parcours.']],
    ask: () => ['Qu’attendez-vous de ce poste au bout d’un an ?', 'Quels sont les projets importants de l’organisation dans les mois qui viennent ?', 'Reste-t-il un point de ma candidature qui vous fait hésiter ?', 'Quand prendrez-vous votre décision ?', 'Quelles sont les conditions proposées : salaire, contrat, date de début ?'],
  },
};
export const isStage = (s) => Object.hasOwn(STAGES, s ?? '');

const HARD = /(difficil|h[eé]sit|mal r[eé]pondu|pas su|bloqu|flou|insist|manqu|compliqu|doute|r[eé]serv|faible|oubli|court|stress)/i;

/** Ce que votre retour du tour précédent change : une ligne par point noté, avec un exemple réel du profil quand il y en a un. */
export function followUps(notes, evidenceFor) {
  return String(notes ?? '').split(/\n+|(?<=[.?!])\s+/).map((l) => l.replace(/^[\s\-•*]+/, '').trim()).filter((l) => l.length > 8 && (l.includes('?') || HARD.test(l))).slice(0, 6).map((point) => {
    const id = detectSkills(point).find((x) => skillById(x));
    const ev = id ? evidenceFor(id) : null;
    const how = ev ? `Appuyez-vous sur ${ev.exp} : ${ev.bullet}` : id ? `« ${skillById(id).label} » n’a pas d’exemple précis dans vos CV : préparez-en un réel, ou dites où vous en êtes.` : point.includes('?') ? 'Cette question peut revenir : notez votre meilleure réponse et tenez la même version.' : 'Préparez une réponse plus claire sur ce point, avec un exemple vrai.';
    return { point, how };
  });
}

/** Plan adapté à l'étape : questions triées (les plus probables d'abord), questions propres à l'étape, questions à poser. */
export function forStage(prep, stage, { notes = '', tools = [], evidenceFor }) {
  if (!isStage(stage)) return prep;
  const s = STAGES[stage];
  const rank = (q) => (s.first.includes(q.category) ? s.first.indexOf(q.category) : 50);
  const extra = s.extra().map(([category, question, text]) => ({ category, question, answer: { text, evidence: [], gap: true } }));
  const sorted = [...prep.questions].sort((a, b) => rank(a) - rank(b));
  const questions = [...sorted.slice(0, 5), ...extra, ...sorted.slice(5)].slice(0, 10).map((q, i) => ({ ...q, id: `q${i + 1}` }));
  return { ...prep, stage, goal: s.goal, tips: s.tips, questions, askRecruiter: s.ask(tools), followUps: followUps(notes, evidenceFor) };
}
