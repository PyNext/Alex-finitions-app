# Batibot

Devis pour Alex Finitions SRL. Les factures et le suivi de chantier ne font pas partie de cette version.

## Depuis Home Assistant

Ouvrez l’application depuis la barre latérale, entrée **Batibot**. Cet accès (ingress, port 4789) n’a pas de mot de passe : le port n’est pas publié sur le réseau.

## Accès direct

Dans l’onglet **Configuration** de l’application, indiquez un mot de passe. Redirigez le port **8443 TCP** du routeur vers le Pi, puis ouvrez `https://pynext.duckdns.org:8443`.

Le certificat Let’s Encrypt est celui de DuckDNS (`/ssl`). Sans mot de passe ou sans certificat, le port 8443 ne démarre pas.

La base SQLite et le logo envoyé sont dans `/data` (`app.db` et `uploads/`). Ce dossier est conservé par les sauvegardes Home Assistant.

### Déposer un PDF fournisseur hors Peppol

**Documents Peppol → Achats → Déposer une facture hors Peppol.** Cette fonction
reste désactivée par défaut (`octopus_deposit`). N’activez-la qu’après vérification
du droit de dépôt du dossier relié, de sa boîte d’import et de ses règles
d’encodage automatique dans Octopus. Batibot ne crée aucune écriture et
n’envoie rien sur Peppol. La boîte d’import est gérée par Octopus.

Choisissez un PDF original et confirmez qu’il ne se trouve pas déjà dans
Octopus. Le fichier n’est pas conservé dans Batibot. Seule son empreinte et
l’état du dépôt restent en base pour bloquer un renvoi identique via Batibot.
En cas de réponse inconnue, vérifiez l’arrivée côté Octopus et ne relancez pas
sans cette vérification.

### Sélecteur Google Drive (facultatif)

Pour les justificatifs bancaires et les achats hors Peppol, configurez le
client OAuth Web, la clé publique du sélecteur et le numéro du projet Google
Cloud dans `drive_picker_client`, `drive_picker_public_key` et
`drive_picker_project`. Activez Google Picker et l’API Google Drive dans ce
projet. Autorisez l’origine HTTPS de Batibot dans les origines JavaScript du
client OAuth (origine seulement, sans chemin), et limitez la clé à cette origine
et aux API utilisées. N’utilisez ni secret client ni jeton dans ces options.

L’accès demandé est limité aux fichiers choisis (`drive.file`), et le jeton
reste en mémoire dans le navigateur. Le PDF choisi remplit le formulaire
existant sans envoi automatique. Le bouton Fichiers reste disponible ; sur
iPhone, ouvrez Batibot dans Safari si le conteneur Home Assistant bloque
l’ouverture de la connexion Google. Les tailles maximales restent 2 Mo
pour un justificatif bancaire et 8 Mo pour un dépôt Octopus.

### Justificatifs et lecture des factures d’achat

Dans **Chantier → Ajouter une dépense**, prends une photo ou joins les pages
depuis la galerie. **Lire la facture** traite les photos une par une dans
Batibot (français, néerlandais et anglais), sans envoyer les images à un
service de lecture. **Utiliser ces infos** place les suggestions dans le
formulaire ; seule l’action **Enregistrer** crée ou modifie la dépense.

Vérifie le fournisseur, la date, le numéro et le montant HTVA d’après
l’original. Les champs non reconnus ou contradictoires ne sont pas remplis.
La lecture ne ventile pas les lignes de la facture et ne change pas le calcul
de TVA de Batibot. Pour une facture entière, le montant proposé est le total
HTVA, pas le prix unitaire.

### Connexion Octopus (test de lecture)

Dans **Menu → Connexion Octopus**, le test ponctuel vérifie le nombre de dossiers
accessibles après autorisation sur le site d’Octopus. Il ne conserve ni mot de
passe, ni jeton, ni données du dossier. Il n’active ni la synchronisation, ni la
TVA estimée, ni les envois Peppol.

1. Pour l’add-on Home Assistant, utiliser l’accès direct HTTPS de Batibot avec
   un certificat valide et le mot de passe de l’add-on. Ne pas utiliser une
   adresse Ingress : son chemin contient une valeur susceptible de changer.
2. Configurer les options `octopus_client_id` (identifiant logiciel) et
   `octopus_redirect_uri`. Hors add-on, utiliser `OCTOPUS_CLIENT_ID` et
   `OCTOPUS_REDIRECT_URI` et servir Batibot en HTTPS. L’adresse de retour
   doit se terminer par `/connexion-octopus/retour`, sans paramètres.
3. Demander à Octopus d’enregistrer exactement cette adresse HTTPS pour
   l’identifiant logiciel, port compris si nécessaire.
4. Ouvrir la page via la même origine HTTPS et choisir **Connecter Octopus**.
   La liste des dossiers est lue uniquement pour compter les dossiers accessibles.

Le formulaire **Tester la lecture Peppol** n’exige pas l’enregistrement OAuth
chez Octopus. Il utilise l’adresse HTTPS configurée pour accéder à Batibot,
puis liste les fichiers Peppol modifiés récemment si un seul dossier est
accessible. Tu peux choisir un seul fichier pour voir un aperçu de facture UBL
(dans la limite de 2 Mio). Le jeton du dossier et la liste restent seulement en
mémoire le temps du choix : cinq minutes au maximum, ou jusqu’à l’ouverture du
fichier. Ni mot de passe, ni facture, ni aperçu ne sont enregistrés.

### Octopus : suivi des achats Peppol

Dans **Settings → Apps → Batibot → Configuration**, activer `octopus_sync`
et saisir `octopus_sync_user` et `octopus_sync_password` dans les options
réservées aux administrateurs Home Assistant. Garder la configuration Octopus
existante et vérifier le numéro de TVA de l’entreprise dans Batibot. Utiliser
si possible un compte dédié aux droits minimaux. Ces options restent sur
l’instance Home Assistant, hors navigateur, et peuvent être incluses dans ses
sauvegardes : protéger les accès administrateurs et les sauvegardes. Ne jamais
saisir ces valeurs dans le code ou les envoyer par chat.

Après redémarrage, Batibot interroge le dossier unique accessible en lecture
seule, puis recommence environ toutes les 15 minutes. Le premier relevé
demande les fichiers modifiés depuis le début du trimestre en cours. Seuls
les UBL qui identifient l’entreprise comme destinataire et dont les totaux EUR
sont cohérents entrent dans le relevé. Les autres fichiers sont signalés sans
gonfler les totaux. Les documents déjà traités et les factures identiques ne
sont pas recomptés. Les métadonnées sont enregistrées localement, pas le fichier original.
La liste des achats est en lecture seule et ne demande aucune validation. Une note de crédit conforme réduit le
total d’achats selon sa propre date d’émission.

Ce relevé ne remplace ni les mouvements bancaires ni la déclaration de TVA
et n’écrit rien dans Octopus. Désactiver `octopus_sync` et redémarrer pour
arrêter les lectures sans supprimer les documents déjà repris.

**Banque → Justificatifs bancaires** compare les mouvements aux factures
Peppol déjà lues et aux écritures des journaux d’achats Octopus (type A),
y compris les pièces encodées à la main ou issues d’un PDF déjà traité.
Un PDF encore en attente dans la boîte d’import reste invisible. La lecture
est en lecture seule et réutilise `octopus_sync`, `octopus_sync_user` et
`octopus_sync_password`. Aucune option supplémentaire n’est à configurer.

#### Mise à jour à l’arrivée d’un e-mail

Ajouter l’intégration IMAP de Home Assistant (Settings → Devices & services).
Pour Gmail, utiliser le mot de passe d’application Google de la boîte
professionnelle, pas le mot de passe du compte. Configurer le serveur
`imap.gmail.com` (993, TLS activé), dossier INBOX, et limiter la recherche à
`FROM "noreply@octopus.be" SUBJECT "nouveau document peppol"`. Laisser
le mode IMAP-Push activé ; ne pas inclure le corps ni les en-têtes.
Puis renseigner cette adresse dans l’option `octopus_mailbox` de Batibot et
redémarrer. Batibot ne se connecte jamais à la boîte e-mail : il écoute le
signal publié par Home Assistant, ignore les messages initiaux et ne conserve
ni contenu, ni URL ni pièce jointe. Les identifiants Octopus restent séparés.

À la première notification réelle, vérifier dans Achats Peppol la date du
dernier signal, l’heure de synchronisation et la présence de la facture une
seule fois. Le signal est regroupé pendant 20 secondes, puis Batibot
interroge uniquement son API Octopus habituelle. Si le mail est retardé
ou absent, une lecture de secours est prévue toutes les heures. Si la boîte
n’est pas renseignée, la lecture périodique reste à 15 minutes.

### Dossier Drive dédié pour l’app iPhone

Facultatif. Le bouton ouvre le dossier directement dans Batibot quand
`drive_import_folder` (ID du dossier) et `drive_import_credentials` sont
renseignés. Sans ces deux réglages, le sélecteur Google habituel reste disponible
dans les navigateurs compatibles.

Dans le projet Google Cloud, activer Google Drive API et créer un compte de
service dédié **sans rôle IAM ni délégation**. Partager uniquement le dossier
d’import avec l’adresse de ce compte, en **Lecteur**. Ne pas partager le Drive
entier ni aucun autre dossier avec ce compte. Générer sa clé JSON et la coller
uniquement dans le champ masqué `drive_import_credentials` de la configuration
privée de Batibot. Ne jamais l’envoyer par e-mail ou chat. Les sauvegardes Home
Assistant qui incluent la configuration peuvent contenir cette clé : sécuriser
les sauvegardes, et révoquer la clé si elle est exposée. Redémarrer seulement
Batibot après avoir enregistré la configuration.

Batibot lit seulement les fichiers CSV/PDF situés directement dans le dossier
configuré, sans importer ni déposer avant la validation du formulaire existant.

## Agenda : partager ses disponibilités (optionnel)

Renseigner `agenda_share_url` avec l’origine HTTPS de Batibot accessible
depuis l’extérieur, port compris si nécessaire. Ne pas utiliser une URL
Ingress de Home Assistant, ni ajouter de chemin. Dans **Agenda → Partager
mes disponibilités**, créer et copier un lien valable 30 jours. Toute
personne qui détient le lien peut lire les disponibilités : ne le partager
qu’avec les destinataires voulus. Le lien peut être désactivé à tout moment.
La page s’ouvre sur le mois, avec la possibilité de basculer en semaine. Elle affiche les 90 prochains jours, par matin (8 h–12 h) et après-midi
(12 h–18 h), heure de Bruxelles. Les créneaux provisoires et confirmés
sont occupés. Aucun rendez-vous ne peut être demandé ou réservé.

Pour tenir compte des agendas Google, activer **Google Calendar API** dans
Google Cloud et créer un client OAuth de type **Application Web**. Enregistrer
comme URI de redirection exacte l’origine HTTPS suivie de
`/agenda/partage/google/retour`. Renseigner `google_agenda_client` et le
champ privé `google_agenda_secret` dans la configuration de l’add-on.
Un seul client OAuth et un seul secret servent aux deux connexions.
`google_agenda_calendar` et `google_agenda_calendar_pro` valent `primary`
pour l’agenda principal de chaque compte. Pour un agenda secondaire, indiquer
son ID dans le champ du compte concerné.

Ouvrir Batibot en HTTPS, puis **Agenda → Partager mes disponibilités**.
Dans **Agenda Privé**, connecter son adresse personnelle. Dans **Agenda Pro**,
connecter son adresse de travail. En mode Google OAuth « Test », ajouter
les deux adresses à **Audience → Utilisateurs test** si les deux comptes
doivent se connecter. Une ancienne connexion 1.8.77 est conservée pour
les disponibilités sous **Privé** jusqu’à sa réautorisation ou sa déconnexion.

Les scopes `calendar.events.readonly` et `calendar.events.freebusy` permettent
de lire les titres et les horaires uniquement dans l’interface authentifiée,
et de calculer les créneaux occupés des deux comptes pour le lien client.
La page client n’interroge jamais les titres ou les détails. Aucun rendez-vous
Google n’est ajouté, déplacé ou modifié. En mode OAuth « Test », Google peut
faire expirer l’accès après sept jours ; les créneaux non vérifiés ne sont pas
affichés comme libres. Pour retirer l’autorisation côté Google, utiliser la page
des connexions tierces du compte concerné. Dans Batibot, déconnecter un compte
efface son accès local et révoque le lien client, sans déconnecter l’autre compte.
Ne jamais partager le secret OAuth dans un chat.

L’adresse sous chaque bouton est confirmée par Google à la connexion
(autorisations OAuth `openid email`). Si l’adresse n’était pas autorisée
auparavant, reconnecter le compte sans modifier l’ID client ni le secret.
L’adresse est chiffrée avec la connexion et n’est jamais incluse dans le lien client.

Dans chaque compte connecté, le bouton **Choisir les agendas** permet de
cocher les calendriers voulus (par exemple Famille) ou de tout inclure.
Les calendriers nouveaux ne sont pas ajoutés sans validation de la sélection.
L’autorisation `calendar.calendarlist.readonly` peut nécessiter de reconnecter
les comptes déjà liés. Ces réglages filtrent l’agenda interne et les plages
occupées du lien client. Aucun nom de calendrier ni de rendez-vous n’est
partagé avec les clients.

### Demandes de réservation de journées

Dans **Agenda → Partager mes disponibilités**, activer **Autoriser les demandes client** sur le lien en cours. L’option est désactivée initialement. Une demande n’est ni une réservation automatique, ni un paiement. À partir de demain, le client peut demander une journée de 9 h à 17 h ou une demi-journée de 9 h à 13 h ou de 13 h à 17 h, du lundi au vendredi hors jours fériés. Seules les plages libres et vérifiables sont proposées.

Les demandes sont privées et apparaissent dans **À faire** et **Agenda → Demandes de réservation**. La base pour une personne est 400 € HTVA par journée, 320 € HTVA par demi-journée et 30 € HTVA de déplacement jusqu’à 20 km à l’aller par la route depuis Les Bons Villers. Le trajet, le matériel et la TVA ne sont pas calculés automatiquement. Communiquer le total au client (TTC pour un particulier) et recueillir son accord avant de cliquer **Bloquer la journée**. Batibot revérifie alors le planning et les agendas Google retenus. Ce créneau est enregistré uniquement dans Batibot et apparaît sur le lien public sans coordonnées ni intitulé client. À la réception d’une demande, Batibot crée ou réutilise la fiche client selon l’e-mail, sans écraser une fiche existante ni traiter l’adresse du chantier comme adresse de facturation. Si des fiches préexistaient en double avec le même e-mail, la demande n’est pas reliée automatiquement. La fiche reste disponible même si la demande est retirée ou le créneau annulé. Elle ne sert pas à la publicité.

Après validation, **Annuler et prévenir par e-mail** libère le créneau et utilise le compte configuré dans Réglages → E-mail. Le texte est consultable avant l’action. En cas de rejet confirmé, le propriétaire peut réessayer depuis la demande annulée. Si l’envoi est incertain, il faut vérifier avant de recontacter le client. Retirer une demande non confirmée n’envoie pas de mail et n’efface pas la fiche client.
