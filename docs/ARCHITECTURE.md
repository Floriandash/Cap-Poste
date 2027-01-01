# Architecture technique

Agent **local** de recherche d'emploi et de préparation de candidatures. Node.js ≥ 22 (ESM, sans étape de build),
SQLite (`better-sqlite3`), interface web locale (Express, rendu serveur). Rien ne part sur Internet sans action
explicite, hormis les appels aux services que vous configurez (France Travail, et Claude Code en local pour l'IA).

## Principes non négociables

| Principe | Mise en œuvre |
|---|---|
| Ne jamais inventer | Le profil est extrait des CV puis **vérifié mot à mot** (`profile/verify.js`) : tout élément absent des CV est retiré et signalé. Les textes générés (explications, lettres) passent un **garde-fou** (`matching/guard.js`) : nombres, années, outils, noms propres doivent figurer dans le profil ou l'offre. Le CV « adapté » est un **réordonnancement déterministe** de textes existants (aucune génération). Les éléments cités par le candidat mais absents des CV (`profile/hints.js`) ne sont jamais utilisés dans un document. |
| Aucun envoi automatique par défaut | `AUTO_APPLY=false`. Même à `true` : seuil, adresse e-mail **publiée dans l'offre**, transport réel, lettre saine, plafond, 1 envoi / entreprise / 30 j. Aucun formulaire n'est jamais soumis. Le transport « fichier » (défaut) ne peut rien envoyer. |
| Respect des sources | Pas de contournement de CAPTCHA / anti-bot / authentification. Sources non automatisables → import manuel d'URL. Voir `docs/SOURCES.md`. |
| Secrets hors Git | `.env`, `data/` (base, CV, jetons OAuth, journaux, e-mails simulés) ignorés. Aucun mot de passe Outlook : OAuth device code, permissions `Mail.Send` + `Mail.Read` seulement (donc aucune suppression possible), jetons 0600 et chiffrables. |
| Traçabilité | Chaque action → table `action_log` + `data/logs/agent-AAAA-MM-JJ.jsonl` (date, source, offre, action, résultat, erreur). |
| Dégradation gracieuse | Sans Claude Code connecté (abonnement) : scoring heuristique + lettre par gabarit. Sans identifiants France Travail (ou si l’API échoue) : lecture du site public. Sans Graph : e-mails dans `data/outbox/`. Échec d'une étape quotidienne : les suivantes s'exécutent. |

## Vue d'ensemble

```
 data/cv/*.pdf ──► profile/ ──────────────► candidate_profile, resumes        (Phase 1)
                   texte → profil → vérification

 France Travail API ┐
 import manuel      ├► sources/ ► filtres ► dedupe ► job_offers + applications  (Phase 2)
 sites carrière     ┘   (Offer normalisée)  URL/id/empreinte/hash   status=DISCOVERED

 job_offers ► matching/ ► score pondéré 0-100, pourquoi / vigilance, CV conseillé (Phase 3)
                          heuristiques (toujours) + IA (si Claude Code) + plafonds + garde-fou

 applications ◄► web/ (Phase 4)  tableau de bord, validation, édition, ajout manuel
      │          REVIEW → READY → APPROVED → APPLIED → REJECTED | INTERVIEW | OFFER | CLOSED
      ▼
 documents/ (Phase 5)  choix du CV · lettre (IA contrôlée / gabarit) · CV adapté · PDF · e-mail de candidature
      ▼
 mail/ + apply.js + notify.js (Phase 6)  fichier · lecture Outlook Web / IMAP · notifications · AUTO_APPLY (simulé)
      ▼
 mail/inbox.js (Phase 7)  lecture seule de la boîte → classification → REJECTED / INTERVIEW + notification
      ▼
 search-schedule.js             recherche quotidienne (aucun envoi)
```

## Modules (`src/`)

| Dossier / fichier | Rôle |
|---|---|
| `config.js` | Variables d'environnement + `config/search.json` (préférences sans donnée personnelle). |
| `db/` | Schéma SQLite (`candidate_profile, resumes, job_offers, applications, contacts, email_events` + `action_log, notifications, search_runs, state`), enregistrement des offres (`jobs.js`). |
| `profile/` | `extract-text` (unpdf), `parse-cv` (parseur déterministe), `verify` (anti-invention, réparation des artefacts d'extraction, écarts entre CV), `taxonomy` (compétences / outils), `build` (import, IA optionnelle sur PDF), `hints`. |
| `sources/` | `francetravail` (OAuth, pagination, mapping), `manual` (URL + texte), `careersite` (JSON-LD, robots.txt), `index` (filtres + collecte + dédoublonnage). |
| `matching/` | `dedupe`, `heuristics` (sous-scores, pondérations, plafonds), `ai` (sortie structurée), `explain`, `guard`, `index` (orchestration + persistance). |
| `documents/` | `cv-select`, `letter` (génération + validation + gabarit), `render` (CV adapté et lettre en PDF), `application-email`, `prepare`. |
| `mail/` | `index` (transports fichier / Outlook Web / IMAP), `outlook-web`, `imap`, `eml`, `templates`, `classify`, `inbox`. |
| `applications.js` | Machine à états des candidatures (transitions validées). |
| `apply.js`, `notify.js`, `pipeline.js`, `hooks.js` | Envoi, notifications, enchaînements. |
| `web/` | Express : en-tête Host contrôlé, CSRF, CSP, échappement automatique (`html.js`). |
| `cli/`, `launcher/` | Démarrage, serveur web, recherche planifiée, mise à jour. |

## Couche « décision » (v2)

```
applications + job_offers ─► priority.js (priorité déterministe, canal, effort, prochaine action)
                          ─► dashboard.js (≤ 5 recommandations + actions en attente)  ─► web/ (tableau de bord)
                          ─► brief.js (raisons, atouts sourcés, attentes recruteur, message)  ─► fiche d'offre
profile/evidence.js (preuves par élément, portfolio, contrôle de cohérence)  ─► brief, entretien, doctor
applications.js : révisions (application_revisions) + instantanés validé/envoyé (application_snapshots)
                          ─► documents/pack.js (Application Pack)
analytics.js (stats depuis la base) · insights.js (refus, opportunités) · interview.js (plan + entraînement)
```
Principe : **l'IA est au-dessus d'un système déterministe**. La priorité, le niveau de lettre, le brief, les statistiques, l'extraction des refus et le squelette d'entretien n'en dépendent pas ; l'IA reformule ou suggère, et ses sorties repassent par `matching/guard.js`.

## Pondération du score (calculée en code, jamais déléguée au modèle)

```
score = 0.25·métier + 0.25·compétences + 0.15·expérience + 0.15·localisation
      + 0.10·contrat + 0.05·séniorité + 0.05·autres
```
* Localisation (table de communes et distances), contrat et séniorité : **toujours déterministes**.
* Métier, compétences, expérience, autres : IA si disponible (sous-scores 0-100), sinon heuristiques.
* Plafonds : métier < 30 → 45 ; expérience très supérieure / hors zone → 55 ; stage / alternance → 20.
* Appel IA uniquement si métier ≥ 30 et score préliminaire ≥ 40.

## Dédoublonnage

Ordre de contrôle à l'insertion : (1) URL normalisée, (2) `(source, identifiant d'offre)`, (3) empreinte
`entreprise|titre|lieu` normalisée (même annonce republiée ou présente sur plusieurs sources), (4) hash du contenu.
Les annonceurs anonymes ne sont pas fusionnés sur la seule base du titre. Index UNIQUE en base pour (source, id),
URL et empreinte.

## Cycle de vie (`applications.status`)

`DISCOVERED` → `REVIEW` (score ≥ `SCORE_REVIEW`) → `READY` (CV + lettre prêts) → `APPROVED` (validée par vous)
→ `APPLIED` → `REJECTED | INTERVIEW | OFFER | CLOSED`. Toute modification d'une candidature approuvée retire l'approbation.
Un envoi simulé (transport fichier) ne change jamais le statut.

## Tests

`npm test` : runner natif `node:test`, aucun accès réseau, données fictives (aucune donnée personnelle dans le dépôt).
Un test par phase (`test/phase1-…` à `phase8-…`) ; les phases ont été validées dans l'ordre avant de passer à la suivante.

## Démarrage

* `src/launcher/uninstall.js` (commande) : retire la recherche quotidienne, met les données de côté et supprime le dossier.
* `src/launcher/shortcut.js` : raccourci de terminal (`capposte`), créé au démarrage et retiré par la désinstallation.
* `Cap Poste.command` / `.bat` / `.sh` (double-clic) → `src/launcher/start.js` : prépare `.env` et `data/`, installe les composants, relie un téléchargement ZIP au dépôt, ouvre l'application (ou la page déjà ouverte) et propose de réinstaller si elle ne démarre pas.
* `src/cli/web.js` : serveur du tableau de bord. `src/cli/search.js` : la recherche seule, lancée par la tâche planifiée du système.
* `src/launcher/update.js` (et `web-update.js`, `update-cli.js`) : mise à jour et réinstallation depuis la page Mise à jour.
