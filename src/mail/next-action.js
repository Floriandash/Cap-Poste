/**
 * PROCHAINE ACTION proposée pour chaque type de réponse (règles fixes, aucune IA, aucune action automatique) :
 * c'est une suggestion affichée avec la réponse (notification, fiche d'offre, terminal) ; rien n'est envoyé.
 */
const ACTIONS = {
  REFUSAL: { code: 'thank_and_feedback', label: 'Remercier, et demander un retour si vous le souhaitez', detail: 'Un court remerciement garde la porte ouverte ; vous pouvez demander les raisons du refus.', urgency: 'low' },
  INTERVIEW: { code: 'confirm_interview', label: 'Confirmer l’entretien et le préparer', detail: 'Répondez rapidement (sous 24 à 48 h), confirmez le créneau, puis ouvrez « Préparer mon entretien ».', urgency: 'high' },
  OFFER: { code: 'answer_offer', label: 'Étudier la proposition et répondre', detail: 'Vérifiez le contrat, la rémunération et la date de début avant d’accepter ; demandez un délai de réflexion si besoin.', urgency: 'high' },
  AVAILABILITY: { code: 'send_availability', label: 'Proposer vos disponibilités', detail: 'Répondez avec 2 ou 3 créneaux précis dans les jours qui viennent.', urgency: 'high' },
  INFO_REQUEST: { code: 'send_documents', label: 'Envoyer les informations ou pièces demandées', detail: 'Répondez avec exactement ce qui est demandé (documents, prétentions, références) ; ne donnez que des faits exacts.', urgency: 'high' },
  POSITIVE: { code: 'reply_interest', label: 'Répondre pour confirmer votre intérêt', detail: 'Remerciez, confirmez votre motivation et demandez la suite du processus.', urgency: 'medium' },
  AUTO_REPLY: { code: 'none', label: 'Aucune action : accusé de réception ou réponse automatique', detail: 'Votre candidature est bien arrivée ; si rien ne vient, elle sortira du suivi toute seule.', urgency: 'none' },
  OTHER: { code: 'read_and_decide', label: 'Lire le message et décider', detail: 'Le message n’a pas pu être classé avec certitude.', urgency: 'medium' },
};

/** @returns {{code:string,label:string,detail:string,urgency:'high'|'medium'|'low'|'none'}} */
export function nextActionFor(category, flags = []) {
  const a = ACTIONS[category] ?? ACTIONS.OTHER;
  if (category === 'INTERVIEW' && flags.includes('reschedule')) return { ...a, label: 'Confirmer le report de l’entretien', detail: 'Le recruteur demande à déplacer l’entretien : répondez, puis mettez à jour la date dans la fiche.' };
  if (category === 'INTERVIEW' && flags.includes('availability')) return { ...a, label: 'Confirmer l’entretien en proposant vos disponibilités', detail: 'L’invitation demande aussi vos disponibilités : répondez avec 2 ou 3 créneaux, puis préparez l’entretien.' };
  return a;
}

export const nextActionText = (category, flags) => nextActionFor(category, flags).label;
