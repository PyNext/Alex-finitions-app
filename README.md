# Batibot

Dépôt d’applications Home Assistant pour **Batibot** (devis Alex Finitions : clients, articles, PDF).

## Ajouter le dépôt

1. Ouvrez Home Assistant.
2. Allez dans **Paramètres > Apps > Boutique**.
3. Cliquez sur **⋮** (en haut à droite), puis **Dépôts**.
4. Ajoutez l’URL :

   `https://github.com/PyNext/Alex-finitions-app`

5. L’application **Batibot** apparaît dans la boutique. Installez-la, puis ouvrez-la depuis la barre latérale (**Batibot**).

Home Assistant construit l’image localement à partir du `Dockerfile` de l’add-on.

## Mettre à jour

Augmentez `version` dans `alex_finitions/config.yaml`, puis poussez sur `main`. Dans la boutique, mettez à jour l’application.

La version actuelle est **1.4.2** (`slug: alex_finitions`).

## Accès direct

L’accès depuis la barre latérale de Home Assistant ne change pas.

Pour ouvrir Batibot depuis l’écran d’accueil du téléphone :

1. Dans l’onglet **Configuration** de l’application, renseignez le mot de passe.
2. Sur le routeur, redirigez le port **8443 TCP** vers le Pi.
3. Dans Safari, ouvrez `https://pynext.duckdns.org:8443`.
4. **Partager**, puis **Sur l’écran d’accueil**.

Sans mot de passe, ou sans le certificat DuckDNS (`/ssl/fullchain.pem` et `/ssl/privkey.pem`), le port 8443 ne démarre pas. Le port 4789 reste réservé à Home Assistant.
