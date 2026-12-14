# Tournois hebdomadaires

Sur `main`, [render.yaml](render.yaml) programme l’ouverture publique du lundi 14 décembre 2026 à 00 h 00, heure de Paris, via `TOURNAMENT_PUBLIC_FROM`. La tuile affiche le compte à rebours en heures et minutes, y compris en mode invité. À l’ouverture, tout compte peut participer. Le mode invité affiche la tuile et permet de rejoindre la connexion au compte. Le serveur vérifie l’heure d’ouverture à chaque demande de participation.

`TOURNAMENT_PREVIEW_HANDLES=Kevin,TestPC` désigne les comptes de l’essai. À l’ouverture publique, une édition d’essai encore active est close et ses manches et résultats restent dans l’historique de ses participants. Les comptes publics découvrent la nouvelle édition hebdomadaire.

`TOURNAMENT_PREVIEW_EDITION=essai-2026-12` ouvre une édition distincte du calendrier hebdomadaire. Les quarts commencent au premier démarrage avec cette configuration et restent ouverts d’un redéploiement à l’autre tant que `TOURNAMENT_PREVIEW_PHASE=1`. Les valeurs `2` et `3` ouvrent les phases suivantes selon les qualifications. La valeur `4` clôture la finale. Conserver l’identifiant d’édition pour reprendre les résultats et le classement existants.

Le service de test se déploie depuis la branche `tournois-v2-prive` avec le Blueprint [render-tournaments.yaml](render-tournaments.yaml). Il possède son propre service web et sa propre base PostgreSQL. Le Blueprint habituel continue de gérer le jeu classique.

`FICODUTCH_PRIVATE_TOURNAMENTS=1` active la configuration d’essai. À cette condition, le serveur utilise `TOURNAMENT_DATABASE_URL` à la place de `DATABASE_URL`. Hors Render, `FICODUTCH_TOURNAMENT_LOCAL_DB` permet d’utiliser une base locale dédiée avec les dépendances de développement. Une configuration sans base d’essai valide interrompt le démarrage.

`TOURNAMENT_ALLOWED_ACCOUNT_IDS` contient les UUID des comptes de la base d’essai, séparés par des virgules. Pour mettre en route le service avant la création des comptes, utiliser une liste vide ou l’UUID réservé `00000000-0000-0000-0000-000000000000`. Créer le compte Kevin et les comptes de test sur ce service, puis relever leur champ `account.id` dans `/api/session` avec leur propre session. Renseigner les UUID dans Render, dans les variables du service d’essai. Un pseudo, un compte invité ou un identifiant issu de la base du jeu classique ne donne aucun accès.

La configuration standard est ouverte automatiquement le lundi. `TOURNAMENT_CONFIG` accepte un objet JSON avec une configuration commune sous `default` et, le cas échéant, des configurations hebdomadaires sous `weeks`. Les clés hebdomadaires utilisent le format ISO, par exemple `2026-W51`. Les paramètres sont copiés à l’ouverture. Une configuration manquante ou invalide réutilise la dernière version persistée. Sans version valide, le serveur journalise l’erreur et laisse la semaine fermée.

Toute nouvelle édition hebdomadaire utilise le nouveau Standard pour l’ensemble de ses bots. Le serveur fixe l’identifiant `standard-v2` à l’ouverture. Une édition déjà ouverte conserve son moteur et le libellé de ses règles jusqu’à sa clôture, y compris si le serveur redémarre.

La V3 s’applique aux nouvelles éditions hebdomadaires à partir de `2026-W51`. Les phases hebdomadaires commencent le lundi, le mercredi et le vendredi à minuit, heure de Paris. Les résultats définitifs occupent le dimanche et la tuile affiche le temps restant avant le tournoi suivant. La première ouverture V3 réinitialise une seule fois les anciens badges et leurs notifications. Les 28 nouveaux badges et le compteur de victoires apparaissent dans la page Médailles.

Les statistiques et médailles classiques acquises en tournoi sont calculées dans la base où il est activé. Les compteurs de tournoi sont ajoutés aux statistiques personnelles du joueur.

Les notifications de tournoi sont suspendues via `shared/tournamentNotifications.ts`. Les compteurs, les gains et les mises à jour du classement restent actifs.

La migration V4 efface une seule fois les anciens compteurs et déblocages propres aux tournois. Elle conserve les manches, les résultats, les RN, les médailles de podium et les médailles classiques. Les cinq nouvelles catégories démarrent à zéro et les gains de RN s’appliquent aux éditions publiques dont l’ouverture prévue est postérieure à la migration.

La collection de tournoi propose quatre séries de sept badges et un compteur de victoires indépendant. Dès le premier titre, toute la tuile « Victoires » devient dorée et affiche une coupe entourée de feuilles sous le compteur.

Un abandon ou une déconnexion définitive en cours de manche compte comme une manche jouée et perdue. Un incident serveur restitue la tentative. La finale peut se terminer avant l’échéance quand tous les finalistes encore en lice ont joué toutes leurs manches obligatoires et facultatives. À l’échéance, le serveur clôt la finale même s’il reste des manches à jouer.

À la clôture définitive d’une édition V4, les positions officielles 1, 2 et 3 donnent respectivement 3, 2 et 1 RN, dans la limite de 100 RN. Le gain crédité est enregistré dans l’historique de RN et dans les résultats du tournoi.

## Vérification locale

```powershell
npm --prefix client run lint -- --deny-warnings
npm --prefix client run test:unit
npm --prefix client run build
npm --prefix client run test:e2e:tournaments
```

Le test navigateur utilise une base temporaire, une date contrôlée et des identités fictives. Par défaut, Kevin et TestPC accèdent à l’édition d’essai, tandis que la demi-finale reste verrouillée. Pour tester la configuration de la base isolée avec Kevin et Partenaire autorisés, définir `TEST_TOURNAMENT_ISOLATED=1` avant la même commande. Les règles et transactions internes des tournois sont testables seules avec `node --test server/tournament.test.js`.
