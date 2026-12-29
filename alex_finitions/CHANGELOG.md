## 1.8.100

- Justificatifs bancaires : rapproche aussi les débits avec les achats et notes de crédit déjà encodés dans les journaux d’achats Octopus, y compris hors Peppol. Une facture Peppol et son écriture restent un seul document.

## 1.8.99

- Simplifie la barre de l’agenda : retire Aujourd’hui et aligne les boutons Partager et Demandes avec Mois / Semaine.

## 1.8.98

- Réorganise les réglages de partage en trois cartes compactes : lien client, réservations et Google Agenda.

## 1.8.97

- Permet de saisir une quantité par article et conserve le reste pour un autre chantier.

- Affiche une pastille rouge à côté de la référence des chantiers qui ont des achats Peppol à rattacher.

## 1.8.96

- Affiche les achats Peppol proposés directement dans le chantier correspondant.
- Présélectionne les articles et met à jour le total HTVA avant validation, sans modifier la facture d’origine.

## 1.8.95

- Agenda client : logo Alex Finitions crème sur fond transparent, centré en haut.
- Aperçu « Voir comme le client » : flèche de retour seule, en haut à gauche.

## 1.8.94

- Répartit une facture fournisseur Peppol entre chantiers par articles ou par montant HTVA, sans toucher à l’original.
- Affiche chaque part et le reste disponible, et empêche le double rattachement.

## 1.8.93

- Chantiers : une adresse confirmée active le pointage Home Assistant même sans devis.
- Chantiers existants : activation depuis la section Heures, sans recréer la fiche ni effacer les heures.

## 1.8.88

- Agenda client : un appui sur le jour ouvre le formulaire et le choix des plages encore libres.
- La flèche de retour conserve la date et la vue Mois ou Semaine.

## 1.8.87

- Agenda : une demande de réservation crée ou réutilise la fiche client en préservant ses coordonnées.
- Annulation : libère le créneau et permet de prévenir par e-mail, avec suivi du statut d’envoi.

## 1.8.86

- Agenda client : demandes de journée ou demi-journée sur les créneaux libres, à activer depuis le partage.
- Batibot : demandes privées dans À faire, validation manuelle avec vérification Google et planning, sans e-mail ni paiement automatique.

## 1.8.85

- Agenda Google : la vue client demande uniquement la période affichée. Le diagnostic privé vérifie les six mois par tranches courtes, sans modifier les connexions.

## 1.8.84

- Agenda client : six mois glissants de disponibilités, avec la même période dans le diagnostic Google. La durée de validité du lien ne change pas.
- Agenda et aperçu client : la grille suit le doigt pendant le glissement horizontal. Un petit geste revient en place, le défilement vertical et les flèches restent disponibles.

## 1.8.83

- Agenda client : vue Mois avec cases arrondies entièrement colorées, légende et sélecteur Mois/Semaine sur la même ligne que le titre.
- Agenda client : les samedis et dimanches sont indiqués comme fermés sur les vues Mois et Semaine, sans modifier l’agenda interne.

## 1.8.82

- Agenda : retour vers les réglages depuis l’aperçu privé du lien client.
- Agenda : diagnostic privé de la lecture des calendriers sélectionnés, pour identifier la source derrière « À vérifier ».

## 1.8.81

- Agenda : sélection des calendriers Google pour les comptes Privé et Pro, avec choix individuel ou « Tout inclure ». La vue client n’affiche que les plages occupées, sans noms.
- Lien client : la vue Semaine affiche les heures verticalement et la durée exacte des créneaux occupés, sans nom ni détail de rendez-vous. La vue Mois reste synthétique.
- Agenda : identification des jours fériés légaux belges. La vue client les indique comme Férié plutôt que Libre. Les jours de fermeture propres à l’entreprise ne sont pas ajoutés automatiquement.
- Agenda et lien de disponibilités : balayer le calendrier vers la gauche ou la droite pour changer de mois ou de semaine. Les flèches restent disponibles.

## 1.8.80

- Agenda : précise l’étape qui bloque une connexion Google. Conserve les disponibilités si la lecture des titres n’est pas encore autorisée. Un agenda Google configuré mais non connecté n’est pas affiché comme entièrement libre.

## 1.8.79

- Agenda : affiche l’adresse Google vérifiée sous les connexions Privé et Pro, uniquement dans les réglages Batibot.

## 1.8.78

- Agenda : connexions Google Privé et Pro. Les titres sont visibles dans l’agenda authentifié, en lecture seule. La page client cumule les plages occupées sans recevoir de titres ni de détails.

## 1.8.77

- Agenda : lien client non répertorié, révocable et valable 30 jours. Vues Mois et Semaine, sans réservation, proposition ni détail privé.
- Connexion optionnelle à Google Agenda pour bloquer les plages occupées, en lecture seule et sans noms ni détails.

## 1.8.76

- Agenda : vues Mois et Semaine, week-ends ombrés, chantiers sur plusieurs jours et accès direct aux créneaux. La planification par demi-journée et les créneaux existants sont conservés.

## 1.8.75

- Ajoute « Relancer » aux factures en retard avec un solde à payer. Le brouillon reprend le solde restant et la communication de paiement. Aucun envoi automatique.

## 1.8.74

- Place la roue de réglages sans cadre à côté des titres Devis et Factures.
- Supprime le raccourci de rapprochement en double sur l’accueil. Les paiements restent visibles dans « À faire ».

## 1.8.73

- Ajoute un essai de signature sur un devis fictif avec aperçu PDF et conditions générales.
- Ajoute « À faire » pour les rapprochements, les propositions de chantier et le rappel d’acompte fictif. Aucun envoi automatique.
- Permet de proposer une durée de chantier depuis le devis et de l’appliquer dans l’agenda.

## 1.8.72
- Agenda des chantiers : vue semaine, demi-journées, créneaux provisoires ou confirmés, et signalement des chevauchements.
- Réglages : accès distincts au profil, à l’e-mail, aux devis, aux factures et à la connexion comptable Octopus.
- Devis : importer un PDF de conditions générales ou coller le texte. L’annexe PDF est jointe aux e-mails envoyés depuis Batibot.
- Factures : raccourci vers le délai de paiement des nouvelles factures. Le bouton Mise en page reste inactif pour les devis et les factures.

## 1.8.70
- Menu sur mobile : lignes et espaces resserrés pour dégager le bouton Déconnexion au-dessus de la barre.

## 1.8.69
- Menu sur mobile : la barre du bas et le bouton + restent accessibles, comme sur les autres pages.

## 1.8.68
- Documents Octopus : les journaux et les documents Peppol sont réunis, sans doubler les correspondances certaines. Liste distincte des fichiers signalés à l’import Octopus quand elle est accessible.
- Banque : les pastilles du suivi bancaire sont à gauche des flèches et centrées en hauteur.

## 1.8.67
- Menu : les paiements à rapprocher n’affichent plus de pastille sur Factures. La pastille reste sur Banque et le raccourci de l’accueil.
- Banque : choix de fichier regroupés, trois textes explicatifs retirés et suivi bancaire en lignes cliquables.
- Menu Documents Octopus : lecture des journaux d’achats et de ventes hors Peppol, onglet Peppol et accès aux autres fichiers dans le portail.

## 1.8.66
- Heures chantier : provenance et notes retirées de la liste sans effacer les données. Les réglages −/+ et le nombre de personnes sont centrés en hauteur sur chaque journée.
- Paiements à rapprocher : touche le mouvement à gauche pour l’ouvrir, ou utilise le bouton Ventes Octopus à droite.
- Les pastilles rouges de notification sont placées dans le coin supérieur droit, à l’écart du texte.
- Le raccourci des paiements à rapprocher est retiré de Factures ; il reste sur l’accueil et dans Banque.

## 1.8.65
- Fiche client plus compacte : coordonnées en premier, réglages TVA repliables, adresse plus courte et liens de navigation allégés.
- Dépenses chantier : liste date, fournisseur et montant HTVA, chaque ligne conservant le lien vers la fiche ou le justificatif existant. Le bouton de suppression remonte en haut de la fiche de dépense.
- Heures chantier : chaque journée est compacte, avec horaires et durée près de la date, effectif à droite, pause, origine et note conservées. La date ouvre directement la journée et l’effectif par défaut est à sa droite.
- Fiche chantier : retrait du lien « Ajouter une facture antérieure ». Les références déjà enregistrées restent visibles et prises en compte.
- Le crayon près du nom permet de renommer le chantier sans changer l’adresse, la zone ni le pointage.

## 1.8.64
- Test du journal bancaire : vérifie que le compte correspond au CSV Belfius, compare les dates et montants signés des mouvements CODA lisibles et compte ceux au-delà du dernier CSV. Aucun import ni changement de solde.

## 1.8.63
- Test du journal bancaire Octopus : un journal sans écriture n’interrompt plus la lecture des autres journaux. Les refus restent affichés séparément.

## 1.8.62
- Les montants issus de la banque affichent la date de leur dernier mouvement importé sur l’accueil, dans la trésorerie et dans Banque.
- Connexion Octopus : test en lecture seule du journal financier et de la présence de détails CODA, sans import.

## 1.8.61
- Chantiers : factures d’acompte, d’avancement et finale sans devis. Les factures précédentes et références saisies manuellement sont déduites sur la finale. Le chantier reste consultable dans Anciens chantiers après validation de la finale.
- Facturation chantier : option dédiée pour l’autoliquidation des travaux immobiliers, mention sur le PDF et déduction des factures antérieures sous le même régime.

## 1.8.60
- Fiche chantier : touche le tarif horaire dans le récapitulatif pour le modifier sur ce chantier et recalculer la main-d’œuvre et le total HTVA.

## 1.8.59
- Vérification factures comptable : lignes sans correspondance en rouge en premier, cas incertains en orange, correspondances exactes en vert.
- Vérification factures comptable : confirmation groupée des références uniques avec nom et montant identiques. Les rapprochements restent locaux à Batibot. Les cas ambigus et les paiements partiels restent à vérifier.

## 1.8.58
- Accueil : « Vérification factures comptable » compare en lecture seule le CSV d’un trimestre aux écritures des journaux achats et ventes Octopus. Les correspondances possibles, écarts et mouvements sans correspondance restent à vérifier, sans écriture comptable.

## 1.8.57
- Banque : en rapprochement manuel, un numéro de facture réutilisé ne bloque plus une vente Octopus différente. Pour éviter un doublon, Batibot vérifie aussi la date et le montant et affiche un lien vers la facture locale correspondante.

## 1.8.56
- Banque : le rapprochement manuel d’une vente Octopus accepte les virements reçus avant la facture. Les dates restent visibles et les suggestions automatiques gardent leur contrôle chronologique.

## 1.8.55
- Banque : lier manuellement plusieurs virements à une vente Octopus et voir le montant restant à rapprocher, sans écrire dans Octopus.
- Banque : sélectionner une vente Octopus en touchant toute sa carte. Toutes les ventes restant à rapprocher dans l’exercice apparaissent par montant croissant, tous journaux de ventes par défaut. Les ventes entièrement rapprochées sortent de la liste.

## 1.8.54
- Banque : choisir une vente Octopus directement dans Batibot pour un paiement du même montant, sans ouvrir un autre onglet.
- Banque : le lot propose aussi les noms proches lorsque le montant est identique et que le rapprochement est unique. Ces suggestions ne sont pas cochées automatiquement.

## 1.8.53
- Banque : recherche en lecture seule des ventes historiques Octopus, puis confirmation groupée des références uniques avec montant exact. Les liens ne modifient ni Octopus ni la trésorerie.
- Banque : les paiements à traiter ouvrent la liste des ventes Octopus dans un nouvel onglet, sans transmission de données bancaires ni rapprochement automatique.

## 1.8.52
- Octopus : test en lecture seule du journal des ventes et d’une écriture existante, séparé du relevé Peppol.

## 1.8.51
- Accueil : affiche directement les périodes de trésorerie et la liste à barres, sans répéter le résumé mensuel.
- Accueil : affiche une carte de rapprochement sous les devis seulement s’il reste des entrées à traiter. La pastille En retard compte les factures réellement en retard.

## 1.8.50
- Accueil : remplace les petites cases de trésorerie par une liste sur toute la largeur, avec les montants à côté des barres et les mois les plus récents en premier.

## 1.8.49
- Chantiers : retire la carte technique de pointage automatique en bas de la fiche, sans changer l’enregistrement des heures.
- Chantiers : reconnaît une facture déjà saisie à la main malgré la position de « SRL », évite une nouvelle proposition Peppol et ne compte qu’une fois les anciens doublons entre sources. Une alerte sur le chantier permet de consulter les deux sources.
- Chantiers : formulaire quotidien compact, heures et effectif regroupés, note facultative repliable.
- Navigation mobile : la flèche suit le parcours dans Batibot et revient au chantier après ouverture d’un devis ou d’une fiche client.

## 1.8.48
- Chantiers : effectif par défaut des nouvelles journées et boutons +/− sur chaque pointage, sans modifier les heures.

## 1.8.47
- Frais fixes : place les idées en haut et limite les propositions de la banque aux changements à traiter.
- Accueil : montants sur le graphique de trésorerie et vues 1, 3, 6 mois ou année en cours.
- Banque et listes Peppol : affiche le signe des montants sans modifier les factures, les paiements ni les totaux.
- Peppol : relit les anciens documents écartés pour leurs montants et ne les reprend que si l’original est cohérent.

## 1.8.46
- Frais fixes : masquer une nouvelle proposition bancaire, la rétablir si besoin et actualiser la pastille, sans modifier les mouvements.
- Banque : un seul import CSV recalcule le solde et rend les propositions accessibles sans deuxième bouton de mise à jour. Les validations restent manuelles.
- Frais fixes : retire la carte du bilan mensuel, sans retirer les propositions Octopus.
- Documents Peppol : supprime le filtre « Avec référence » et place les documents non repris en haut, avec un point d’exclamation.

## 1.8.45
- Achats Peppol : reconnaît les montants UBL écrits sans zéro avant le point, avec les mêmes contrôles et sans modifier Octopus.

## 1.8.44
- Banque : avertit si une facture proche du même fournisseur présente un montant différent, sans rapprochement automatique.

## 1.8.43
- Option : choisir des CSV ou PDF dans le dossier Drive dédié depuis l’app iPhone, sans fenêtre de connexion Google.

## 1.8.42
- Banque : affiche le bouton Google Drive lorsque la configuration est déjà enregistrée.

## 1.8.41
- Banque : choisir jusqu’à cinq CSV Belfius dans Google Drive, sans import avant validation.

## 1.8.40
- Justificatifs bancaires : rapprochement avec les achats et notes de crédit Octopus.
- Le PDF d’un remboursement peut être déposé dans la boîte d’import Octopus, avec confirmation si le dépôt est activé.

## 1.8.39
- Corrige le clic sur « Choisir dans Google Drive » dans les justificatifs et les factures hors Peppol.

## 1.8.38
- Choix facultatif d’un PDF Google Drive pour les justificatifs bancaires et les achats hors Peppol, sans envoi automatique.

## 1.8.37
- Dépôt manuel d’un PDF fournisseur dans la boîte d’import Octopus, sans envoi Peppol (désactivé par défaut).
- Après le rattachement d’un achat Peppol, revenir aux propositions du même trimestre, ou à la liste principale si toutes sont traitées.

## 1.8.36
- Pastilles rouges communes : actions Banque, frais fixes et propositions de chantier Octopus ; aucun compteur pour une simple synchronisation.
- Aperçu des factures Peppol dans Batibot : PDF joint ou détail lisible, sans copie locale de l’original.
- Achats Peppol : suggestions de chantier d’après la référence, avec choix explicite et sans double ajout.

## 1.8.35

- Accueil : trésorerie du mois en cours, graphique des six derniers mois dans le détail replié.
- Frais fixes : propositions Octopus regroupées, badge de compteur et bilan du mois précédent.
- Achats Peppol : lignes compactes, accès à l’original sans copie locale et correction des montants pour les documents non repris.
- Documents Peppol : en-tête compact, flèche retour, onglets séparés pour achats, ventes et notes de crédit.

## 1.8.34

- Achats Peppol : synchronisation Octopus en lecture seule toutes les 15 minutes après activation, totaux par date de facture, notes de crédit et contrôle des documents.
- Notification e-mail Octopus via IMAP Home Assistant : actualisation rapide avec un contrôle horaire de secours.
- Les mouvements de trésorerie et l’estimation de TVA récupérable ne sont pas modifiés.

## 1.8.33

- Aperçu d’une facture UBL Peppol choisie après le test direct. Pas d’import, de comptabilisation ou d’envoi.

## 1.8.32

- Corrige le refus « Forbidden » lors de l’envoi du formulaire Octopus sur les navigateurs qui masquent l’origine. Le formulaire conserve sa protection contre les requêtes provenant d’un autre site.

## 1.8.31

- Test direct de la liste des fichiers Peppol avec le compte Octopus, sans conservation des identifiants et sans téléchargement ni envoi.

## 1.8.30

- Menu « Connexion Octopus » et vérification ponctuelle de l’accès API par OAuth, sans import, écriture ni envoi.

## 1.8.29

- Accueil mobile et ordinateur : graphique de trésorerie sur six mois, avec entrées, sorties et variation du mois d’après les CSV de Banque.
- Le graphique s’actualise après import, sans additionner les paiements des factures aux virements. La carte Solde garde sa mise à jour manuelle.

## 1.8.28

- TVA estimée, contrôle des achats et simulation mis en pause jusqu’à la connexion Peppol ; données conservées.
- Accueil : statut de connexion Peppol. Les devis, factures et mouvements bancaires restent disponibles.

## 1.8.27

- Contrôle TVA après actualisation : frais fixes possibles, cas particuliers (Amazon, mention étrangère ou code pays), autres débits et débits traités.
- Proposition de 21 % à vérifier, statut sans TVA facturée distinct de l’autoliquidation, contrôle explicite du justificatif et estimation signalée comme partielle.
- Bac à sable : une vente fictive à 6 % pour chaque rentrée importée du trimestre, sans émission ni modification du journal des ventes.

## 1.8.26

- Banque et Factures : propositions de rapprochement à confirmer, paiements partiels avec date du virement et excédents à expliquer.
- Classement des autres entrées et justificatif local facultatif, sans créer de facture ni compter le mouvement deux fois.
- Notes de crédit clients partielles ou totales, PDF numéroté et suivi du remboursement ; pas d’envoi Peppol. La TVA estimée signale les notes non prises en compte.

## 1.8.25

- Tableau À traiter après l’import, compteurs par rubrique et possibilité de reprendre plus tard.
- Frais récurrents à montant variable : les fluctuations ordinaires ne déclenchent plus de correction.

- L’import dans Banque laisse le solde affiché inchangé : Mettre à jour intègre explicitement les mouvements dans les vues Mois, Trimestre et Année.
- Frais fixes et TVA affichent leurs propositions bancaires uniquement après leur propre bouton Mettre à jour.

## 1.8.24

- La carte Solde existante ouvre les vues Mois, Trimestre et Année : entrées, sorties et différence depuis l’historique Belfius.
- Réimport sans doublons, détail par mois et historique des trimestres indépendants de la TVA.
- Menu → Banque : un seul import. Les boutons Mettre à jour réutilisent les mouvements dans Solde, Frais fixes et TVA. Dates, montants, empreintes et libellés utiles conservés localement, sans CSV brut ni IBAN en clair.

## 1.8.23

- L’import Belfius rapproche aussi les frais existants et propose séparément une date bancaire, un montant ou une fréquence à confirmer.
- Le calendrier bancaire reste distinct de la date de facture et de la TVA. Un débit annuel isolé peut dater un frais annuel déjà créé, sans inventer une fréquence.
- Petits écarts et nouveaux montants annuels proposés sur un débit reconnu, sans confondre débit et HTVA.
- Aucune suppression ni modification avant validation, y compris si plusieurs contrats se ressemblent.

## 1.8.22

- Estimation TVA par trimestre civil : ventes Batibot validées, achats vérifiés et échéances fixes séparés.
- Date de facture de référence pour placer chaque frais fixe dans le bon mois, sans confondre facture et paiement.
- Registre des achats avec justificatif PDF/photo, proposition de lecture locale et détection de doublons.
- Achats à classer et suggestions de chantier par référence, nom proche ou adresse, avec confirmation manuelle.
- Contrôle des débits CSV Belfius, suivi des opérations vérifiées et rappel sur l’accueil jusqu’à clôture.
- Aucune transmission Octopus ou Peppol et aucune notification push dans cette version.

## 1.8.21

- Frais fixes : menu ⋯ avec Modifier et Effacer. Sur mobile, glisse vers la gauche sur un frais, un devis effaçable ou un brouillon de facture pour révéler Effacer. La suppression reste soumise à confirmation.
- Mobile : le même dessin de plan sur Accueil et Menu ; un quadrillage unique pour les pages de travail, sans modifier les PDF ni l’ordinateur.
- Encodage des devis sur mobile : postes plus compacts, menu ⋯ rond dans le coin supérieur droit et champs chiffrés moins hauts.
- Mobile : en-tête Batibot de même hauteur sur les pages de travail, flèche Retour aussi sur les listes Devis et Clients, et même pastille ⋯ sur les cartes avec menu.

## 1.8.20

- Frais fixes : choix TVA requis et taux à saisir pour HTVA/TVAC. Les imports d’assurance proposent « Sans TVA », à confirmer. Montant de TVA indicatif par frais, sans report dans la déclaration ou la carte TVA estimée.

## 1.8.19

- Frais fixes : choix HTVA, TVAC, Sans TVA ou Non précisé, à la saisie manuelle et à l’import CSV. Aucun montant ni calcul de TVA n’est modifié automatiquement.

## 1.8.18

- Frais fixes : import CSV Belfius avec suggestions à vérifier et ajout uniquement sur validation. Les fichiers et opérations ne sont pas conservés.
- iPhone : fond uni à la barre d’état pour éviter l’effet de flou WebKit et en-têtes Accueil et Menu rapprochés du haut.

## 1.8.17

- Accueil mobile compact : un bloc Argent avec le solde et le détail replié, les impayés et le graphique des encaissements.
- Carte TVA estimée sous Frais fixes : TVA des ventes Batibot et TVA déductible saisie par trimestre, sans calculer un solde en cas de donnée manquante.

## 1.8.16

- Accueil mobile : le graphique des encaissements montre les six mois même sans facture payée.
- Accueil mobile : estimation du reste du mois après achats enregistrés et frais fixes moyens.

## 1.8.15

- Accueil mobile : raccourcis Clients, Chantiers et factures en retard. Factures remplace Clients dans la barre du bas.
- Graphique des encaissements sur six mois, à partir des factures marquées payées dans Batibot.
- Frais fixes : carte sur l’accueil mobile, liste modifiable, idées de postes et conversion en moyenne mensuelle.
- Photo de profil : aperçu rond, déplacement et zoom avant l’enregistrement.

## 1.8.14

- Le contenu suit le doigt quand on tire pour actualiser. La petite roue tourne au centre, sous l’en-tête, pendant le rechargement.

## 1.8.13

- Sur mobile, tirer vers le bas depuis le haut de l’accueil, des listes ou d’un chantier actualise la page. Les formulaires de saisie sont protégés de ce geste.

## 1.8.12

- Le départ après minuit clôt la présence de la veille. Les heures sont comptées une seule fois, à la date d’arrivée. La date de départ est visible et peut être corrigée.

## 1.8.11

- Le total en bas de facture est relu séparément. Si la photo ne suffit pas, un montant TVAC peut être saisi à la main pour calculer le HTVA après confirmation du taux de 21 %.

## 1.8.10

- Sur mobile, le formulaire de dépense regroupe la date et l’origine, la quantité et le total, puis les informations de facture sur deux colonnes.
- La lecture locale propose aussi la référence et la mention « Payé » quand elles sont lisibles, et le calcul du HTVA à 21 % reste une action volontaire.

## 1.8.9

- Lecture locale plus lisible sur les captures de facture et meilleure distinction entre vendeur et acheteur dans les mises en page à deux colonnes.

## 1.8.8

- « Lire la facture » propose des champs à partir des photos, sans envoi externe ni enregistrement automatique.
- Une dépense de chantier peut conserver jusqu’à cinq photos justificatives prises sur place ou choisies dans la galerie.

## 1.8.7

- La saisie manuelle accepte les heures valides de la journée, même plus tard le même jour, sans modifier le pointage automatique.
- Le récapitulatif du chantier reprend le fond olive des autres cartes sur mobile pour garder les montants lisibles.
- La fiche chantier n’affiche plus le bouton Chantiers en double de la flèche de retour sur mobile.
- La suppression d’un devis se fait uniquement depuis le menu ⋯ de la liste des devis.
- Le menu ⋯ propose « Voir le chantier » si le devis est lié à un chantier.

## 1.8.6

- Visualisation affiche le PDF dans le devis, sans quitter ses onglets ni enregistrer les changements.

## 1.8.5

- Une carte permet de placer ou déplacer le point du chantier sans saisir de coordonnées.
- Encodage : le prix vide affiche 0,00 €, se dégage au toucher et prend deux décimales en sortant du champ.
- Le grand + sur mobile ouvre un panneau de création avec les raccourcis chantier, client, devis, facturation et bibliothèque.

## 1.8.4

- Flèche de retour en haut à gauche des écrans secondaires sur mobile.
- L’adresse du chantier se choisit sur le devis : adresse de facturation par défaut, autre adresse sur demande.
- Suggestions d’adresses dans le champ Adresse de facturation des fiches clients.
- Le formulaire Nouveau devis ne demande plus de statut : un nouveau devis démarre toujours en brouillon.

## 1.8.3

- Liste des factures compacte comme les devis, avec un menu ⋯ sur mobile et ordinateur. Seules les factures en brouillon peuvent être effacées ; le devis d’origine est conservé.

## 1.8.2

- Ajout de « Effacer » au menu des devis sur mobile et ordinateur, avec confirmation. Un devis lié à une facture ou à un chantier reste protégé.

## 1.8.1

- Option de pointage automatique dès le premier devis enregistré : zone Home Assistant créée sur une adresse confirmée et retirée au refus ou à la validation de la facture.
- Les zones manuelles et les historiques existants restent intacts.

## 1.8.0

- Suivi des chantiers liés à un client ou à un devis : pointage Home Assistant, heures et dépenses modifiables, synthèse HTVA.
- Les devis, factures et données existantes sont conservés. Le suivi ne crée aucune facture.

# Changements

## 1.6.1

Interface ordinateur claire aux accents verts, navigation par rubriques, barre de recherche et filtres, totaux des listes et menu latéral des paramètres. Aucun changement de données ou de parcours mobile.

## 1.6.0

Interface ordinateur : menu latéral, tableau de bord étendu, recherche et filtres sur les devis et factures. La navigation iPhone reste inchangée.

## 1.5.1

Enregistrement en bas du devis et menu d’actions dans la liste : dupliquer, accepter ou comptabiliser selon le statut.

## 1.5.0

Facturation des devis acceptés : brouillon modifiable, numéro définitif à la validation, PDF et suivi du paiement.

## 1.4.2

La taille du texte des champs passe à 16 px sur téléphone pour éviter le zoom automatique à la saisie sur iPhone, sans désactiver le zoom manuel.

## 1.4.1

Sur téléphone, l’unité d’un poste est une liste déroulante d’une ligne, et les champs Qté, Unité, TVA, Prix U. ainsi que Responsable et TVA sont alignés.

## 1.4.0

Suggestions d’adresse de chantier, TVA par défaut du client, et lignes de devis : un poste vide au départ, une ligne vide de plus en tapant, les lignes vides ne sont pas enregistrées.

## 1.3.2

Depuis un devis, « + Nouveau client » ouvre la fiche client et revient au devis avec ce client choisi. La date et la validité restent côte à côte sur téléphone.

## 1.3.0

L’application s’appelle Batibot. Accès direct en HTTPS sur le port 8443, avec mot de passe et icône d’écran d’accueil. L’accès par Home Assistant (port 4789) ne change pas.

## 1.2.1

Le logo de l’en-tête est transparent, sans rectangle blanc. Un logo envoyé dans les réglages reste réservé au PDF.

## 1.2.0

Écran d’accueil : devis à envoyer (et brouillons), total TVAC des devis envoyés, et part acceptée sur 90 jours. Navigation fixe en bas d’écran et thème kaki. Sur téléphone, listes en cartes, filtres sur une ligne, saisie des lignes de devis empilée. Le PDF reste blanc.

## 1.1.1

L’envoi d’un devis met l’adresse Gmail des réglages en copie cachée, avec le PDF. Le client ne voit pas cette copie. Le message « Tester l’envoi » n’est pas concerné. Si le destinataire est déjà cette adresse, aucune copie n’est ajoutée.
