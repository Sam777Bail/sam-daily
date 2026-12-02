# Daily News by Sam

Site mobile (`sam-daily (28).html`, GitHub Pages) + génération quotidienne du brief.

## Fonctionnement
- `config/profiles.json`: un profil = un brief. Aujourd'hui: `finance`. À terme 5 à 10 profils (inscription -> profil).
- `scripts/generate.mjs`: lit les flux, garde les articles de moins de 36 h, appelle Claude (Haiku) **une fois par profil**, écrit `data/<profil>/latest.json` + archive datée.
- `.github/workflows/daily-brief.yml`: lance le script chaque jour à 05:00 (Paris), commite les fichiers, redéploie Pages.
- Le site lit `data/<profil>/latest.json`: **aucun appel API par utilisateur** pour le brief et l'analyse « Comprendre ». Seul « Demander à Sam » appelle encore l'API (via le proxy Vercel).
- Si le brief du jour est absent ou a plus de 36 h, le site génère le brief lui-même (repli, via le proxy).

## Mise en route (une fois)
1. Dépôt GitHub > Settings > Secrets and variables > Actions > New repository secret: `ANTHROPIC_API_KEY` (idéalement une clé dédiée). Optionnel: `GUARDIAN_API_KEY` (gratuite sur open-platform.theguardian.com).
2. Onglet Actions > « Brief quotidien » > Run workflow (génération forcée) pour créer le premier brief.
3. Vérifier que `data/finance/latest.json` apparaît et que le site l'affiche.

## Ajouter un profil
Ajouter une entrée dans `config/profiles.json` (audience, modules, priorités). Chaque profil coûte environ 2 appels Claude par jour (le coût réel est affiché dans les logs du workflow).

## Horaire
Le brief est généré à partir de 5 h (heure de Paris), `MIN_HOUR_PARIS` dans le workflow. Pour 00 h: mettre `MIN_HOUR_PARIS: '0'` et les crons à `0 22 * * *` et `0 23 * * *`.

## Tests
`node --test test/` (générateur) et `node test/client.test.mjs` (chargement du brief côté site).
