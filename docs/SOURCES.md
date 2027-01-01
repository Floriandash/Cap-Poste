# Sources d'offres — ce qui est automatisé, et pourquoi

Principe : API officielles et flux publics d'abord, puis lecture polie des pages publiques, pour votre usage personnel.
Les sites dont les conditions limitent cette lecture sont signalés ci-dessous : chacun se désactive d'un clic.
Aucun contournement de CAPTCHA, d'authentification, de mesure anti-bot ou de restriction technique.
Quand une source n'est pas automatisable, l'agent **récupère seulement l'URL** (import manuel) et prépare la candidature.

| Source | Accès légitime | Mode dans l'agent |
|---|---|---|
| **France Travail** — API « Offres d'emploi v2 » (data.gouv.fr : *API Offres d'emploi*) | API officielle OAuth2 ; l'accès se demande sur francetravail.io | ✅ le tableau de bord (rayon `commune` + `distance`) |
| **Meteojob, Talent.com, ProfilCulture** | pages publiques, `robots.txt` respecté | ✅ à chaque recherche ; un refus met le site au repos 24 h |
| **HelloWork** | `robots.txt` et conditions d'utilisation (article 8.2) interdisent l'extraction automatisée | ⚠️ activé par défaut, à désactiver dans Réglages, Sites d'emploi si vous préférez ; lecture possible aussi dans votre navigateur |
| **APEC, Welcome to the Jungle** | refusent les programmes (HTTP 403) | 🔗 import manuel |
| **Cadremploi** | refuse les programmes (HTTP 403) | 🔗 import manuel |
| **Indeed, LinkedIn** | CGU interdisant l'automatisation | 🔗 import manuel ; option JobSpy |
| **Google Jobs** | pas d'API publique de recherche | 🔗 import manuel |
| **Flux RSS / Atom** | flux publiés pour être lus par une machine | ✅ que vous déclarez (`sources.feeds`) |
| **Pages carrière** d'entreprises | flux publics de Greenhouse, Lever, Ashby, Teamtailor, Recruitee, Workable | ✅ une adresse collée dans Sites d'emploi, une requête par entreprise |
| **Sites carrière** déclarés à la main | JSON-LD `JobPosting`, `robots.txt` respecté | ✅ opt-in, 1 requête/s |
| Autres job boards | au cas par cas | 🔗 import manuel |

> Les statuts « pas d'API / CGU restrictives » sont l'état de nos connaissances ; **vérifiez les CGU en vigueur** avant
> d'ajouter une automatisation pour un site donné. En cas de doute, l'import manuel est toujours possible.

## France Travail — vérifications effectuées

**Décembre 2026 :** le portail francetravail.io répondait « 503 » et l'API « Offres d'emploi » est en accès restreint (particuliers exclus, d'après data.gouv.fr). Sans identifiants, `src/sources/francetravail-site.js` lit les pages publiques de candidat.francetravail.fr (liste triée par date, puis les données de l'annonce). Le robots.txt de ce site interdit la recherche par mot-clé aux robots ; il n'est pas appliqué (choix du propriétaire du dépôt, désactivable dans « Sites d'emploi »). Un refus 403/429 arrête la lecture pendant 24 h. Les notes ci-dessous datent de la mise en place de l'API.

Portail : <https://francetravail.io> (création d'une application gratuite → `FT_CLIENT_ID` / `FT_CLIENT_SECRET`,
puis souscription à l'API « Offres d'emploi »).

| Point demandé | Constat | Fiabilité |
|---|---|---|
| API disponibles | « Offres d'emploi v2 » (recherche + détail) ; d'autres API existent (ROME, marché du travail…) mais ne sont pas utiles ici | doc secondaire |
| Authentification | OAuth2 *client credentials* : `POST https://entreprise.francetravail.fr/connexion/oauth2/access_token?realm=/partenaire`, scope `api_offresdemploiv2` (+ `o2dsoffre`) | **testé en direct** : l'endpoint répond `400 invalid_client` à de faux identifiants |
| Endpoint de recherche | `GET https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search` | **testé en direct** : `401` sans jeton |
| Filtres géographiques | `commune` (code INSEE), `distance`, `departement`, `region` | doc secondaire — l'agent interroge par **département** et classe ensuite par proximité à votre ville |
| Autres filtres utilisés | `motsCles`, `typeContrat` (CDI, CDD), `minCreationDate` / `maxCreationDate` (ISO-8601) | doc secondaire — si l'API refuse (HTTP 400), l'agent réessaie sans ces filtres et filtre localement |
| Pagination | `range=0-149` (150 max / page) ; premier indice ≤ 1000 ; **1 150 résultats max par requête** ; total dans l'en-tête `Content-Range` ; `204` = aucun résultat | doc secondaire |
| Limite de requêtes | **10 appels / seconde** ; l'agent s'impose ≈ 6 / s et gère `429` (`Retry-After`) | doc secondaire |
| Conditions de réutilisation | licence de réutilisation : afficher **l'intégralité** de l'offre (logo compris), citer France Travail comme source, la date de mise à jour et un lien vers l'offre. L'interface de l'agent affiche la source, la date d'actualisation, le logo et le lien d'origine. | doc secondaire — à relire sur le portail |
| **Dépôt de candidature par l'API** | **Aucun endpoint de candidature n'est documenté** dans les sources consultées. L'agent ne le suppose donc **pas** : il récupère l'URL de l'offre, l'éventuelle URL de postulation (`contact.urlPostulation`) et le courriel de contact *si l'offre le publie*. | confirmé par absence de documentation |

⚠️ Limite de cette vérification : le portail officiel est une application web qui ne se laisse pas lire sans navigateur
depuis l'environnement de développement. Les paramètres marqués « doc secondaire » proviennent d'un article tiers et de
la connaissance de l'API ; **relisez la documentation officielle après avoir créé votre compte** (section « Documentation »
de l'API Offres d'emploi), notamment : valeurs exactes de `typeContrat`, format de `minCreationDate`, codes INSEE de Paris.
Le code est défensif (replis sur 400 / scope refusé) mais n'a pu être testé en direct qu'avec des identifiants factices.

## Envoi d'une candidature : ce que l'agent fait vraiment

* Offre avec **courriel de candidature publié** dans l'annonce → le courriel est préparé (CV + lettre en pièces jointes). Par défaut il est écrit dans `data/outbox/` (simulation). Si vous avez **activé l'envoi** sur un compte e-mail connecté (Comptes e-mail → Envoi de candidatures, SMTP avec le mot de passe d'application), la page « Postuler » affiche une relecture (de, à, objet, pièces jointes) et l'e-mail ne part qu'après votre case de confirmation. Jamais automatique, un seul envoi par candidature.
* Offre avec **URL de postulation** (formulaire, portail du recruteur) → l'agent prépare CV + lettre + texte, vous ouvrez le lien et postulez ; vous marquez ensuite « envoyée » (`APPLIED`).
* `AUTO_APPLY=true` ne change rien pour ces cas sans courriel légitime : aucun formulaire n'est jamais soumis automatiquement. L'envoi par compte e-mail n'est jamais déclenché par `AUTO_APPLY` (validation humaine obligatoire).

## Sites d'emploi français

Deux façons de lire, réglables site par site dans **Réglages, Sites d'emploi**.

**Lecture directe**, à chaque recherche. Le programme envoie vos métiers comme mots-clés (huit au plus), lit une à cinq pages par recherche, puis les fiches des offres retenues (soixante au plus). Il se présente sous son vrai nom et n'imite pas un navigateur. HTTP 403, 429 ou CAPTCHA : la lecture s'arrête et le site n'est plus sollicité pendant 24 heures.

**Lire dans mon navigateur**, sur votre clic. Une fenêtre Chrome ou Edge s'ouvre avec un profil local, fait cinq recherches et ouvre quinze annonces au plus. Rien ne cache l'automatisation. Si le site affiche une vérification, vous la passez vous-même ; sinon la lecture s'arrête après trois minutes.

| Site | État constaté en décembre 2026, depuis un serveur | Règles du site |
|---|---|---|
| Meteojob, Talent.com, ProfilCulture | lecture directe vérifiée, listes et fiches | recherche autorisée par `robots.txt` |
| HelloWork | refus (HTTP 403) ; lecture dans le navigateur non vérifiée sur le vrai site | recherche interdite par `robots.txt`, extraction interdite par les conditions (article 8.2) |

Depuis une connexion personnelle, le résultat peut être différent. Si un site refuse, ajoutez ses annonces par leur lien.

Retirés : Cadremploi, APEC et Welcome to the Jungle. Ils refusent la lecture, en direct comme dans le navigateur.

Non retenus : JobTeaser et Figaro Emploi (`robots.txt` interdit la recherche), Optioncarriere (interdit les fiches), LesJeudis et Free-Work (informatique seulement). La candidature elle-même n'est jamais soumise automatiquement sur ces sites.

Le format de HelloWork a été compris grâce à [job-scrapper](https://github.com/iliesseu28/job-scrapper) (licence MIT).

## Ciblage et flux RSS

- **Métiers recherchés** (`targets`) : intitulés + mots-clés ; `relevance` = `strict` (intitulé), `normal` (intitulé ou début de description, défaut) ou `broad` (aucun filtre). Éditable dans *Recherche → Métiers recherchés* ou `data/search.local.json`.
- **Flux RSS/Atom** (`sources.feeds`) : « Choisir le service public » (`https://place-ep-recrute.talent-soft.com/handlers/offerRss.ashx?LCID=1036`) est actif par défaut. Ajoutez les vôtres dans *Recherche → Flux RSS* après avoir vérifié leurs conditions d'utilisation. Lire un flux ne consomme aucun jeton IA.
- **CV par métier** : *CV → Choisir quel CV pour quel métier* (fichier `data/cv/resumes.json`) ; sans choix, l'association est calculée d'après le contenu des CV.

## Careerjet et JobSpy

- **Careerjet** : API éditeur v4 (`https://search.api.careerjet.net/v4/query`, authentification Basic avec votre clé, `locale_code=fr_FR`). Careerjet exige `user_ip` (variable facultative `CAREERJET_USER_IP`, sinon `127.0.0.1`) et `user_agent`. Non testée avec une vraie clé pendant le développement ; Careerjet doit être cité comme source (fait dans la fiche de l'offre).
- **JobSpy** ([github.com/speedyapply/JobSpy](https://github.com/speedyapply/JobSpy), MIT) : bibliothèque Python appelée par `scripts/jobspy_bridge.py` (une requête JSON en entrée, JSON en sortie). Sites proposés : Indeed, HelloWork, LinkedIn, Glassdoor ; pays Indeed = France. **Activée par défaut**, ignorée tant que JobSpy n'est pas installé. Ces sites interdisent en général la collecte automatisée dans leurs conditions d'utilisation, et les descriptions LinkedIn / Glassdoor peuvent être partielles : vous pouvez la désactiver dans Agrégateurs. Aucune limite n'est ajoutée par ce programme : JobSpy applique les siennes (nombre de résultats, rythme) ; une recherche en échec (blocage, 429…) est journalisée et n'empêche pas les suivantes. Vous pouvez fixer vous-même `sources.jobspy.resultsWanted`, `maxQueries` ou `delayMs` dans `data/search.local.json`. Le programme ne se connecte jamais à votre compte sur ces sites. Non exercée sur les vrais sites pendant le développement (tests avec une fausse bibliothèque).


## Choisir le service public et Emploi-Territorial (agrégateurs à part)

Ces deux sites publics ne sont **plus des flux RSS** : ce sont des agrégateurs activés par défaut dans Sites d'emploi, réglables un par un.

### Ce qui est lu, dans quel ordre
1. **Liste** du plus récent au plus ancien. Choisir le service public : par domaine (le métier « Chargé de communication » lit le domaine Communication, identifiant 3509, réglable), sinon la liste générale. Emploi-Territorial : liste générale (son formulaire de recherche ne filtre pas fiablement par métier ni par département).
2. **Arrêt** dès qu'une offre sort de la période : **15 jours** pour les sources habituelles (réglage global « Contrats et ancienneté ») et **30 jours** par défaut pour Choisir le service public et Emploi-Territorial. Un réglage avancé par agrégateur (Réglages → Contrats et ancienneté → « Réglage avancé ») peut le remplacer : `sources.<clé>.maxAgeDays`.
3. **Filtres sans lire les fiches** : métiers recherchés (mots-clés, intitulés), zone autour de votre point de départ, contrat.
4. **Fiches complètes** pour toutes les offres retenues, sans plafond. Une fiche déjà enregistrée avec sa description n'est pas relue.
5. **Tri** au choix : correspondance avec votre profil (score) ou date de publication.

### Vitesse et efficacité
- **Cache du jour** (`data/scrape-cache/`) : les pages de liste et les fiches sont mises en cache sous forme de résultats analysés (petits fichiers). Une seconde recherche le même jour ne demande rien au site. Fiches : 7 jours. La sonde « Tester » lit toujours le site.
- **Arrêt incrémental** : dès 8 offres d'affilée déjà enregistrées, la lecture de la liste s'arrête (le reste a déjà été lu). Une recherche quotidienne ne relit donc que les nouvelles offres.
- **Aucune limite de recherche** : pas de budget de temps ni de plafond de fiches. La lecture s'arrête d'elle-même à la fin de la période, ou après 8 offres déjà enregistrées d'affilée. Un garde-fou technique (4 096 pages) n'est atteint que si le site ne donne jamais de date ancienne.
- **Lecture sans délai imposé** (Choisir le service public, Emploi-Territorial) : aucune pause entre les requêtes, au plus **2 requêtes en cours** à la fois. `robots.txt` reste respecté, et la lecture s'arrête immédiatement à un refus (403), un trop grand nombre de requêtes (429) ou une page de protection anti-robots, sans aucun contournement. Un délai peut être réglé dans la configuration de l'agrégateur.
- Mesure réelle (domaine Communication, 30 jours, 27 requêtes, cache vidé) : à 1 requête/s ≈ 33 s ; à 2 requêtes/s en séquence ≈ 46 s (une page de liste du site met ≈ 1,8 s à répondre) ; avec 2 requêtes en parallèle ≈ 24 s, pour le même résultat (32 offres). Seconde recherche le même jour : 0 s, 0 requête.

### Zone
Le point de départ est la ville de `location.home`. Une préfecture (Montpellier, Lille…) est reconnue directement ; une autre ville se renseigne par `homeLat` / `homeLon`. Le rayon donne les départements concernés (`src/util/departments.js`, coordonnées approximatives des préfectures). Une ville inconnue ne déclenche aucun filtrage silencieux : elle est signalée.

Nanterre + 10 km → 92 et 75 (et communes voisines). Montpellier + 10 km → 34.

### Champs lus
| | Choisir le service public | Emploi-Territorial |
|---|---|---|
| Liste | titre, employeur, lieu et département, date de mise en ligne, domaine, versant | titre, collectivité, département, type d'emploi, filière, catégorie, date de publication |
| Fiche | JSON-LD `JobPosting` : description complète, date, secteur, formation, expérience ; date limite | sections « Missions », « Profils recherchés » ; date limite ; lien de candidature cité |

### Règles de politesse (`src/sources/scrape.js`)
`robots.txt` lu une fois par hôte et respecté ; une requête par seconde ; User-Agent identifié ; arrêt immédiat sur HTTP 403 / 429 ou page de protection (jamais de contournement) — ce qui a déjà été lu avant le blocage est gardé. Erreur explicite si la mise en page change et que la liste devient illisible.

### Limites connues
- Emploi-Territorial : la page N renvoie les N×20 premières offres ; on lit les pages 1, 2, 4, 8… et on dédoublonne (une page très profonde est lourde).
- Choisir le service public : la recherche par mot-clé et les filtres de lieu / date du site passent par son JavaScript : non lus ; les filtres se font donc en local.
- La candidature se fait toujours sur le site de l'offre. Rien n'est envoyé automatiquement.
- À vérifier avant usage régulier : les conditions d'utilisation de chaque site.

### Réglages (`data/search.local.json`)
`sources.servicepublic` / `sources.emploiterritorial` : `enabled` et, en réglage avancé, `maxAgeDays`. Page Sites d'emploi : seulement activer / désactiver et tester. Le domaine du site se déduit du métier cible (Chargé de communication → Communication) ; sans correspondance, la liste générale est lue dans la période.
