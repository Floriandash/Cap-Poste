// Chargé avant les tests (npm test) : la base des réglages est la copie figée d'avant les nouveaux défauts.
// Les réglages livrés (config/search.json) restent ceux de l'installation ; un test qui veut les valeurs livrées les passe explicitement.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.CANDIDATURE_SEARCH_BASE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'search-base.json');
