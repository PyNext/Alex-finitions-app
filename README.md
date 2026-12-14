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

La version de cette branche est **1.8.1** (`slug: alex_finitions`).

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

## Suivi des chantiers (1.8.0, branche `suivi-chantiers`)

### Tester avec une base isolée

```sh
git clone --branch suivi-chantiers --single-branch https://github.com/PyNext/Alex-finitions-app.git batibot-chantier-test
cd batibot-chantier-test/alex_finitions
npm ci
npm test
DATA_DIR="$(mktemp -d)" INGRESS_MODE=1 HOST=127.0.0.1 PORT=8085 npm start
```

1. Sur `http://127.0.0.1:8085`, crée un client fictif avec son adresse de facturation. Ouvre **Menu → Chantiers** (sur ordinateur : barre latérale), puis **Nouveau chantier**. Choisis cette fiche. Tu peux sélectionner l’un de ses devis ou laisser **Sans devis**. Tu peux aussi partir du devis enregistré ou de la fiche du client.
2. Sur le chantier, déplie **Configurer le pointage Home Assistant**. Copie son chemin et son en-tête Authorization. Dans un terminal, avec un chantier fictif seulement, envoie des événements datés en remplaçant le chemin et la clé. Cet exemple fait une journée de 8 h avec 30 min de pause :

   ```sh
   URL='http://127.0.0.1:8085/api/chantiers/1/presence'
   read -rs -p 'Coller l’en-tête complet (Bearer …) : ' AUTH; printf '\n'
   for point in 'enter 08:00' 'leave 12:00' 'enter 12:30' 'leave 16:00'; do
     event=${point% *}
     hour=${point#* }
     curl --fail-with-body -sS -X POST "$URL" \
       -H "Authorization: $AUTH" -H 'Content-Type: application/json' \
       -d "{\"zone\":\"Chantier test\",\"event\":\"$event\",\"at\":\"2025-11-18T$hour:00+01:00\"}"
     printf '\n'
   done
   unset AUTH
   ```

   Utilise le nom de zone choisi à la création. Résultat : une seule ligne au 18/11/2025, 08:00–16:00, pause 30 min, 2 personnes et 720 € HTVA de main-d’œuvre. Recharge la fiche pour voir les nouvelles lignes d’heures ; le récapitulatif lui s’actualise automatiquement toutes les 15 secondes sur la fiche ouverte. Renvoyer le même événement avec le même `at` ne le compte pas deux fois.
3. Ouvre la date dans **Heures** et mets 3 personnes, une note et 45 min de pause. La main-d’œuvre devient 1 080 € HTVA : la pause ne réduit pas les heures. Un pointage ultérieur continue à alimenter les champs horaires non corrigés.
4. Ajoute une dépense **Stock Alexandre**, quantité 2, montant HTVA de la ligne 100 €, avec une source de prix de test. Vérifie le fournisseur automatique, la TVA indicative de 21 €, la marge de 15 € et le total HTVA de 1 195 €. Pour un achat avec facture, saisis le fournisseur, le n° de facture et les autres références disponibles.
5. Le chantier ne crée ni facture ni numéro de facture. L’import du Google Sheet et la recherche automatique des prix ne font pas partie de cette version. Pour le stock, reporte le prix HTVA choisi dans le haut de la fourchette et note la source.

### Brancher Home Assistant après le test

Garde l’automatisation Google Sheets tant que les pointages Batibot n’ont pas été vérifiés. Utilise l’adresse **HTTPS directe déjà configurée** pour Batibot (pas l’URL Ingress de la barre latérale), et le chemin affiché sur le chantier. Rien à ouvrir de plus sur le routeur. Vérifie que le Raspberry Pi peut joindre cette adresse et que le certificat est valide ; ne désactive pas la vérification TLS.

Dans `secrets.yaml`, garde l’URL et la clé hors du code de l’automatisation :

```yaml
batibot_chantier_url: "https://ADRESSE-DE-BATIBOT:8443/api/chantiers/1/presence"
batibot_chantier_auth: "Bearer COLLER-LA-CLE-AFFICHEE"
```

Dans la section `rest_command:` de `configuration.yaml` (fusionne avec la section existante, s’il y en a une) :

```yaml
rest_command:
  batibot_pointage_chantier:
    url: !secret batibot_chantier_url
    method: POST
    headers:
      authorization: !secret batibot_chantier_auth
    content_type: "application/json"
    verify_ssl: true
    payload: "{{ {'zone': zone, 'event': event, 'at': at} | to_json }}"
```

Recharge les commandes REST ou redémarre Home Assistant après validation de la configuration. Dans l’éditeur YAML d’une nouvelle automatisation, remplace `person.pynext` et `zone.chantier_test` par tes entités, et le nom de zone dans `data` par celui saisi dans Batibot :

```yaml
alias: "Batibot - Pointage chantier test"
triggers:
  - trigger: zone
    entity_id: person.pynext
    zone: zone.chantier_test
    event: enter
    id: enter
  - trigger: zone
    entity_id: person.pynext
    zone: zone.chantier_test
    event: leave
    id: leave
actions:
  - action: rest_command.batibot_pointage_chantier
    data:
      zone: "Chantier test"
      event: "{{ trigger.id }}"
      at: "{{ trigger.to_state.last_updated.isoformat() }}"
mode: queued
```

Un chantier de plus : duplique la commande REST, ses deux secrets et l’automatisation, avec un nom de commande distinct et la nouvelle zone. `at` peut être omis (heure de réception), mais garde-le pour pouvoir renvoyer **le même** horodatage après un échec. La clé ne donne accès qu’au pointage du chantier associé. L’envoi n’inclut ni coordonnées GPS ni identifiant du téléphone. Les heures suivent le fuseau de Bruxelles. Si la dernière entrée de la veille est encore ouverte et que le premier événement du lendemain est une sortie, cette sortie clôt la présence de la veille. La durée reste sur la date d’arrivée, sans doublon. Une sortie seule sans entrée à relier n’ajoute aucune heure. Pour corriger une présence qui traverse minuit, coche « Le départ est le lendemain » dans la journée d’arrivée.

Références : [RESTful Command](https://www.home-assistant.io/integrations/rest_command/) et [déclencheur Zone](https://www.home-assistant.io/docs/automation/trigger/#zone-trigger).

### Zones automatiques dès le devis (1.8.1)

Ce mode est facultatif. Il ne modifie pas les zones créées à la main ni les
automatisations Google Sheets. La configuration du webhook manuel ci-dessus reste
valable si le pointage automatique n’est pas utilisé.

Depuis la version 1.8.93, la même configuration Home Assistant permet le
pointage automatique sans devis. À la création du chantier, choisis une adresse
avec numéro ou confirme le repère sur la carte. Une adresse client déjà
confirmée est reprise si elle correspond à celle du chantier. Pour un chantier
existant sans devis, ouvre **Heures → Activer le pointage GPS** et confirme son
emplacement. Les heures existantes sont conservées et les passages antérieurs
à la synchronisation ne sont pas reconstitués. Si un autre chantier pointe déjà
au même emplacement, Batibot laisse le pointage du nouveau chantier désactivé.

1. Dans la **Configuration** de l’app Batibot dans Home Assistant, renseigne
   `pointage_entite` avec un `person.…` ou un `device_tracker.…` dont la position
   est réellement mise à jour par ton téléphone. En laissant le champ vide,
   aucun pointage automatique par devis ne démarre. Redémarre l’app après ce choix.
2. Sur un client fictif, sélectionne une adresse de facturation **avec numéro**
   dans les suggestions. Le devis la reprend comme adresse du chantier par défaut.
   Si le chantier est ailleurs, coche **Adresse de chantier différente** et choisis
   l’adresse exacte lors du devis. **Choisir sur la carte** permet de déplacer ou
   poser le repère sans saisir de coordonnées. Aucun appel de géocodage en arrière-plan, ni création de zone
   sur une adresse approximative.
3. Enregistre le premier **brouillon**. Un chantier lié est créé et l’app programme
   une zone passive de 80 m entourant l’adresse. Ouvre **Voir le chantier** et
   vérifie que le pointage est indiqué comme automatique et que la zone Batibot
   apparaît dans HA. Aucune automatisation par chantier ni ouverture de port
   supplémentaire : Batibot demande les événements au Supervisor local.
4. Teste une entrée et une sortie **après** synchronisation sur un emplacement
   fictif. Vérifie la date, les heures et la pause dans **Chantiers → Heures**.
   Les événements manqués quand le lien avec HA est indisponible ne sont pas
   reconstitués. L’arrivée déjà passée au moment de créer la zone ne l’est pas non
   plus ; saisis-la à la main si nécessaire.
5. Pour annuler, mets le devis en **Refusé**. Après validation d’une facture
   liée, le suivi s’arrête aussi. Une facture encore en brouillon ne ferme rien.
   Vérifie que seule la zone Batibot est retirée et que les heures et dépenses
   sont conservées. Si une zone gérée a entre-temps été renommée dans HA, Batibot
   n’efface rien et affiche une synchronisation à vérifier.
6. Si un autre devis utilise exactement le même point GPS et que son chantier
   pointe déjà, aucun deuxième chantier automatique n’est créé sur ce point.
   Une adresse modifiée sans emplacement confirmé laisse le pointage en pause.

L’app utilise le [proxy interne du Supervisor](https://contributors.home-assistant.io/apps/guides/communication/#home-assistant-core),
une permission d’administration requise par l’API de gestion des zones. Le code
n’utilise cette permission que pour les zones Batibot, leurs abonnements de présence
et la vérification d’entités de zone. Il ne conserve ni coordonnées du téléphone,
ni états Home Assistant complets dans la base. Il ne crée ni facture ni numéro de
facture à partir des passages.
