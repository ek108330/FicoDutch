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

Les notifications générales de tournoi sont suspendues via `shared/tournamentNotifications.ts`. Les avis d’ouverture et de qualification du repêchage utilisent la boîte de notifications existante. Les compteurs, les gains et les mises à jour du classement restent actifs.

La migration V4 efface une seule fois les anciens compteurs et déblocages propres aux tournois. Elle conserve les manches, les résultats, les RN, les médailles de podium et les médailles classiques. Les cinq nouvelles catégories démarrent à zéro et les gains de RN s’appliquent aux éditions publiques dont l’ouverture prévue est postérieure à la migration.

La collection de tournoi propose quatre séries de sept badges et un compteur de victoires indépendant. Dès le premier titre, toute la tuile « Victoires » devient dorée et affiche une coupe entourée de feuilles sous le compteur.

Un abandon ou une déconnexion définitive en cours de manche compte comme une manche jouée et perdue. Un incident serveur restitue la tentative. La finale peut se terminer avant l’échéance quand tous les finalistes encore en lice ont joué toutes leurs manches obligatoires et facultatives. À l’échéance, le serveur clôt la finale même s’il reste des manches à jouer.

À la clôture définitive d’une édition V4, les positions officielles 1, 2 et 3 donnent respectivement 3, 2 et 1 RN, dans la limite de 100 RN. Le gain crédité est enregistré dans l’historique de RN et dans les résultats du tournoi.

## Repêchage automatique

À partir de la semaine `2026-W51`, un manque de qualifiés à la clôture des quarts ou de la demi-finale ouvre les places restantes pendant 24 heures à partir de l’échéance standard. Les quotas restent ceux de l’édition, au maximum huit et quatre. Le classement officiel est figé au délai standard. Les joueurs déjà qualifiés jouent la phase suivante aux dates prévues. Pendant le repêchage des quarts, les comptes autorisés peuvent encore s’inscrire et jouer toutes leurs manches obligatoires. Pendant le repêchage de la demi-finale, seuls les joueurs déjà admis en demi-finale accèdent à leurs manches obligatoires restantes. La dernière validation obligatoire peut qualifier immédiatement le joueur si une place reste disponible. Les résultats du repêchage figurent en bas du classement avec la mention HC.

La règle historique qui annulait les quarts sous le seuil `minimumPlayers` est remplacée, pour les éditions avec échéance de repêchage, par la clôture sans vainqueur en l’absence de tout qualifié après la fenêtre. Un joueur classé peut donc se qualifier seul à la clôture standard. Les essais à transitions manuelles conservent leurs règles. En cas de quota complet à la clôture standard, les manches interrompues à cette échéance suivent la règle standard. Lorsqu’il reste des places, seules les manches validées avant l’échéance entrent dans le classement officiel, et les manches obligatoires commencées peuvent se terminer.

Sur Android, une manche déjà autorisée peut être validée pendant le repêchage. Le serveur fixe l’heure officielle de validation et contrôle le quota lors de l’attribution des places. Après la clôture, un journal Android valide reste consultable dans les données locales et les manches normales créditent les acquis classiques selon le fonctionnement existant. Une manche commencée sur un appareil momentanément hors ligne peut continuer jusqu’à la synchronisation, où le serveur applique l’échéance et les annulations liées à la qualification. Les joueurs déjà qualifiés ne reçoivent pas l’avis d’ouverture.

### Édition en cours

Le calendrier public prévu pour `2026-W51` clôt les quarts le mercredi 16 décembre à 00 h, la demi-finale le vendredi 18 décembre à 00 h et la finale le dimanche 20 décembre à 00 h, heure de Paris. Les fenêtres supplémentaires, si elles s’ouvrent, prennent fin le jeudi 17 puis le samedi 19 à 00 h. L’édition effectivement persistée et ses propres dates font foi.

Le serveur réutilise les classements et qualifications persistés. En l’absence d’instantané, il peut le reconstruire depuis les manches datées et les qualifications si ces données concordent, sans retrait ni tirage historique indéterminé. Sinon, il journalise `classement historique non vérifiable` et garde le classement existant en l’état. Le serveur peut reprendre la transition des quarts d’une édition annulée selon l’ancienne règle, uniquement pendant la fenêtre calculée depuis l’échéance standard. Les manches que l’ancienne version avait déjà clôturées restent inscrites dans l’historique avec leur résultat existant. Les éventuels états de jeu déjà effacés par l’ancienne version ne sont pas reconstructibles.

### Sauvegarde, migration et validation sur Render

1. Relever le commit du service, la configuration persistée de l’édition, ses échéances et ses effectifs par phase. Vérifier la présence de la version 4 dans `tournament_reward_epoch`, car le script de démarrage contient aussi une migration historique indépendante. Sauvegarder la base PostgreSQL complète et vérifier la restauration sur une base isolée. Avec les paramètres de connexion fournis au client PostgreSQL, utiliser `pg_dump -Fc -f ficodutch-avant-repechage.dump`, puis `pg_restore -l ficodutch-avant-repechage.dump`. Sur une base de vérification vide, utiliser `pg_restore --exit-on-error --single-transaction --dbname=ficodutch_verification ficodutch-avant-repechage.dump`. [Sauvegarde PostgreSQL](https://www.postgresql.org/docs/current/app-pgdump.html) · [Restauration PostgreSQL](https://www.postgresql.org/docs/current/app-pgrestore.html)
2. Tester le commit sur la copie isolée. Le démarrage applique [le schéma](server/tournamentSchema.sql) automatiquement. Cette fonctionnalité ajoute `weekly_tournaments.rescues`, `tournament_players.qualifications` et `tournament_local_permits.cancelled_at`. Elle ne requiert aucune commande de migration distincte. Les deux objets JSON sont vides par défaut et la date d’annulation de permis vaut initialement NULL. Les historiques dont l’heure de qualification exacte n’est pas connue gardent leurs qualifications existantes.
3. Après validation, sélectionner le commit dans les déploiements manuels Render. Le service public du dépôt a le déploiement automatique désactivé. Vérifier le SHA actif dans Render puis `/healthz`. Avec des comptes de test sur la copie isolée, vérifier simultanément un joueur dans chaque phase concernée, les dates de clôture, les quotas, les classements et les avis. Rejouer sur un appareil Android la reprise d’une manche commencée hors ligne et vérifier la synchronisation après reconnexion. [Déploiements Render](https://render.com/docs/deploys)
4. Pour revenir en arrière avant la première transition réalisée par cette version, redéployer le commit précédent et conserver les colonnes additives. Une fois la transition réalisée, l’ancienne version ne sait pas respecter la fenêtre active. Conserver la base et privilégier une correction compatible avec les qualifications et les tentatives déjà validées. En cas de restauration nécessaire, restaurer sur une base distincte et comparer avec l’état courant avant toute bascule afin de préserver les écritures postérieures à la sauvegarde. [Retour arrière Render](https://render.com/docs/rollbacks)

## Vérification locale

```powershell
npm --prefix client run lint -- --deny-warnings
npm --prefix client run test:unit
npm --prefix client run build
npm --prefix client run test:e2e:tournaments
```

Le test navigateur utilise une base temporaire, une date contrôlée et des identités fictives. Par défaut, Kevin et TestPC accèdent à l’édition d’essai, tandis que la demi-finale reste verrouillée. Pour tester la configuration de la base isolée avec Kevin et Partenaire autorisés, définir `TEST_TOURNAMENT_ISOLATED=1` avant la même commande. Les règles et transactions internes des tournois sont testables seules avec `node --test server/tournament.test.js`.

Pour le repêchage, exécuter `node --test server/tournamentRescue.test.js server/tournamentLocal.test.js`. Pour le scénario navigateur du repêchage, définir `TEST_TOURNAMENT_RESCUE=1` et ajouter `-- --grep 'repêchage mobile'` à la commande Playwright.
