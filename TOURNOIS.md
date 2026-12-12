# Aperçu privé des tournois hebdomadaires

Sur `main`, [render.yaml](render.yaml) fixe `TOURNAMENT_PREVIEW_HANDLE=Kevin`. Au démarrage, le serveur recherche cet identifiant de connexion dans les comptes humains de la base habituelle et retient l’UUID du compte. La tuile d’accueil, la page, les API et les événements de tournoi exigent une session de ce compte. Le pseudo affiché n’intervient pas. Si aucun compte ne correspond, l’aperçu reste fermé. Les tables du tournoi sont distinctes et utilisent la même base que les comptes du jeu.

Le service de test se déploie depuis la branche `tournois-v2-prive` avec le Blueprint [render-tournaments.yaml](render-tournaments.yaml). Il possède son propre service web et sa propre base PostgreSQL. Le Blueprint habituel continue de gérer le jeu classique.

`FICODUTCH_PRIVATE_TOURNAMENTS=1` active la configuration d’essai. À cette condition, le serveur utilise `TOURNAMENT_DATABASE_URL` à la place de `DATABASE_URL`. Hors Render, `FICODUTCH_TOURNAMENT_LOCAL_DB` permet d’utiliser une base locale dédiée avec les dépendances de développement. Une configuration sans base d’essai valide interrompt le démarrage.

`TOURNAMENT_ALLOWED_ACCOUNT_IDS` contient les UUID des comptes de la base d’essai, séparés par des virgules. Pour mettre en route le service avant la création des comptes, utiliser une liste vide ou l’UUID réservé `00000000-0000-0000-0000-000000000000`. Créer le compte Kevin et les comptes de test sur ce service, puis relever leur champ `account.id` dans `/api/session` avec leur propre session. Renseigner les UUID dans Render, dans les variables du service d’essai. Un pseudo, un compte invité ou un identifiant issu de la base du jeu classique ne donne aucun accès.

La configuration standard est ouverte automatiquement le lundi. `TOURNAMENT_CONFIG` accepte un objet JSON avec une configuration commune sous `default` et, le cas échéant, des configurations hebdomadaires sous `weeks`. Les clés hebdomadaires utilisent le format ISO, par exemple `2026-W51`. Les paramètres sont copiés à l’ouverture. Une configuration manquante ou invalide réutilise la dernière version persistée. Sans version valide, le serveur journalise l’erreur et laisse la semaine fermée.

Les statistiques et récompenses classiques acquises en tournoi sont calculées dans la base d’essai. Les compteurs de tournoi sont ajoutés aux statistiques personnelles du testeur. Le RN et son classement utilisent les compteurs habituels du jeu classique. Les notifications, les 42 badges et les médailles de tournoi ont leurs propres tables.

## Vérification locale

```powershell
npm --prefix client run lint -- --deny-warnings
npm --prefix client run test:unit
npm --prefix client run build
npm --prefix client run test:e2e:tournaments
```

Le test navigateur utilise une base temporaire, une semaine contrôlée et des identités fictives. Par défaut, seul Kevin a accès à l’aperçu sur le serveur de test. Pour tester la configuration de la base isolée avec Kevin et Partenaire autorisés, définir `TEST_TOURNAMENT_ISOLATED=1` avant la même commande. Les règles et transactions internes des tournois sont testables seules avec `node --test server/tournament.test.js`.
