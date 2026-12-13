# NokNokDutch pour Android

L’application installe NokNokDutch sur Android 10 et versions ultérieures. En ligne, elle se connecte aux mêmes Hubs que la version web et utilise la version publiée sur le site. En mode avion, elle charge le jeu embarqué dans l’APK pour créer un Hub avec des bots et reprendre une table sauvegardée.

## Installer l’APK

1. Transfère `NokNokDutch-1.0.11.apk` sur ton téléphone Android, puis ouvre-le dans **Fichiers**.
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
