# Guide complet

Le détail de chaque fonction. Pour installer et démarrer : [README](../README.md). Pour l'interface au quotidien : [COMMENT-CA-MARCHE.md](COMMENT-CA-MARCHE.md). Tout se règle depuis le tableau de bord, dans le navigateur.

## 6. Intelligence artificielle : Claude, ChatGPT, Gemini, Mistral, Ollama…

Tout est sur la page **Intelligence artificielle** (Réglages).

Chaque fournisseur se connecte **comme il le permet réellement** : par le **programme officiel** avec votre abonnement (navigateur), par une **clé d'API en option** (facturée à l'usage par le fournisseur, jamais incluse dans un abonnement grand public), ou en **local**. Un abonnement ChatGPT ou Claude **n'ouvre pas** l'accès à l'API, et les flux de connexion non officiels (réutilisation des jetons d'un autre programme, comme le projet [openai-oauth](https://github.com/EvanZhouDev/openai-oauth)) ne sont **pas** utilisés. Les programmes d'abonnement refusent toujours une connexion par clé d'API (leurs variables de clés sont retirées de leur environnement) :

| Moteur | Connexion | Installation |
|---|---|---|
| **Claude Code** | abonnement Claude, bouton « Se connecter (navigateur) » | bouton « Installer » |
| **ChatGPT (Codex CLI)** | compte ChatGPT (Free, Go, Plus, Pro), bouton « Se connecter (navigateur) » | bouton « Installer » |
| **Gemini CLI** | compte Google (« Login with Google », quota gratuit), bouton « Se connecter (navigateur) » | bouton « Installer » |
| **Ollama** | aucune (modèle local, rien ne quitte l'ordinateur) | <https://ollama.com/download> |

Pour **Ollama**, installez l'application depuis son site, ouvrez-la et téléchargez-y un modèle (par exemple `qwen2.5:7b`).

### Fournisseurs à clé d'API (option) : Mistral, Grok, DeepSeek, Kimi, Perplexity, OpenAI, Claude, Gemini, autres

La page **Intelligence artificielle** a une fiche par fournisseur avec **Connecter / Configurer**, l'état (prêt, clé refusée, crédit épuisé…), le modèle utilisé, **Tester**, **Lister les modèles**, **Moteur par défaut**, **Se déconnecter** et **Supprimer la clé**.

| Fournisseur | Abonnement (navigateur) | Clé d'API (option) |
|---|---|---|
| OpenAI / ChatGPT | Codex CLI, compte ChatGPT | API OpenAI |
| Claude | Claude Code, abonnement Claude | API Anthropic |
| Gemini | Gemini CLI, « Login with Google » | API Google AI Studio |
| Mistral, Grok (xAI), DeepSeek, Kimi (Moonshot), Perplexity | aucun | clé d'API |
| Ollama | — | adresse du serveur local + modèle, sans clé |
| Autre fournisseur | — | n'importe quel service compatible OpenAI (OpenRouter, Groq, LM Studio…) : adresse + clé facultative |

Les clés sont **chiffrées** dans `data/ai-vault.json` (hors Git, droits 0600, même mécanisme que les comptes e-mail), **jamais** dans `.env`, jamais affichées ni envoyées à une IA ni journalisées. Un moteur à clé d'API est **désactivé tant que vous ne l'avez pas activé** (avec confirmation : vos CV, offres et messages partent chez ce fournisseur), n'est utilisé qu'en dernier recours dans l'ordre automatique, et reste plafonné (`AI_MAX_CALLS_API`, `AI_DAILY_API`). Aucune connexion par navigateur n'existe pour ces API. Sur la même page : mode, moteur par tâche, moteur par défaut, modèle.

### Activer un moteur

Un moteur doit être **activé** et **connecté** pour servir. Claude Code et ChatGPT (Codex) sont activés par défaut ; **Gemini et Ollama sont à activer par vous**, car vos CV et offres partent chez Google si vous activez Gemini. Tout est sur la page **Intelligence artificielle** (Réglages) : activation, installation, connexion, test, mode et moteur par tâche.

### Quel moteur pour quelle tâche ?

Le mode **Automatique** (recommandé) choisit un moteur *disponible* pour chaque tâche, avec secours automatique sur le suivant :

| Tâche | Qui répond |
|---|---|
| Recherche et tri (métiers, lieu, contrat, ancienneté, doublons) | **local, sans IA** (toujours) |
| Avis sur une offre (seulement si vous le demandez) | Gemini → Codex → Claude → Ollama |
| Réponses des recruteurs | Gemini → Codex → Claude → Ollama |
| Lettres de motivation | Claude (Sonnet) → ChatGPT → Gemini → Ollama ; alternance Claude/ChatGPT au choix |
| Entretiens | Claude → ChatGPT → Gemini → Ollama |
| Lecture des CV | Claude (seul à lire les PDF) → les autres sur le texte |

Dans **Intelligence artificielle → Moteur par tâche**, chaque type de tâche peut être confié à un moteur précis (avec ou sans secours), à « Sans IA », et chaque moteur peut être exclu. Le mode peut aussi être figé sur un seul moteur, ou sur « Claude + ChatGPT couplés ».

### Consommation maîtrisée

La page « Intelligence artificielle » se règle de haut en bas : **1. Vos IA**, **2. Économie ou qualité**, **3. Quelle IA fait quoi**, **4. Ma consommation**.

- **niveaux** (avec Claude) : Faible = Haiku partout, Équilibré = Sonnet pour les lettres, Extra = Opus (la lecture des CV garde le modèle habituel en Faible) ;
- **Préserver mes limites** : un maximum d'appels par jour et par IA ; atteint, l'IA suivante prend le relais ;
- une même demande n'appelle **jamais deux fois** un moteur : **cache** des réponses (30 jours, dossier `data/ai-cache`, hors Git, vidable depuis le menu) et regroupement des demandes identiques ; les lettres, elles, se régénèrent toujours à la demande ;
- seules les offres qui correspondent à vos métiers et sont les mieux classées par les règles sont analysées, par lots ;
- **plafonds par moteur** (par exécution et par jour, réglables) : Claude 40 appels, ChatGPT 60, Gemini 60 par exécution et **900 par jour** (quota gratuit Google : 1 000 par jour et 60 par minute) ; un plafond atteint passe la main au moteur suivant ;
- un moteur déconnecté ou arrivé à sa limite d'abonnement est désactivé pour la suite de l'exécution ; un moteur qui renvoie une réponse invalide n'est relancé qu'**une** fois, puis remplacé.

Vitesse et détails : [docs/COMMENT-CA-MARCHE.md](COMMENT-CA-MARCHE.md).

## 7. Sites d'emploi

Une seule page, **Sites d'emploi** (Réglages) : activation, clés, test de chaque source, flux RSS ou Atom, pages carrière d'entreprises. Les clés restent sur votre ordinateur, masquées, jamais envoyées à une IA. Aucune source ne permet de postuler à votre place : l'application récupère l'offre et son lien.

- **France Travail** : rien à configurer, les offres sont lues sur le site public. L'API officielle est désormais réservée aux organismes (demande examinée) : si vous avez déjà des identifiants, saisissez-les sur la page ; si l'API échoue, la recherche repasse par le site public.
- **Indeed, LinkedIn, Glassdoor** par JobSpy : installez Python 3.10 ou plus (<https://www.python.org/downloads/>), puis cliquez sur **Installer JobSpy**. ⚠️ Ces sites interdisent en général la collecte automatisée : c'est un choix personnel et votre responsabilité.
- **Une offre vue ailleurs** : **Ajouter une offre**, avec son adresse ou son texte.

Ce qui est lu automatiquement, et pourquoi : [SOURCES.md](SOURCES.md).

## 8. Messagerie

**Réglages, Comptes e-mail** : Gmail, Yahoo, Orange, Free, Proton, Outlook… Les comptes servent à **suivre les réponses des recruteurs** (lecture seule : rien n'est supprimé, déplacé ni marqué « lu »), à **déposer un brouillon** dans votre boîte et, si vous l'activez, à **envoyer** une candidature après relecture et confirmation. La lecture ne démarre qu'après votre première candidature envoyée. Mots de passe d'application dans un **coffre chiffré** (`data/`).

Chaque réponse reconnue est rattachée à une candidature, classée (refus, entretien, demande d'informations, accusé de réception…) et accompagnée d'une **prochaine action proposée**. Rien n'est répondu à votre place.

## 9. Recherche et ciblage

- **Réglages, Métiers et zone** : métiers recherchés (l'IA peut en proposer d'après vos CV), ville, distance, télétravail, contrats.
- **Accueil** : « Chercher maintenant », avec le suivi des sources en direct.
- **Réglages, Recherche quotidienne** : une heure chaque jour, avec en option une tâche du système qui lance la recherche même application fermée.

Les offres sont dédoublonnées (adresse, identifiant, empreinte entreprise + titre + lieu, contenu), puis notées sur 100 : métier 25 %, compétences 25 %, expérience 15 %, localisation 15 %, contrat 10 %, séniorité 5 %, autres 5 %. La formule est appliquée par le programme, jamais déléguée à une IA, et chaque explication passe le garde-fou anti-invention.

## 10. Candidatures et lettres

La page d'une offre propose la prochaine étape : préparer, relire et valider, postuler, noter une réponse, préparer l'entretien. Toute modification **retire l'approbation** : ce qui part est ce que vous avez validé, depuis l'écran **À valider**, candidature par candidature. Sur un site d'offres ou d'entreprise, vous déposez vous-même le dossier préparé.

AUTO_APPLY n'envoie plus rien : activé, il se contente de signaler dans le journal les candidatures qui remplissent toutes les conditions.

**CV et lettres** (Réglages) : ajout de vos CV en PDF, CV et lettre par métier, modèles, ton, informations à réutiliser. Un CV « adapté » contient exactement les mêmes informations, réordonnées. Une lettre ne peut contenir que des faits de vos CV, de l'annonce ou de ce que vous avez écrit.

## Décider, préparer, apprendre (v2)

Le projet n'a pas vocation à produire un maximum de candidatures, mais à vous aider à **choisir** les bonnes, à les **préparer** au mieux et à **apprendre** de vos résultats. Tout ce qui suit est **déterministe** (règles lisibles, recalculables) ; l'IA, si elle est configurée, ne fait qu'expliquer ou reformuler, avec les mêmes garde-fous anti-invention.

### Priorités du jour

Au plus **5 recommandations**, chacune avec : *MATCH*, *Priorité*, bande de correspondance (excellente / très bonne / bonne / moyenne), lieu et contrat, **CV recommandé**, **niveau de lettre** (aucune / courte / complète), **canal** (e-mail / portail / autre), **temps estimé restant**, et un bouton de **prochaine action** adapté au statut (préparer → relire et approuver → envoyer / postuler → relancer → préparer l'entretien). Viennent ensuite les *actions en attente* (entretiens à préparer, candidatures approuvées à envoyer, candidatures sans réponse depuis 7 jours), puis « Ensuite » (replié). Les 6 compteurs habituels restent en haut.

### Match ≠ Priorité

| | Question | Calcul |
|---|---|---|
| **Match** (0-100) | À quel point mon profil correspond-il ? | score pondéré existant (métier 25, compétences 25, expérience 15, lieu 15, contrat 10, séniorité 5, autres 5) — **inchangé** |
| **Priorité** (0-100) | Cette candidature mérite-t-elle mon temps *maintenant* ? | match 35 % · objectifs de recherche 15 % · fraîcheur 15 % · clarté du canal 10 % · effort restant 10 % · qualité de l'annonce 10 % · concurrence 5 % |

La concurrence n'entre dans le calcul **que si la source fournit une information** (ex. « offre en manque de candidats ») ; sinon le facteur est ignoré et les autres poids sont renormalisés. Une offre écartée a une priorité quasi nulle. Chaque facteur est détaillé sur la fiche de l'offre (« Détail de la priorité »).

**Niveau de lettre** (recommandation déterministe, modifiable en un clic) : *aucune* si l'annonce dit de ne pas en joindre ; *complète* si elle l'exige **et** que le match ≥ 80 ; sinon *courte*. L'agent ne rédige jamais de longue lettre « par défaut ». Avec « aucune lettre », seul l'e-mail est préparé et seul le CV est joint.

### Brief de candidature

Sur chaque fiche : **3 raisons maximum** (faits mesurables) · **3 atouts maximum à mettre en avant**, repris *mot pour mot* de votre profil avec leur **source** (CV d'où ils viennent) · **3 à 5 attentes du recruteur**, comparées à votre profil (✓ dans vos CV, ≈ partiel / non confirmé, ✗ absent) · points de vigilance · CV recommandé **et pourquoi** · niveau de lettre · **message recruteur** court (e-mail ou LinkedIn ≤ 300 caractères, un seul fait vérifié, contrôlé par le garde-fou).

### Analyse

Page **Analyse**, calculée **uniquement depuis la base** : candidatures, entretiens, refus, en attente, taux de réponse et d'entretien, délai moyen de réponse, évolution sur 12 semaines, et performances par **CV**, **métier**, **lieu** et **secteur** (champ de la source, sinon règles de mots-clés lisibles). Définitions : *candidature* = envoyée ; *réponse* = réponse humaine (les accusés de réception automatiques ne comptent pas) ; *entretien* = statut Entretien/Offre ou réponse « invitation ». Les groupes de moins de 5 candidatures sont marqués **« échantillon faible »**, et « ce qui fonctionne le mieux » ne compare que des groupes d'au moins 3 candidatures.

Une réponse reçue hors Outlook (téléphone, LinkedIn…) s'enregistre depuis la page de l'offre (« Noter une réponse ») avec les mêmes effets qu'une réponse détectée.

### Apprendre des refus

Pour un refus (détecté par e-mail ou saisi), l'agent conserve **uniquement ce qui est écrit** : raison explicite, compétences citées, niveau d'expérience évoqué, type de profil retenu — sinon rien (jamais de raison déduite). La page **Améliorations** croise ces refus avec les compétences récurrentes de vos offres ciblées : *absent du profil*, *non confirmé*, *peu représenté*. Ce sont des **constats**, jamais des acquis : une compétence n'entre dans votre profil que par une preuve dans vos CV. Avec l'IA, des *pistes* (suggestions) peuvent s'ajouter ; toute piste présentant la compétence comme déjà acquise est écartée.

### Préparer un entretien

Depuis une candidature au statut **Entretien** (onglet *Entretien*) : pitch de 30 secondes, présentation du parcours, pourquoi ce poste / cette entreprise, **3 expériences à mettre en avant**, **10 questions probables avec réponses suggérées composées uniquement de vos réalisations réelles** (avec leur source), points faibles potentiels, questions à poser, mots-clés de l'offre. Quand le profil ne contient pas de matière, la réponse affiche **« À PRÉPARER »** au lieu d'inventer. Le **mode entraînement** analyse une réponse que vous tapez : longueur, structure (contexte / mission / action / résultat), preuves concrètes, mots-clés, tics de langage et — surtout — **affirmations non vérifiables** au regard de vos CV (« ⚠ À vérifier »).

### Profil evidence-based

Chaque expérience, réalisation, diplôme et compétence est relié à ses **CV sources** (et, pour les compétences, à un extrait lisible). La page **Diagnostic** vérifie la cohérence (« aucun élément sans source »). Vous pouvez déclarer des projets dans `data/portfolio.json` (hors Git) — liés aux compétences correspondantes, statut « déclaré par le candidat » :

```json
[{ "title": "Magazine interne 2024", "url": "https://…", "description": "…", "skills": ["Rédaction éditoriale", "canva"], "employer": "Mairie de Testville", "year": 2024 }]
```
Page **Mes CV**, « Reconstruire mon profil », pour les intégrer. Les compétences inconnues et les URL non http(s) sont refusées avec avertissement.

## Base de données, statuts, journaux

SQLite : `data/app.db`. Tables : `candidate_profile`, `resumes`, `job_offers`, `applications`, `contacts`, `email_events` (+ `action_log`, `notifications`, `search_runs`, `state`).

`applications` : `id, job_id, company, job_title, url, status, match_score, cv_used, cover_letter, applied_at, response_at, notes` (+ `cv_resume_id`, `cv_variant`, `email_subject`, `email_body`, dates de création / mise à jour).

Cycle de vie : `DISCOVERED` → `REVIEW` (score ≥ 60) → `READY` (CV + lettre prêts) → `APPROVED` (vous avez validé) → `APPLIED` → `REJECTED` / `INTERVIEW` / `OFFER` / `CLOSED`. Une offre écartée passe en `CLOSED` (réouvrable). Les transitions interdites sont refusées.

## Configuration (`.env`)

Vous n'avez jamais à ouvrir ce fichier : **Réglages, Configuration avancée** permet de modifier ses valeurs, secrets masqués. Il est créé au premier lancement, reste sur votre ordinateur et n'est jamais publié.

## Limites connues

- Les intégrations réelles (France Travail, IA, messageries) sont testées avec des réponses simulées : le premier vrai appel peut révéler un écart. La page **Diagnostic** teste chaque intégration et dit quoi corriger.
- Le parseur sans IA lit mal les CV à deux colonnes : préférez un CV « linéaire ».
- La plupart des offres n'ont pas d'adresse e-mail de candidature : vous postulez sur le site de l'annonce, avec CV et lettre prêts.
- Le contrôle anti-invention est prudent : il peut signaler à tort un nom propre légitime.
- Le moteur Antigravity, expérimental et éteint par défaut, est le seul à demander une connexion hors de l'application (c'est son propre programme qui l'impose).

## Dépannage

| Symptôme | Piste |
|---|---|
| « Aucun CV exploitable sans IA » | ajoutez un CV PDF linéaire, ou connectez Claude Code (page Intelligence artificielle) |
| France Travail refuse la connexion | identifiants incorrects, ou API « Offres d'emploi » non souscrite |
| Aucune offre | vérifiez vos métiers (Métiers et zone) et les sources actives (Sites d'emploi), puis relancez la recherche |
| Quelque chose ne marche plus | Réglages, Diagnostic ; puis Mise à jour, « Réinstaller proprement » |
| L'application ne s'ouvre plus | double-cliquez à nouveau sur le fichier Cap Poste |

## Pour les développeurs

Les tests (`npm test`, sans réseau, données fictives) et les règles de contribution sont décrits dans [CONTRIBUTING.md](../CONTRIBUTING.md) ; l'organisation du code dans [ARCHITECTURE.md](ARCHITECTURE.md).
