# Suivi financier CELAVIV × GROUPE PNC

Application web qui suit les dossiers de CELAVIV dus par GROUPE PNC, les dépenses communes partagées à 50 / 50 et les versements entre les deux sociétés, et calcule le solde en direct.

**Stack** : Next.js 15 (App Router, TypeScript, Tailwind) · Supabase (PostgreSQL, Auth, Realtime) · hébergement Vercel. Données en région UE.

## Règle du solde

```
Solde = A + B − C − D + E
A = restes dus des dossiers non annulés (à facturer − factures payées, jamais négatif)
B = 50 % des dépenses payées par CELAVIV, hors parts déjà réglées sur facture
C = 50 % des dépenses payées par GROUPE PNC
    (moitié arrondie au centime dépense par dépense, comme sur la facture)
D = versements de GROUPE PNC non affectés à une facture
E = versements de CELAVIV à GROUPE PNC
```

Un versement de GROUPE PNC peut régler plusieurs factures d'un coup, y compris leur part de dépenses refacturées : elles passent à « payée » (elles sortent de A et de B), et seule la part non affectée du versement compte dans D. Un même paiement n'est donc jamais déduit deux fois.

Le calcul est fait dans la base (`vue_solde`), pas dans le navigateur : tout le monde voit le même chiffre.

## Où est quoi

| Chemin | Contenu |
| --- | --- |
| `supabase/migrations/` | Tables, calcul du solde, droits (RLS), journal d'activité, versements groupés, effacement RGPD |
| `tests/solde.test.ts` | Tests du calcul (dont le jeu de test du cahier : 9 850 €), des droits et du journal |
| `src/app/(app)/` | Écrans : accueil, dossiers, fiche dossier, dépenses, solde et versements, journal, utilisateurs |
| `src/app/(app)/export/[table]` | Exports CSV (dossiers, factures, dépenses, versements) |
| `src/components/` | Chargement des données en temps réel, formulaires, composants d'interface |

## Droits

| Rôle | Peut |
| --- | --- |
| Administrateur | Tout, y compris supprimer, créer ou retirer un associé, effacer un client (RGPD) |
| Éditeur | Voir, ajouter et modifier dossiers, factures, dépenses, versements ; annuler un dossier |
| Lecture seule | Tout voir, rien modifier |

Les droits sont vérifiés par PostgreSQL (Row Level Security), pas seulement masqués à l'écran. Chaque ajout, modification ou suppression est inscrit au journal par un trigger, avec son auteur ; le journal n'est pas modifiable.

## Lancer en local

Prérequis : Node 20+, Docker.

```bash
npm install
npx supabase start          # base locale + Auth + Realtime + boîte mail de test
cp .env.example .env.local  # puis coller l'URL et les clés affichées par « supabase status »
npm run dev
```

Les e-mails (liens magiques, invitations) arrivent dans la boîte de test Mailpit indiquée par `supabase status`.

Créer le premier administrateur (une seule fois) : créer l'utilisateur dans le tableau de bord Supabase, puis passer son profil en `admin` (table `profils`). Les suivants se créent depuis l'écran **Utilisateurs**, avec un mot de passe provisoire que chacun change dans **Mon compte**.

## Tests

```bash
# PostgreSQL local nécessaire (base vide, elle est réinitialisée à chaque lancement)
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/demri_test npm test
```

## Mise en production

Projet Supabase de production : `gujjykfldwcqdazekzqb` (eu-west-1, Irlande), URL `https://gujjykfldwcqdazekzqb.supabase.co`. Migrations appliquées le 29/11/2026.


1. Créer un projet Supabase en région **Europe (Frankfurt)**, plan Pro pour les sauvegardes quotidiennes.
2. Appliquer les migrations : `npx supabase link --project-ref <ref>` puis `npx supabase db push`.
3. Dans Supabase > Authentication : désactiver les inscriptions publiques, mettre l'URL du site et `https://<site>/auth/callback` dans les URL de redirection.
4. Créer le projet Vercel sur ce dépôt, région `fra1`, avec les variables de `.env.example`.
5. Inviter le premier administrateur (voir plus haut).

## Facturation

Les factures de CELAVIV à GROUPE PNC sont émises par le service de facturation central
(dépôt `facturation-centrale`) : il numérote, calcule la TVA et archive le PDF. Demri lui envoie
des lignes (dossiers, moitié des dépenses payées par CELAVIV) depuis l'onglet « Facturation » :
brouillon, relecture du PDF, puis émission. Une facture marquée payée dans Demri y est déclarée
encaissée. Réglages : `FACTURATION_URL` et `FACTURATION_API_KEY` (voir `.env.example`).

## Connecteur Claude (MCP)

Chaque associé peut brancher Claude sur Demri depuis **Mon compte > Connecter Claude** : un lien
personnel `https://<site>/mcp/dm_…` est créé (montré une seule fois, retirable à tout moment), à coller
dans Claude > Paramètres > Connecteurs > Ajouter un connecteur personnalisé.

- Claude agit **avec les droits du compte** qui a créé le lien : le serveur ouvre une session Supabase à
  son nom (lien de connexion généré par la clé de service, sans e-mail), donc la RLS s'applique et le
  journal inscrit son nom. Un compte en lecture seule ne peut rien modifier.
- Seule l'empreinte du jeton est gardée, dans `app_metadata.mcp_jetons` du compte (aucune table à créer).
- Outils : solde, dossiers, dépenses, versements, factures à régler, factures officielles, journal ;
  création et modification de dossiers, factures de dossier, dépenses, versements (avec report des
  paiements au service de facturation) ; facture officielle en deux temps (`preparer_facture`, puis
  `emettre_facture` après accord).
- Code : `src/lib/mcp/`, route `src/app/api/mcp/[[...jeton]]`, tests `tests/mcp.test.ts`.

## Application iPhone (PWA)

Dans Safari : Partager > **Sur l'écran d'accueil**, puis ouvrir Demri depuis son icône et s'y connecter une fois.

- `src/app/manifest.ts`, `public/icones`, `public/demarrage` : icône, plein écran, écrans de démarrage
  (refaits par `node scripts/icones.mjs`, tailles d'écran dans `src/lib/ecrans.mjs`).
- `public/sw.js` : **aucune donnée n'est gardée sur l'appareil**. Seule la page `hors-connexion.html`
  (sans donnée) est en cache ; ne pas y ajouter de page, de réponse de la base ni de PDF.
- `src/components/Fichier.tsx` : sur téléphone, PDF, pièces jointes et exports s'ouvrent dans Demri
  (l'application installée n'a pas de bouton « retour »), avec le partage d'iOS.
- `src/middleware.ts` repose les cookies de session à chaque ouverture, car Safari efface au bout de
  7 jours ceux posés par du JavaScript.
- Tableaux : `<Table pile>` transforme chaque ligne en bloc sous 640 px.
