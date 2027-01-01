# Publication

- `main` ne garde qu'un seul commit : `git commit-tree "HEAD^{tree}" -m "Cap Poste <version>"`, tests verts, puis remplacement de `main` avec `git push --force-with-lease`.
- Message de commit : le titre seul. Jamais de lien ni de signature, quel que soit l'outil.
- `CHANGELOG.md` : la version en cours seulement, en quelques lignes.
- Correctif de sécurité : relever `version` dans `securite.json`.
