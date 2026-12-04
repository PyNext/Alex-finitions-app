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

La version actuelle est **1.5.0** (`slug: alex_finitions`).

## Accès direct

L’accès depuis la barre latérale de Home Assistant ne change pas.

Pour ouvrir Batibot depuis l’écran d’accueil du téléphone :

1. Dans l’onglet **Configuration** de l’application, renseignez le mot de passe.
2. Sur le routeur, redirigez le port **8443 TCP** vers le Pi.
3. Dans Safari, ouvrez `https://pynext.duckdns.org:8443`.
4. **Partager**, puis **Sur l’écran d’accueil**.

Sans mot de passe, ou sans le certificat DuckDNS (`/ssl/fullchain.pem` et `/ssl/privkey.pem`), le port 8443 ne démarre pas. Le port 4789 reste réservé à Home Assistant.

## Tester la facturation hors production

Ne pas ajouter cette branche au Home Assistant de production. Pour tester avec **Node.js 22.13+**, dans un nouveau dossier :

```bash
git clone --branch facturation --single-branch https://github.com/PyNext/Alex-finitions-app.git batibot-test
cd batibot-test/alex_finitions
npm ci
npm test
DATA_DIR="$(mktemp -d)" INGRESS_MODE=1 HOST=127.0.0.1 PORT=8085 npm start
```

Ouvrez **http://127.0.0.1:8085** sur l’ordinateur qui exécute la commande. La base temporaire est séparée de Home Assistant. Avant toute future mise en production, sauvegardez les données de l’app. N’utilisez pas les factures de test en comptabilité.

1. Créez un client fictif et un devis avec un titre, un sous-titre, du texte et deux postes (TVA 6 % et 21 %). Enregistrez-le d’abord en « Envoyé » sans transmettre d’e-mail et vérifiez que le bouton de facturation n’apparaît pas.
2. Passez le devis en « Accepté », enregistrez et cliquez sur « Comptabiliser pour la facturation ». Vérifiez la reprise du chantier et des lignes, l’échéance à 15 jours et l’absence de numéro.
3. Modifiez une ligne et l’échéance, puis validez. Vérifiez le numéro définitif, les totaux et le PDF. Revenez au devis : le lien remplace le bouton de création.
4. Cliquez sur « Marquer comme payée » avec une date, puis vérifiez le statut dans **Menu → Factures**.

Le PDF n’est pas une facture électronique structurée. Pour une facture belge B2B qui entre dans le périmètre obligatoire, utilisez un canal conforme (p. ex. Peppol) et évitez d’émettre deux factures pour la même opération. La numérotation annuelle de Batibot ne reprend pas les compteurs d’autres logiciels.

### Tester les options de devis sur ordinateur (1.7.0)

Lancer la branche `options-devis-desktop` sur un ordinateur avec Node.js 22 et une base SQLite temporaire. Ne pas utiliser le dossier `/data` de l'installation Home Assistant.

```sh
git clone --branch options-devis-desktop https://github.com/PyNext/Alex-finitions-app.git
cd Alex-finitions-app/alex_finitions
npm ci
npm test
DATA_DIR="$(mktemp -d)" INGRESS_MODE=1 HOST=127.0.0.1 PORT=8085 npm start
```

1. Ouvrir `http://127.0.0.1:8085` dans un navigateur d’au moins 1 000 px de large et créer un client fictif.
2. Dans **Nouveau devis → Informations**, choisir ce client. Dans **Encodage**, créer deux postes : peinture à 250 € HTVA et chape à 100 € HTVA, tous deux à 6 %.
3. Sur la ligne Chape, ouvrir **⋯ → Mettre en option**. L’encodage doit afficher son montant entre parenthèses. **Totaux** doit afficher 265 € TVAC pour le devis et 106 € TVAC d’options séparément.
4. Cliquer sur **Visualisation** pour enregistrer le devis et afficher son PDF, sans envoyer d’e-mail. Le PDF garde le poste optionnel visible, avec un total des options à part.
5. Pour inclure une option acceptée, choisir **⋯ → Retirer de l’option**, puis enregistrer **avant** de comptabiliser le devis accepté. Un poste toujours en option ne passe pas dans le brouillon de facture.
6. Sur téléphone, le menu d’option et les onglets ne sont pas proposés. Un devis enregistré garde ses options, même si on le modifie ensuite sur téléphone.

Le devis PDF utilise la présentation Batibot : coordonnées en tête, détail des
postes, ventilation de la TVA à gauche et total à payer à droite. Les options
restent visibles sans entrer dans le total, puis viennent les conditions de
paiement, l’acompte et le cadre de signature. L’aperçu, le téléchargement et
l’envoi utilisent le même PDF. Le modèle de facture est inchangé.

### Tester l’interface mobile (1.7.1)

Sur un téléphone, les mêmes onglets de devis sont maintenant disponibles.
**Encodage → ⋯** permet de mettre un poste en option ou de le réintégrer au devis.
Vérifier le total et les options dans **Totaux** et toucher **Visualisation →
Ouvrir le PDF en plein écran** pour lire toutes les pages. Dans les listes
**Devis** et **Factures**, on peut combiner une recherche et un statut.
L’interface ordinateur et les données de l’application ne sont pas modifiées.

En 1.7.2, la liste des devis sur téléphone est plus compacte : numéro,
date, client, montant et statut sont visibles en deux lignes. Le PDF
est accessible dans le menu **⋯**. La liste sur ordinateur ne change pas.

En 1.7.3, Batibot affiche une courte animation à la première ouverture
sur un écran mobile. Elle ne se rejoue pas en naviguant dans le même onglet
et respecte le réglage de réduction des animations de l’appareil.

En 1.7.4, la liste Clients du téléphone affiche les initiales, le type et la
commune si elle figure dans l’adresse. La recherche fonctionne par nom,
commune et numéro de TVA. Un client sans type explicite est classé
automatiquement selon la présence d’un numéro de TVA ; ce choix peut être
corrigé dans sa fiche mobile. Les anciennes fiches ne sont pas réécrites.
Le menu mobile regroupe les raccourcis existants sous Documents et argent,
Matériel et Compte, avec une recherche locale.

L’accueil mobile reprend les lignes du plan d’ouverture et affiche les
indicateurs réels du tableau de bord. Une photo peut être ajoutée depuis
l’avatar ; sans photo, les initiales de la société s’affichent. Cette photo
est séparée du logo utilisé dans les PDF.

Les écrans mobiles utilisent [Montserrat](https://github.com/JulietaUla/Montserrat),
fourni localement depuis le paquet Fontsource Variable 5.3.0. La licence
accompagne les fichiers dans `public/fonts/Montserrat-OFL.txt`. Les PDF
conservent leurs propres polices et leur mise en page.

En 1.7.5, le lettrage Batibot de l’écran d’accueil iOS est réutilisé dans
l’en-tête, la connexion et l’animation. Montserrat reste la police de
l’interface mobile. Le profil de l’accueil laisse un peu plus d’espace
sous la barre d’état du téléphone.
