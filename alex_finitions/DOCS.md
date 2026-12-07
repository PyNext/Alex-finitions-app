# Batibot

Devis pour Alex Finitions SRL. Les factures et le suivi de chantier ne font pas partie de cette version.

## Depuis Home Assistant

Ouvrez l’application depuis la barre latérale, entrée **Batibot**. Cet accès (ingress, port 4789) n’a pas de mot de passe : le port n’est pas publié sur le réseau.

## Accès direct

Dans l’onglet **Configuration** de l’application, indiquez un mot de passe. Redirigez le port **8443 TCP** du routeur vers le Pi, puis ouvrez `https://pynext.duckdns.org:8443`.

Le certificat Let’s Encrypt est celui de DuckDNS (`/ssl`). Sans mot de passe ou sans certificat, le port 8443 ne démarre pas.

La base SQLite et le logo envoyé sont dans `/data` (`app.db` et `uploads/`). Ce dossier est conservé par les sauvegardes Home Assistant.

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
