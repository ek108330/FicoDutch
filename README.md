# NokNokDutch
NokNokDutch Card Game

## Android

NokNokDutch est disponible en APK installable directement sur Android. [Installation et compilation](android/README.md)

## Tests locaux

Avec Node.js 24, npm et Microsoft Edge installés, lancez ces commandes depuis la racine du dépôt.

```powershell
npm.cmd --prefix server ci
npm.cmd --prefix client ci
npm.cmd --prefix client run build
npm.cmd --prefix client run lint -- --deny-warnings
npm.cmd --prefix client run test:unit
npm.cmd --prefix client run test:e2e
```

Les tests unitaires couvrent la distribution, la mémorisation, le tour normal, les pouvoirs, les réactions, l’annonce Dutch, les changements de manche et la reprise de session. Playwright ouvre des sessions Edge isolées sur les ports locaux 15300 et 15173.

Les captures d’écran se trouvent dans `client/test-results/` après chaque exécution. Les scénarios capturent la table sur ordinateur et sur mobile, en portrait et en paysage. Ils vérifient la fin du tour et du pouvoir avec leur délai réel de 60 secondes.

Le scénario des comptes, des profils et des bilans utilise une base PostgreSQL embarquée isolée. Lancez `npm.cmd --prefix client run test:e2e:accounts` pour le rejouer. Le workflow GitHub Actions exécute les deux suites de navigateur avec Chromium sous Linux.

## Comptes et bilans

Renseignez `DATABASE_URL` dans les variables d’environnement du service Render avec l’URL de sa base PostgreSQL durable. NokNokDutch crée son schéma au démarrage. Les comptes, profils et bilans survivent au redéploiement. Les Hubs en cours restent liés au processus du serveur. Gardez la chaîne de connexion dans les secrets Render.

Pour essayer la persistance sur un poste de développement après installation des dépendances, compilez le client et démarrez le serveur avec une base locale. Le dossier `server/.ficodutch-db/` créé par le serveur est ignoré par Git.

```powershell
npm.cmd --prefix client run build
$env:FICODUTCH_LOCAL_DB = ".ficodutch-db"
$env:SERVE_CLIENT = "1"
$env:HOST = "127.0.0.1"
$env:CLIENT_ORIGINS = "http://localhost:3000"
npm.cmd --prefix server start
```

Ouvrez ensuite `http://localhost:3000`. Sans configuration de base de données, le jeu conserve l’accès par pseudo.

Avec PostgreSQL, un invité peut aussi jouer avec un pseudo libre. Les identifiants et pseudos des comptes sont réservés, tout comme le pseudo d’un invité déjà à une table. Un invité retrouve le bilan dans l’onglet de sa partie.

Les cinq bots ajoutables dans les Hubs sont des participants temporaires. Leur nom de table et leurs résultats restent dans les bilans. Le RN des manches classées se calcule entre les comptes humains, y compris lorsqu’un bot finit devant eux. Les parties anonymes affichent un RN fictif de 40 à 60 pour chaque place.

La migration des anciens comptes bots détache leurs sièges archivés avant de supprimer les comptes. Les historiques RN, les statistiques et les récompenses des humains sont conservés sans recalcul. Sur Render, cette migration s’exécute après le basculement du trafic.

L’appareil hôte conserve le journal privé et calcule les récompenses. Pendant la partie, il envoie un point de reprise sans données de cartes secrètes au plus une fois toutes les vingt secondes en cas de changement. La clôture enregistre le bilan calculé avant de fermer le Hub. Après une disparition de l’hôte, le bilan récupéré signale les données manquantes. Les bilans sont réservés aux participants connectés. Les profils publics présentent les statistiques et l’historique des confrontations. L’indice compare les participants humains présents du début à la fin d’une partie terminée et repose sur la validation de l’hôte.

## Préproduction

### Mesures de référence

Sur Render, le serveur écrit une ligne JSON `ficodutch-metrics` toutes les cinq minutes dans les logs du service. En local, les mesures sont désactivées par défaut. La variable `FICODUTCH_METRICS_INTERVAL_SECONDS` accepte un intervalle entier de 5 à 3 600 secondes. La valeur `0` désactive les mesures au prochain démarrage.

- `http` compte les réponses par méthode, route et statut, avec les octets de corps, les requêtes `Range`, l’encodage des réponses et les durées. Pour le corps entrant, le serveur utilise la longueur annoncée ou les octets effectivement lus si le corps est fragmenté.
- `engine` et `socket` séparent les paquets de transport, les événements logiques, les pièces jointes binaires et les accusés de réception. Une diffusion est comptée une fois par destinataire. Les octets de ces deux groupes sont relevés avant compression et se recoupent avec l’HTTP en mode polling. `tcp` mesure les octets sur les connexions TCP acceptées par Node, en-têtes et trames compris. Le TLS terminé en amont et le trafic direct entre navigateurs sont hors de ce compteur.
- `handlers` chronomètre la partie synchrone et les opérations attendues du traitement Socket.IO. `sql` donne les commandes, les erreurs, les lignes et les lectures avec verrou. La durée inclut le temps d’accès au pilote. L’attente d’un client du pool est relevée séparément pour les transactions PostgreSQL. `process` contient le CPU rapporté à un cœur, la mémoire du processus et le retard de la boucle événementielle.

Les compteurs sont agrégés par fenêtre. Les durées sont réparties selon `latencyLimitsMs`, de la borne la plus basse à la dernière classe ouverte. Les millisecondes et maximums sont conservés sans arrondi dans le JSON. Les logs de mesure ne contiennent ni contenu de requête ou de jeu, ni paramètres SQL, ni identifiants de joueurs. Les libellés inconnus sont regroupés.

Après compilation du client, le banc crée son propre serveur sur `127.0.0.1:15529`. Il force une base de test PGlite en mémoire pour les scénarios Edge et utilise une base vide de toute connexion SQL pour la comparaison CPU HTTP.

```powershell
npm.cmd --prefix client run build
node client/scripts/measure.mjs browser
node client/scripts/measure.mjs http
```

Le relevé navigateur compare l’accueil froid et chaud, l’inactivité, une manche entre humains en WebRTC direct et en relais forcé, puis une manche classée et une manche non classée contre un bot. Les canaux directs sont mesurés dans Edge avec `RTCPeerConnection.getStats()`. Le scénario HTTP alterne six séries avec et sans instrumentation. Les résultats et les captures sont enregistrés dans `client/test-results/mesures/` ou dans le dossier passé en dernier argument. Le port local se règle avec `NOK_BENCH_PORT`.

### Répertoire des Hubs

L’accueil visible s’abonne aux fiches publiques. Il reçoit un instantané à l’abonnement et à la reconnexion, puis les ajouts, modifications et suppressions versionnés. Un saut de version déclenche une resynchronisation. L’aperçu détaillé est chargé et actualisé sur demande pour un Hub public. Le serveur envoie l’état de la table à ses membres et les demandes privées à l’hôte. `FICODUTCH_HUB_SYNC=legacy` réactive les diffusions globales au démarrage du serveur si un retour arrière est nécessaire.

Le banc suivant lance un serveur local indépendant sur `127.0.0.1:15531` avec 100 connexions et 30 Hubs, sans base ni médias. Il compare les octets et les livraisons du répertoire, de l’état des Hubs et des files privées sur des scénarios identiques. Les octets sont ceux des paquets Engine.IO avant compression et hors en-têtes réseau.

```powershell
node client/scripts/measure-hubs.mjs legacy
node client/scripts/measure-hubs.mjs targeted
```

Les résultats sont enregistrés dans `client/test-results/mesures-hubs/` ou dans le dossier passé en dernier argument. Le banc accélère les transitions de fin de manche et mesure les diffusions du serveur. Le jeu effectif en navigateur, les médias et les échanges WebRTC sont couverts par des scénarios séparés.

### Sauvegardes de reprise de l’hôte

L’hôte distribue la clé de reprise sur les connexions entre joueurs jusqu’à confirmation pour le Hub, la clé et les versions de connexion des deux sièges. Le serveur conserve la dernière sauvegarde chiffrée et choisit, après une coupure, le premier humain connecté qui détient sa clé. L’hôte enregistre les changements d’état au fil de la partie, transmet une sauvegarde au lancement et lors d’un départ volontaire, et réessaie si une confirmation de sauvegarde manque. Le chronomètre tient compte de l’âge de la sauvegarde. La confirmation d’une nouvelle connexion permet de reprendre après une reconnexion du successeur.

Le banc utilise le véritable mécanisme client dans Edge et ouvre 100 connexions locales. Il mesure dix tables actives de trois humains, dont cinq en direct et cinq avec relais chiffré forcé. La fenêtre débute après établissement des connexions et inclut trois changements d’état par table. Le troisième argument permet de charger le serveur et le mécanisme client de la révision de référence.

```powershell
node client/scripts/measure-backups.mjs avant client/test-results/mesures-sauvegardes f3cf3ce
node client/scripts/measure-backups.mjs apres client/test-results/mesures-sauvegardes
```

Le banc lance ses propres serveurs sur les ports 15533 et 15534. Les résultats distinguent les données directes des paquets qui transitent par le serveur. Les tailles serveur sont comptées avant compression du transport et hors en-têtes réseau.

### Chargement de l’interface et de l’audio

L’accueil garde l’accès au compte dans son chargement initial. Le didacticiel, le classement, les profils, les récompenses et les bilans chargent leur code à l’ouverture. Le podium est chargé avec la page du classement. La table de jeu est préparée à l’entrée dans le Hub. Les sons de compte à rebours, de victoire et d’échec Dutch sont préchargés à ce moment si les effets sonores sont activés. La musique dépend de la scène et du réglage de volume. La piste Opus des scores est demandée quand les scores s’affichent.

Après compilation de la révision à mesurer, le banc ouvre 100 sessions invité dans Edge, chacune avec son cache. Il relève les octets Resource Timing à l’accueil, puis après l’ouverture des paramètres, d’abord à froid et ensuite au rechargement. Il photographie aussi le didacticiel et le classement dans une session de la cohorte.

```powershell
node client/scripts/measure-loading.mjs apres client/test-results/mesures-chargement allowed
node client/scripts/measure-loading.mjs apres client/test-results/mesures-chargement blocked
```

`allowed` autorise la lecture automatique et `blocked` attend une interaction. Pour la comparaison, compiler chaque révision et utiliser un libellé de sortie distinct. Le serveur du banc reste local et utilise le port 15535, configurable par `NOK_LOADING_PORT`.

### Lectures du compte et du classement

L’accueil connecté charge le carnet d’amis et les récompenses personnelles dans une seule requête authentifiée. La table partage le carnet déjà chargé. Les événements de présence continuent à actualiser le statut des amis en direct. Les lectures SQL simultanées d’un même carnet ou profil de récompenses partagent un résultat pendant 15 secondes au maximum. Une modification d’amitié ou de récompenses invalide les entrées concernées, et la confirmation de lecture actualise les badges sur les appareils connectés au compte.

Le serveur mutualise le total public des joueurs par badge pendant une minute, le podium pendant dix secondes et les pages du classement pendant quinze secondes au maximum. Un changement de profil ou de résultats invalide le podium et le classement. Une page qui contient un joueur protégé expire au plus tard à la fin de sa protection. Ces caches sont propres à chaque processus serveur.

Pour comparer deux révisions, compiler le client de chacune et exécuter le même script avec un libellé distinct. Pour une révision antérieure au banc, copier le script dans son dossier `client/scripts/` avant de le lancer. Le banc ouvre 100 sessions dans Edge vers un serveur local isolé et relève les compteurs HTTP et SQL de l’accueil connecté, du classement et d’un lot identique de lectures privées. Il exporte les fenêtres brutes et des captures. Le port 15536 est configurable par `NOK_READS_PORT`.

```powershell
npm.cmd --prefix client run build
node client/scripts/measure-reads.mjs apres
```

### Relais, chat et présence

Le relais retrouve le siège émetteur par son identifiant de connexion. L’index est mis à jour avec les admissions, départs, reprises et fermetures de Hub. Les vérifications du destinataire et des versions de connexion s’appliquent à chaque trame.

Le chat affiche les 20 messages les plus récents, puis des pages d’au plus 20 messages via **Messages précédents**. Les pages sont des tranches stables de l’historique conservé pendant la vie du Hub. Les nouveaux messages continuent d’arriver en direct. Les indicateurs de saisie sont réservés aux membres qui affichent le chat au premier plan. La présence des amis est diffusée aux comptes amis connectés et les mises à jour qui se chevauchent partagent la même lecture.

Le banc ouvre 100 sessions locales, dont une dans Edge, et crée dix Hubs. Il mesure le poids de l’historique, les indicateurs de saisie, le relais et la présence après une reconnexion. Un essai séparé mesure le temps CPU de la résolution du relais sans transport réseau. Compiler le client de chaque révision et utiliser un libellé de sortie distinct. Copier le script dans `client/scripts/` pour mesurer une révision antérieure au banc. Le port 15537 est configurable par `NOK_SOCIAL_PORT`.

```powershell
npm.cmd --prefix client run build
node client/scripts/measure-social.mjs apres
```

### SQL des parties et vues de tour

L’enregistrement d’une partie regroupe ses sièges dans une commande. La clôture applique les statistiques et l’historique des comptes par lots dans la transaction du bilan. Le calcul du RN verrouille les comptes dans l’ordre des identifiants, charge leurs valeurs une fois par lot et reporte le RN calculé d’une manche à la suivante. Les alias de bots d’une même manche sont enregistrés ensemble.

L’hôte construit toujours la vue autorisée pour chaque destinataire. Pendant une phase de jeu, il peut envoyer les champs de tour modifiés avec le numéro de la vue de base et le numéro de la nouvelle vue. Les changements de phase, de manche, d’horloge et de connexion déclenchent une vue complète. Si le destinataire détecte un trou, il demande une vue complète et attend celle-ci avant de réactiver les actions. Les voies WebRTC et relais chiffré utilisent le même mécanisme.

Le banc ouvre 100 connexions locales. Il mesure le démarrage et la clôture de 24 parties classées à quatre comptes, puis relève le trafic de deux manches jouées dans Edge, en direct et en relais forcé. Il conserve les captures de pioche et de scores. Pour comparer une révision antérieure, copier le script dans son dossier `client/scripts/`, compiler son client et utiliser le libellé `avant`. Le port est configurable par `NOK_ROUND_BENCH_PORT`.

```powershell
npm.cmd --prefix client run build
node client/scripts/measure-round-sync.mjs apres
```

### Sur Render

Le fichier `render.yaml` crée un seul service Web Node.js, sur l’offre gratuite et dans la région de Francfort. Le service compile le client, sert le jeu et la signalisation Socket.IO sous la même adresse HTTPS, puis vérifie `/healthz`.

1. Publiez dans GitHub le commit qui contient `render.yaml` et le code de la préproduction.
2. Dans le tableau de bord Render, choisissez **New > Blueprint**. Connectez GitHub, autorisez l’accès au dépôt **FicoDutch**, puis sélectionnez le dépôt et la branche publiée. Cliquez sur **Deploy Blueprint**.
3. Quand le service est **Live**, ouvrez l’adresse `https://…onrender.com` et vérifiez qu’une visite de `/healthz` affiche `{"status":"online"}`.

L’origine Render est autorisée automatiquement par le serveur. Si vous utilisez un domaine personnalisé, indiquez la ou les origines exactes dans la variable `CLIENT_ORIGINS`, séparées par des virgules. Pour publier une nouvelle version, sélectionnez **Manual Deploy > Deploy latest commit** sur le service. Les Hubs sont en mémoire. Un redéploiement ferme les Hubs en cours.

La version affichée en haut de l’accueil et du Hub contient les sept premiers caractères du commit compilé. Comparez ce suffixe au commit affiché par Render et vérifiez qu’il est identique sur les deux appareils avant un essai. Si un onglet ancien tente de créer ou de rejoindre un Hub, le serveur demande de recharger la page.

### Sur un autre hébergement ou en local

Pour servir le client et Socket.IO sous la même origine, compilez le client puis démarrez le serveur avec les variables suivantes depuis la racine du dépôt. Remplacez le domaine d’exemple par celui de la préproduction.

```powershell
npm.cmd --prefix client run build
$env:SERVE_CLIENT = "1"
$env:CLIENT_ORIGINS = "https://ficodutch-test.example"
npm.cmd --prefix server start
```

Placez le serveur derrière un proxy HTTPS qui transmet les connexions WebSocket. La route `/healthz` fournit un contrôle de disponibilité. Pour un essai local sur le port par défaut, définissez `CLIENT_ORIGINS` à `http://localhost:3000`. Si le client et le serveur ont des domaines distincts, renseignez `VITE_SERVER_URL` avec l’URL HTTPS du serveur avant la compilation et ajoutez l’origine du client à `CLIENT_ORIGINS`.

Les navigateurs tentent d’abord une connexion directe WebRTC. Si elle ne s’établit pas, ils échangent des messages chiffrés avec des clés temporaires via Socket.IO. Le serveur central relaie les messages chiffrés. `VITE_STUN_URL` permet de configurer un serveur STUN facultatif avant la compilation. Testez le lancement et la reconnexion sur deux téléphones reliés à des réseaux différents.

## Reprendre une partie

Un invité retrouve sa place et son état de jeu dans le même onglet après une coupure ou un rechargement. La table continue de jouer et applique le délai normal de chaque tour.

Si l’hôte perd sa connexion, la table se met en pause. L’hôte doit garder son onglet d’origine ouvert pour reprendre. Si la connexion revient dans les deux minutes, le chronomètre de jeu reprend au temps restant. Après deux minutes, le Hub se ferme et, avec les comptes activés, un bilan partiel est disponible pour les participants.

## Rejoindre une partie en cours

Si le Hub a une place libre, un nouvel invité peut la réserver et attendre la prochaine distribution. Son score de départ est le total le plus élevé à la fin de la manche précédente. Si la partie atteint son seuil de fin, la liste des Hubs indique que la table est terminée.

## Gérer la table

Le bouton **Gérer la table** permet à l’hôte de retirer un invité du Hub. En cours de manche, sa main reste sur la table jusqu’à la prochaine distribution et le jeu passe au joueur suivant si c’était son tour. Le retrait annule la session de l’invité. Il peut rejoindre de nouveau tant que le Hub accepte des joueurs.

En cours de partie, l’hôte peut aussi confirmer l’interruption. Avec PostgreSQL, le Hub enregistre le bilan avant de se fermer et l’affiche aux participants. Sans base de données, les joueurs reviennent à l’accueil.

## Chat et emojis

Dans la salle d’attente, les membres du Hub peuvent échanger du texte et des emojis. Les messages s’affichent à mesure qu’ils arrivent et ne sont pas enregistrés. À la table, le menu **Emojis** affiche une réaction temporaire près du nom du joueur.
