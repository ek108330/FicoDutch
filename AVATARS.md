# Avatars Pixel Art

La palette v1 contient 21 couleurs. Les indices 0 à 19 suivent la palette validée. Le bleu pétrole `#155E75` occupe l’indice 20. `account_avatars` conserve les 144 indices, la version de palette, la révision serveur et la dernière opération. Le même générateur produit les avatars à l’inscription, à la migration et dans l’éditeur. Les comptes d’essai utilisent leur propre base.

Android garde un brouillon enregistré par compte sur l’appareil. Après authentification, le serveur compare la révision de départ. Si un autre appareil a enregistré un dessin différent, Mon compte propose de garder la version du compte ou le dessin local.

## Migration des photos

Au démarrage, le serveur crée les avatars manquants par lots. Les anciennes commandes d’importation et les adresses de photos répondent `410`. Après vérification du nouveau service, l’option `FICODUTCH_PURGE_LEGACY_AVATAR_PHOTOS=1` demande au démarrage une transaction de purge sur la base de cet environnement. La transaction contrôle d’abord l’existence et la validité d’un avatar pour chaque compte humain, puis retire les colonnes photo et leur index. Le journal indique seulement le nombre de comptes, de photos et de références traités. Retirer l’option après vérification. Examiner séparément les exports, les réplicas et les sauvegardes techniques contrôlés par l’exploitant. Les caches précédemment remplis suivent leur durée de vie ou leur propre mécanisme de purge.

## Modération

Configurer `FICODUTCH_AVATAR_MODERATORS` avec les UUID des comptes de modération, séparés par des virgules. Ces comptes disposent d’une file dans Mon compte. Un signalement conserve le motif et la révision avec les 144 indices affichés. L’action de remplacement compare la révision signalée et clôt sans modification si le joueur a déjà remplacé son avatar. Les dossiers clos sont purgés après 90 jours.
