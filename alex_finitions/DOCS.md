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
