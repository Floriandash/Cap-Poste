import { roleOf, roleText, companyKnown, companyText } from './letter.js';
import { oneLine } from '../mail/templates.js';
import { isSpontaneous } from '../sources/labels.js';
import { humanPunctuation } from '../util/text.js';

/** Formule d'appel : « Madame Dupont, » si le nom et la civilité sont connus, sinon « Madame, Monsieur, » (la fonction est rappelée en tête). */
function greeting(contact) {
  if (!contact?.name) return { hello: 'Madame, Monsieur,', attention: '' };
  const last = contact.name.trim().split(/\s+/).slice(-1)[0];
  const attention = `À l'attention ${!contact.civility && /^[aeiouyàâéèêëîïôöùûü]/i.test(contact.name.trim()) ? "d'" : 'de '}${contact.civility ? `${contact.civility} ` : ''}${contact.name}${contact.role ? `, ${contact.role}` : ''}.`;
  return { hello: contact.civility ? `${contact.civility} ${last},` : 'Madame, Monsieur,', attention };
}

/**
 * E-mail de candidature. `core` : texte rédigé pour CETTE offre (contrôlé par ailleurs) ; l'appel, la mention des pièces jointes
 * et la signature restent fixes, construits sans IA (personne à contacter, civilité).
 */
export function buildApplicationEmail({ offer, profile, withLetter = true, gender = '', contact = null, core = null }) {
  const id = profile.identity;
  const role = oneLine(roleOf(offer.title));
  const ref = offer.source === 'francetravail' && offer.source_id ? ` (réf. ${offer.source_id})` : '';
  const subject = oneLine(`Candidature${isSpontaneous(offer) ? ' spontanée' : ''} : ${role}, ${id.full_name}${ref}`);
  const g = greeting(contact);
  const attach = withLetter ? 'Vous trouverez ci-joint mon CV et ma lettre de motivation.' : 'Vous trouverez ci-joint mon CV.';
  if (core && String(core).trim()) {
    const body = `${g.attention ? `${g.attention}\n\n` : ''}${g.hello}\n\n${String(core).trim()}\n\n${attach} Je reste à votre disposition pour échanger.\n\nCordialement,\n${id.full_name}\n${[id.phone, id.email].filter(Boolean).join(' · ')}`;
    return { subject, body: humanPunctuation(body) };
  }
  const body = `${g.attention ? `${g.attention}\n\n` : ''}${g.hello}\n\nJe vous adresse ${isSpontaneous(offer) ? 'une candidature spontanée pour un' : 'ma candidature au'} poste de ${roleText(offer.title, gender)}${companyKnown(offer) ? ` chez ${companyText(offer)}` : ''}${ref}. ${withLetter ? 'Vous trouverez ci-joint mon CV et ma lettre de motivation.' : 'Vous trouverez ci-joint mon CV.'}

Je reste à votre disposition pour échanger.

Cordialement,
${id.full_name}
${[id.phone, id.email].filter(Boolean).join(' · ')}`;
  return { subject, body: humanPunctuation(body) };
}
