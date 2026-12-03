# Alex Finitions

Dépôt d’applications Home Assistant pour **Alex Finitions** (devis : clients, articles, PDF).

## Ajouter le dépôt

1. Ouvrez Home Assistant.
2. Allez dans **Paramètres > Apps > Boutique**.
3. Cliquez sur **⋮** (en haut à droite), puis **Dépôts**.
4. Ajoutez l’URL :

   `https://github.com/PyNext/Alex-finitions-app`

5. L’application **Alex Finitions** apparaît dans la boutique. Installez-la, puis ouvrez-la depuis la barre latérale (**Devis**).

Home Assistant construit l’image localement à partir du `Dockerfile` de l’add-on.

## Mettre à jour

Augmentez `version` dans `alex_finitions/config.yaml`, puis poussez sur `main`. Dans la boutique, mettez à jour l’application.

La version actuelle est **1.2.0** (`slug: alex_finitions`).
