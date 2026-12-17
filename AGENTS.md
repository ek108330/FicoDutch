# FicoDutch

## Périmètre et recherche

- Lorsqu’une demande se limite à un audit, à un diagnostic ou à une proposition de diff, reste en lecture seule. Si la demande prévoit une validation avant application, présente le diff et attends le feu vert.
- Pars du résultat demandé et du module concerné. Repère les symboles avec `rg -n` puis lis les blocs utiles. Relis un extrait si le fichier a changé ou si un nouveau diagnostic l’exige.
- Commence dans `client/src/ui` pour l’interface, `client/src/game` pour les règles et les bots, `server` pour le service, `shared` pour les contrats et `android` pour l’APK. Pour les tournois, pars de `TOURNOIS.md`.
- Utilise `rg` depuis la racine pour bénéficier de `.rgignore`. Si la tâche porte sur un artefact exclu, indique son chemin et limite la recherche à ce périmètre.

## Validation et livraison

- Lance d’abord les tests ciblés sur la modification. Étends la validation si le changement touche un contrat partagé, un parcours critique ou plusieurs modules. La CI reste la vérification d’ensemble.
- Restitue la commande et son résultat, le premier échec utile le cas échéant et le chemin du journal ou de l’artefact. Pour une commande très bavarde, conserve la sortie complète dans un fichier local et préserve le code de sortie. Lis seulement les extraits nécessaires au diagnostic.
- Montre les captures lorsque la modification concerne l’interface ou quand elles servent de preuve d’un diagnostic.
- Pour chaque modification demandée et validée, vérifie le changement, crée un commit et pousse-le sur GitHub en limitant le commit aux fichiers liés à la demande. Après le push, déploie le commit sur Render et vérifie la version publiée.

## Interface

Conçois les interfaces en Mobile First. Répartis les maquettes et les tests à environ 80 % sur smartphone et 20 % sur ordinateur. Privilégie le portrait et vérifie le paysage, les zones de sécurité et la hauteur utile. Les références physiques sont 1080 × 1920, 1080 × 2340 et 1080 × 2400. Utilise leur résolution CSS effective et leur DPR pour les tests. Préfère les mises en page dynamiques, les zones tactiles confortables et le défilement interne quand un encart doit grandir.

## Optimisation des interventions sur Dutch

- Limiter les modifications au périmètre explicitement demandé.
- Effectuer une recherche ciblée des composants concernés.
- Ne pas analyser l'intégralité du dépôt sans nécessité.
- Lire uniquement les fichiers et portions de code pertinents.
- Privilégier les modifications minimales.
- Réutiliser les composants et fonctions existants.
- Ne pas effectuer de refactorisation non demandée.
- Ne pas proposer ni implémenter d'améliorations supplémentaires.
- Ne pas générer de documentation supplémentaire sauf demande.
- Effectuer uniquement les tests pertinents pour les modifications.
- Ne pas lancer l'intégralité de la suite de tests pour une simple modification visuelle.
- Ne pas installer de dépendances sans nécessité.
- Ne pas utiliser de sous-agents pour les tâches simples.
- Demander validation avant d'étendre significativement le périmètre.
- Fournir un compte rendu final concis : modifications, fichiers concernés et tests effectués.
