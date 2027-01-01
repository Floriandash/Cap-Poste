<p align="center">
  <img src="assets/readme/bandeau.svg" alt="Cap Poste : chercher un emploi, sans rien inventer. Une application gratuite, sur votre ordinateur. Rien ne part sans votre relecture." width="100%">
</p>

<p align="center">
  <a href="https://github.com/Floriandash/cap-poste/actions/workflows/ci.yml"><img src="https://github.com/Floriandash/cap-poste/actions/workflows/ci.yml/badge.svg" alt="Tests" height="20"></a>
  &nbsp;
  <img src="https://img.shields.io/badge/Node.js-22_ou_plus-2545ff?style=flat" alt="Node.js 22 ou plus" height="20">
  &nbsp;
  <img src="https://img.shields.io/badge/donn%C3%A9es-sur_votre_ordinateur-2545ff?style=flat" alt="Données sur votre ordinateur" height="20">&nbsp; <img src="https://img.shields.io/badge/version-1.0-2545ff?style=flat" alt="Version 1.0" height="20">&nbsp; <img src="https://img.shields.io/badge/licence-AGPL--3.0-2545ff?style=flat" alt="Licence AGPL-3.0" height="20">
</p>

<p align="center">
  Cap Poste trouve des offres pour <b>les métiers que vous choisissez</b>, les note,<br>
  prépare CV, lettre et e-mail à partir de votre vrai parcours,<br>
  puis suit les réponses, les relances et les entretiens.
</p>

<p align="center">
  <b>Ouvert à tous : tout le monde peut proposer une amélioration.</b> <a href="#participer">Voici comment</a>.
</p>

<p align="center">
  <a href="#installation"><b>Installation</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#le-parcours--du-lien-à-lenvoi"><b>Le parcours</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#sur-votre-téléphone"><b>Téléphone</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#mise-à-jour"><b>Mise à jour</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#sécurité-et-vie-privée"><b>Vie privée</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#participer"><b>Participer</b></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/accueil-sombre.webp">
    <img src="assets/readme/accueil-clair.webp" alt="L'accueil : les offres à regarder en premier, l'objectif du jour et ce qu'il y a à faire." width="100%">
  </picture>
  <br><i>L'accueil, clair ou foncé selon votre ordinateur. Les noms affichés sont fictifs.</i>
</p>

> [!NOTE]
> **Aucune candidature n'est envoyée sans votre relecture et votre clic**, une par une. Rien n'est inventé : un fait absent de votre profil, de l'annonce ou de vos déclarations est signalé. La page « Expérimental » propose d'autres modes d'envoi ; elle est éteinte tant que vous ne l'activez pas.

## Le parcours : du lien à l'envoi

<p align="center">
  <img src="assets/readme/parcours.svg" alt="Cinq étapes : trouver, trier, écrire, relire, suivre. La relecture est toujours faite par vous." width="100%">
</p>

1. **Trouver.** Collez le lien d'une annonce, ou laissez la recherche quotidienne lire France Travail, les sites de la fonction publique, les sites d'emploi français et les flux que vous déclarez.
2. **Trier.** Chaque offre reçoit une note sur 100, avec ses raisons et ses points de vigilance.
3. **Écrire.** L'application choisit le CV, puis rédige message court, lettre et e-mail. Des contrôles vérifient chaque texte.
4. **Relire.** Tout arrive sur un seul écran, « À valider ». Un e-mail validé part **10 minutes plus tard** et reste annulable jusque-là. Sur un site d'offres ou d'entreprise, vous déposez vous-même le dossier préparé.
5. **Suivre.** Les réponses reçues proposent un changement de statut, que vous acceptez ou non. Relances, tâches et entretiens arrivent dans votre calendrier.

| Garde-fou | Ce qu'il fait |
|---|---|
| **Plafond** | 5 validations par jour au plus, réglable |
| **Mode essai** | les 20 premiers envois sont simulés |
| **Modification** | changer un texte après validation retire l'approbation |
| **Pause** | un bouton arrête tous les envois |

## Installation

Deux commandes suffisent pour installer. Ensuite, tout se passe dans le tableau de bord web.

**1. Installez Node.js** (version 22 ou plus) et **Git** : [nodejs.org](https://nodejs.org/fr/download) et [git-scm.com](https://git-scm.com).

**2. Ouvrez un terminal** (Mac et Linux : « Terminal » ; Windows : « PowerShell ») et collez ces deux lignes, l'une après l'autre :

```
git clone https://github.com/Floriandash/cap-poste "$HOME/Cap-Poste"
node "$HOME/Cap-Poste/src/launcher/start.js"
```

La préparation prend une à deux minutes la première fois, puis le tableau de bord s'ouvre dans votre navigateur. La fenêtre du terminal reste ouverte : c'est l'application qui tourne, la fermer l'arrête.

**Les fois suivantes**, ouvrez un terminal et tapez simplement :

```
capposte
```

L'application s'ouvre directement. Ce raccourci est créé au premier démarrage (s'il n'est pas reconnu, ouvrez une nouvelle fenêtre de terminal). Sans terminal, vous pouvez aussi double-cliquer sur le fichier **Cap Poste** du dossier `Cap-Poste` (`Cap Poste.command` sur Mac, `Cap Poste.bat` sur Windows, `Cap Poste.sh` sur Linux).

Au premier lancement, un assistant propose d'ajouter votre CV, vos métiers et vos connexions. Chaque étape peut être ignorée ou remise à plus tard. **Fortement recommandé : connectez une IA** dès le début (votre abonnement Claude ou ChatGPT, un modèle local ou une clé) : elle lit votre CV en entier, même avec une mise en page en colonnes. Sans IA l'application fonctionne avec des règles locales, mais la lecture du CV peut être partielle : vérifiez alors « Mon profil ».

## Désinstallation

Fermez d'abord la fenêtre de l'application, puis collez dans un terminal :

```
node "$HOME/Cap-Poste/src/launcher/uninstall.js"
```

Elle demande confirmation, retire la recherche quotidienne et le raccourci `capposte` de l'ordinateur, **copie vos données** (CV, candidatures, réglages) dans votre dossier personnel, puis supprime l'application. Pour tout effacer sans copie, ajoutez `--tout` à la fin : c'est définitif. Si le dossier est ailleurs, adaptez le chemin.

## Sur votre téléphone

<p align="center">
  <img src="assets/readme/telephone.webp" alt="L'accueil sur iPhone en clair, la liste des offres sur Android en foncé." width="62%">
</p>

iPhone ou Android, sans magasin d'applications. Installez [Tailscale](https://tailscale.com) sur l'ordinateur et sur le téléphone, avec le même compte, puis dans **Réglages, Téléphone**, activez l'accès, scannez le carré et ajoutez l'icône à l'écran d'accueil.

- La liaison est chiffrée, chez vous comme ailleurs. L'application n'accepte pas de connexion directe par le Wi-Fi.
- L'ordinateur doit rester allumé avec l'application ouverte : vos données y restent.

## Mise à jour

Une fenêtre propose la nouvelle version : un clic installe, vérifie et redémarre. Vos CV, votre base, vos réglages et vos connexions ne sont pas touchés.

- **Sécurité** : si votre version n'est plus sûre, elle est mise à jour au lancement, sans rien demander. Vos données sont copiées avant, et l'ancienne version revient si la nouvelle ne démarre pas. Sans connexion, ou si vous avez modifié le programme, rien n'est forcé.
- **Quelque chose ne marche plus** : Réglages, Mise à jour, « Réinstaller proprement ».
- **L'application ne démarre plus** : double-cliquez à nouveau sur le fichier Cap Poste, il propose de réinstaller.

## Sécurité et vie privée

- **Vos données restent chez vous** : CV, base, clés et journaux vivent dans `data/` et `.env`, exclus de Git.
- **Accès fermé** : l'application n'écoute que cet ordinateur. L'accès téléphone, éteint par défaut, ouvre une entrée séparée, avec un code et des appareils que vous pouvez retirer.
- **E-mails** : lecture seule pour les réponses. Aucun message n'est supprimé, déplacé ni modifié.
- **Aucun contournement** : ni CAPTCHA, ni connexion, ni protection anti-robot. Les sites sont lus à petite vitesse, un refus arrête la lecture. `robots.txt` est respecté, sauf pour HelloWork et JobSpy, que vous pouvez désactiver ([détail par site](docs/SOURCES.md)).
- **Ce que voit l'IA**, si vous en connectez une : le PDF de vos CV à l'import (Claude Code), puis votre profil professionnel sans e-mail ni téléphone, et le texte des offres.
- **Annonces et e-mails** sont lus comme des données, jamais comme des instructions.
- **Une seule adresse officielle** : `github.com/Floriandash/cap-poste`. Une copie trouvée ailleurs peut avoir été modifiée.

## Participer

**Cap Poste est public : n'importe qui peut proposer une modification, sans invitation ni autorisation.** Vous travaillez sur votre propre copie, puis vous proposez votre changement. Une idée, un bogue, un site d'emploi à ajouter : tout est bienvenu.

| Étape | Ce que vous faites |
|---|---|
| **Copier** | le bouton **Fork**, en haut de la page : la copie est à vous |
| **Modifier** | dans votre copie, sur votre ordinateur ou directement sur GitHub (le crayon d'un fichier crée la copie pour vous) |
| **Vérifier** | les tests automatiques restent verts, GitHub les lance tout seul |
| **Proposer** | une **pull request** qui dit ce qui change et pourquoi |

Une proposition rejoint la version officielle quand **les tests passent et qu'elle est approuvée** : le programme se met à jour sur l'ordinateur des utilisateurs, à côté de leurs CV et de leur messagerie. Votre copie, elle, est à vous : utilisez-la sans attendre.

Pas envie de coder ? [Ouvrez une « issue »](https://github.com/Floriandash/cap-poste/issues/new) pour décrire votre idée ou le problème. Les règles sont dans [CONTRIBUTING.md](CONTRIBUTING.md), une faille se signale en privé : [SECURITY.md](SECURITY.md). Logiciel libre sous licence [AGPL-3.0](LICENSE), sans garantie : une version modifiée proposée à d'autres doit publier son code.

## Pour aller plus loin

| Document | Contenu |
|---|---|
| [docs/COMMENT-CA-MARCHE.md](docs/COMMENT-CA-MARCHE.md) | l'interface au quotidien |
| [docs/GUIDE-COMPLET.md](docs/GUIDE-COMPLET.md) | IA, sites d'emploi, messagerie, réglages, dépannage |
| [docs/SOURCES.md](docs/SOURCES.md) | d'où viennent les offres et ce qui est permis |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | organisation du code |
| [CHANGELOG.md](CHANGELOG.md) | historique des versions |

<p align="center"><i>Bonne recherche. Et prenez un café avant l'entretien.</i> ☕</p>
