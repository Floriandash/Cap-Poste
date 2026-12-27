# Comment ça marche

Candidature est un assistant de recherche d'emploi **local** : tout reste sur votre ordinateur (`data/`, ignoré par Git). Il cherche des offres, les classe, prépare lettres et candidatures — **rien n'est jamais envoyé sans votre validation**.

## Au quotidien
1. **Accueil** (le logo « Recherche d'emploi », en haut) : les offres à regarder en premier, votre objectif, ce qu'il y a à faire et ce qui arrive. « Chercher de nouvelles offres » lance la recherche.
2. **Offres** : la liste à gauche, l'annonce à droite. Cherchez un mot (poste, entreprise, logiciel), triez, filtrez par date, note, lieu ou télétravail, puis choisissez : préparer, garder pour plus tard ou pas intéressé. Chaque note est expliquée. « Enregistrer cette recherche » garde vos filtres et compte les offres arrivées depuis votre dernière visite.
3. **Candidatures** : préparez une offre, relisez la lettre, validez, puis envoyez par e-mail ou postulez sur le site. Chaque offre a **une seule page** : trois onglets : l'annonce, ma candidature (CV, lettre, e-mail) et le suivi (réponses, entretien, contacts, notes).
4. **Profil** : qui vous êtes et ce qui manque, vos expériences, formations, compétences et coordonnées, puis vos CV, modèles de lettre et réalisations. Supprimer un CV l'efface définitivement.
5. **Organisation** : votre pense-bête sur une seule page. Écrivez, puis choisissez « À faire » ou « Note » ; les listes sont en dessous. « La semaine », « Mon bilan » et « Modèles de listes » sont en haut de la page.
6. **Analyse** : vos quatre chiffres, où en sont vos candidatures, ce qu'il faut retenir, ce qui fonctionne le mieux et les compétences que les annonces demandent.

## Réglages
- **Suivi sans nouvelles** : au bout de combien de temps une candidature sans réponse sort du suivi toute seule (2 mois au départ, ou jamais).
- **Objectif** : nombre de candidatures par jour ou par semaine, et affichage de la carte sur l'accueil.
- **Métiers et zone** : métiers, départements ou distance, contrats, âge des offres.
- **Intelligence artificielle** : choisissez quelle IA fait quoi (analyse, lettres, CV) parmi celles connectées. Sans IA, des règles locales prennent le relais.
- **Comptes e-mail** : lecture des réponses des recruteurs (lecture seule), brouillons et envoi des candidatures que vous validez.
- **Sites d'emploi** : France Travail, sites d'emploi français (Meteojob, Talent.com, ProfilCulture, HelloWork…) et pages carrière d'entreprises. APEC et Welcome to the Jungle : collez le lien d'une annonce.
- **Téléphone** : ouvrir l'application sur un iPhone ou un Android, en Wi-Fi chez vous ou partout avec Tailscale. Éteint par défaut ; l'ordinateur doit rester allumé.
- **Diagnostic** : état de l'application ; contrôle automatique réglable (jamais par défaut).
- **Mise à jour** : une fenêtre propose la nouvelle version ; un clic installe, vérifie et redémarre. Pas de retour en arrière ; « Réinstaller proprement » répare une installation abîmée.
- **Effacer des données** : vider la liste d'offres ou tout effacer, avec confirmation.

## Garanties
Aucune candidature sans validation humaine · aucun contournement de CAPTCHA ou de protection · mots de passe et clés chiffrés (jamais en clair) · `.env` et `data/` jamais commités · lecture des sites à petite vitesse, arrêtée au premier refus.

## Raccourcis clavier (listes d'offres)
`j` / `k` : offre suivante / précédente · `Entrée` : ouvrir · `p` : passer · `?` : aide. Aucune touche n'approuve ni n'envoie.

## Pour aller plus loin
`docs/SOURCES.md` (sources d'offres) · `docs/ARCHITECTURE.md` (code) · `CHANGELOG.md` (nouveautés).
