# Batibot

Devis pour Alex Finitions SRL. Les factures et le suivi de chantier ne font pas partie de cette version.

## Depuis Home Assistant

Ouvrez l’application depuis la barre latérale, entrée **Batibot**. Cet accès (ingress, port 4789) n’a pas de mot de passe : le port n’est pas publié sur le réseau.

## Accès direct

Dans l’onglet **Configuration** de l’application, indiquez un mot de passe. Redirigez le port **8443 TCP** du routeur vers le Pi, puis ouvrez `https://pynext.duckdns.org:8443`.

Le certificat Let’s Encrypt est celui de DuckDNS (`/ssl`). Sans mot de passe ou sans certificat, le port 8443 ne démarre pas.

La base SQLite et le logo envoyé sont dans `/data` (`app.db` et `uploads/`). Ce dossier est conservé par les sauvegardes Home Assistant.
