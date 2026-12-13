# NokNokDutch pour Android

L’application installe NokNokDutch sur Android 10 et versions ultérieures. En ligne, elle se connecte aux mêmes Hubs que la version web et utilise la version publiée sur le site. En mode avion, elle charge le jeu embarqué dans l’APK pour créer un Hub avec des bots et reprendre une table sauvegardée.

## Installer l’APK

1. Transfère `NokNokDutch-1.0.12.apk` sur ton téléphone Android, puis ouvre-le dans **Fichiers**.
2. Si Android le demande, autorise l’installation depuis **Fichiers** pour terminer l’installation.
3. Ouvre **NokNokDutch** depuis l’écran des applications.

L’écran reste allumé pendant que NokNokDutch est au premier plan. La mise en veille habituelle reprend en arrière-plan.

## Compiler l’application

Installe Node.js, un JDK 17 et le SDK Android avec la plateforme **API 36** et les **Build Tools 35.0.0**. [Outils Android](https://developer.android.com/tools)

Depuis la racine du dépôt, lance la commande avec ton JDK et ton SDK Android configurés dans `JAVA_HOME` et `ANDROID_HOME`.

```powershell
npm --prefix client ci --include=dev
.\android\build-apk.ps1
```

Le script génère et vérifie l’APK signé dans `android/build/distribution/`. Au premier lancement, il crée la clé de signature locale dans `android/.signing/`. Ce dossier reste hors Git. Conserve cette clé et son mot de passe protégé par Windows pour signer les mises à jour avec le même compte Windows. Pour produire une nouvelle version installable, augmente `versionCode` et ajuste `versionName` dans `app/build.gradle`.

Ouvre le dossier `android` dans Android Studio pour lancer la version de développement sur un émulateur ou un téléphone. La version de développement utilise la clé de débogage d’Android Studio.

GitHub Actions compile le projet et vérifie sur un émulateur Android 15 que l’application démarre en mode avion, lance une manche avec un bot et retrouve la table après fermeture. Chaque exécution joint les captures d’écran.

## Essai privé du tournoi hors ligne

L’essai requiert une base de tournoi isolée, `FICODUTCH_PRIVATE_TOURNAMENTS=1`, une clé secrète `TOURNAMENT_OFFLINE_KEY` d’au moins 32 caractères et `offlinePilot: true` dans le calendrier de l’édition. Prépare la première manche en ligne depuis le compte autorisé. Le serveur réserve jusqu’à trois manches consécutives pour l’appareil et contrôle leur journal à la reconnexion.

Pour le déploiement Render, le blueprint `render-tournaments.yaml` ouvre une édition d’essai dans un espace dédié. Configure la même clé `TOURNAMENT_PILOT_LINK_KEY` sur le jeu principal et le service d’essai, puis renseigne `TOURNAMENT_PILOT_ORIGIN` sur le jeu principal. Kevin et TestPC peuvent alors générer un code de connexion à usage unique depuis leur session habituelle.

Pour compiler l’APK d’essai, définis `NOKNOKDUTCH_PILOT_HOST` avec le nom d’hôte Render de l’essai avant de lancer `build-apk.ps1`. Le paquet Android d’essai s’installe à côté de l’application principale.

## Tournoi hors ligne dans l’application standard

L’application Android standard permet aux comptes inscrits de préparer une première manche en ligne depuis la page du tournoi. L’autorisation s’applique aux éditions qui s’ouvrent à partir de `TOURNAMENT_OFFLINE_PUBLIC_FROM`. Chaque édition conserve le mode fixé à son ouverture. Conserve la clé Render `TOURNAMENT_OFFLINE_KEY` entre les déploiements pour que les autorisations déjà délivrées restent utilisables.
