# Mon Portefeuille

Suivi de portefeuilles actions/ETF et de listes de suivi, à la manière de Yahoo Finance :
cours en direct (différés de 15 min selon la place), variation du jour, plages jour / 52 semaines,
mini-graphique du jour, gains/pertes, répartition par type, secteur, position et devise.

- Aucune dépendance : il suffit de Node.js (déjà installé dans `~/.local/node`).
- Vos données restent sur votre machine : `data/portfolio.json` (+ une copie par jour dans `data/backups/`, 30 jours).
- Les cours viennent de Yahoo Finance, demandés par le petit serveur (le navigateur ne peut pas le faire lui-même).

## Ouvrir l'application (Linux / Zorin OS)

Menu des applications → **Mon Portefeuille**. La fenêtre s'ouvre dans Brave en mode « application »
(sans barre d'adresse). Le serveur démarre tout seul si besoin.

Réinstaller ou retirer l'icône du menu :

    linux/install-desktop.sh
    linux/install-desktop.sh --remove

## Importer depuis Yahoo Finance

1. Sur fr.finance.yahoo.com → *Mon Portefeuille* → ouvrez un portefeuille (JK, Cris…) ou une liste de suivi.
2. Bouton **Télécharger** : Yahoo donne un fichier `quotes.csv`. Renommez-le tout de suite (`JK.csv`, `Cris.csv`…).
3. Dans Mon Portefeuille : **⇪ Importer** → **Choisir les fichiers CSV…** → choisissez le type (portefeuille ou
   liste de suivi) et le nom de chaque liste → **Importer**.

Les lignes avec une quantité deviennent des transactions (date, quantité, prix d'achat, frais) ; les autres sont
des valeurs simplement suivies. Si Yahoo ne propose pas de téléchargement pour une liste de suivi, collez ses
symboles dans la zone de texte de la fenêtre d'import.

## Au quotidien

- **Ajouter une valeur** : barre de recherche en haut (nom ou symbole Yahoo : `AI.PA`, `IWMO.L`, `RKLB`…).
- **Cliquer sur une ligne** : graphique 1 mois → max, transactions, « Ajouter un achat / une vente ».
- **⋮ sur une ligne** : copier vers une autre liste, retirer, ouvrir sur Yahoo.
- **⋯ à côté du nom de la liste** : renommer, coller des symboles, exporter en CSV, supprimer.
- **⋯ en haut à droite** : sauvegarde / restauration complète (.json), devise de référence, fréquence d'actualisation,
  masquer les montants (aussi avec l'œil 👁).

Calculs : prix moyen pondéré (une vente prend sa part du coût moyen) ; les montants en devise étrangère sont
convertis en euros au taux du jour, comme les totaux de Yahoo. Les cotations de Londres en pence (GBp) sont gérées.

## Téléphone (Android) et autres ordinateurs

L'application est une « PWA » : une fois le serveur accessible depuis le téléphone (par exemple hébergé sur
l'Umbrel, comme Quant Terminal), on l'ouvre dans Chrome puis menu ⋮ → **Ajouter à l'écran d'accueil** /
**Installer l'application**. Elle s'ouvre alors comme une vraie application, en plein écran.

Options du serveur (variables d'environnement) : `PF_PORT` (3778), `PF_HOST` (127.0.0.1),
`PF_ALLOWED_HOSTS`, `PF_BEHIND_LOGIN_PROXY=1` (derrière une page de connexion comme celle d'Umbrel), `PF_DATA`.
Ne l'exposez jamais sur Internet sans page de connexion devant.

## Tests

    npm test
