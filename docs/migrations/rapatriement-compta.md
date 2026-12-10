# Rapatriement des migrations comptables sur main (arbitrage A3)

## Pourquoi

Quatre migrations du chantier P&L comptable sont **appliquées en production** (les trois premières le 2026-10-30 ; la quatrième, `20261102`, a été constatée en production le 2026-12-02 par les requêtes de conformité). Leurs fichiers n'existaient que sur la branche suspendue `feature/pnl-cash-estime-compta` : le dépôt ne décrivait donc pas la base réelle. Le lot 13 du Diagnostic (transfert vers le compte Novanta classique) doit pouvoir écrire dans `accounting_mapping_rules` à partir de `main`.

| Fichier | Contenu |
|---|---|
| `20261030_accounting_pnl.sql` | Règles de correspondance, journal, plan de comptes, copie des lignes, réglages, état de synchronisation ; colonnes `kpi_source` et `kpi_definition` sur Action et les objectifs ; `action_lancer_chantier` qui enregistre la source d'un indicateur. |
| `20261031_accounting_monthly_balances.sql` | Balance mensuelle par compte. |
| `20261101_accounting_sync_runs_adjustments.sql` | Exercices, exécutions de synchronisation, choix de source de stocks, retraitements de gestion et leur journal. |
| `20261102_accounting_fec_imports.sql` | Imports FEC et choix de source ; colonnes et contraintes ajoutées à la balance, aux comptes, aux choix de source de stocks et aux retraitements. |

Les fichiers sont copiés **à l'octet près** depuis la branche suspendue (empreintes git identiques). Les deux versions successives de `20261031` ne diffèrent que par un commentaire : les objets créés sont les mêmes.

## Ce que cette PR ne fait pas

- **Elle ne réexécute aucune migration** : les quatre fichiers sont déjà appliqués. Le dépôt n'a ni configuration Supabase ni intégration qui les exécuterait à la fusion.
- **Elle n'active pas le chantier P&L comptable** : aucun code, aucune route, aucun drapeau. Aucun fichier de `main` n'utilise ces tables (le seul identifiant `accounting_status` est un champ des factures Pennylane). Pennylane reste non confirmé.
- **`20261102_accounting_fec_imports.sql` est incluse** : supposée non appliquée, elle l'est en production. La première version de cette PR l'omettait ; les requêtes de conformité l'ont révélé (2 tables d'import FEC présentes, empreintes des colonnes et contraintes égales à celles d'une base où elle est appliquée).

## Conformité avec la base réelle

`docs/migrations/verification-rapatriement-compta.sql` contient des requêtes **en lecture seule** :
- **requête 1** : empreintes des colonnes, contraintes, index, fonctions et triggers créés ou modifiés par les quatre fichiers (requête 5 : objets propres à 20261102) ;
- **requête 2** : sécurité ;
- **requête 3** : détail objet par objet, utile seulement si une empreinte diffère ;
- **requête 4** : nombre de lignes, pour information.

`scripts/migrations/verifierRapatriementCompta.mjs` calcule les valeurs attendues. Il rejoue sous PGlite `supabase/schema.sql` et les 41 migrations de `main`, dans l'ordre, dont les quatre rapatriées. Il vérifie aussi qu'un rejeu accidentel des quatre fichiers ne changerait aucun objet.

### Valeurs attendues

| Requête | Champ | Attendu |
|---|---|---|
| 1 | tables_comptables | 12 |
| 1 | tables_fec_presentes | 2 |
| 1 | empreinte_colonnes | `e82cb4edf41cdf7660cd5e755937b0af` |
| 1 | empreinte_contraintes | `4586b41369832dd87c4a09f078f6923e` |
| 1 | empreinte_index | `5e9bf8182d7c3da5907b61f5ff1cfdd9` |
| 1 | empreinte_fonctions | `83fad22347804926282c6b3e7de25387` |
| 1 | empreinte_triggers | `56eed2e1e144ef93d9b60580519e4cf1` |
| 2 | rls_actives / policies / droits_clients / fonctions_exposees | 12 / 0 / 0 / 0 |
| 5 | fec_empreinte_colonnes | `7874ed6ad42a50d17d904e953b495252` |
| 5 | fec_empreinte_contraintes | `fcede76aa79c3948e8e635cf614c63af` |
| 5 | fec_empreinte_index | `c0a2af754133d3abe1b2dbd6f3be4ba8` |
| 5 | fec_empreinte_fonctions | `bd3afa53418ca4274c2d73f20d154e46` |
| 5 | fec_rls_actives / fec_policies / fec_droits_clients / fec_fonctions_exposees | 2 / 0 / 0 / 0 |

**Constat du 2026-12-02** : toutes les valeurs concordent en production — requête 1 (12 tables, 2 tables FEC, les cinq empreintes), sécurité (RLS 12, 0 policy, 0 droit client) et requête 5 (les quatre empreintes des objets FEC, RLS 2, 0 policy, 0 droit client, 0 fonction exposée). Le dépôt décrit désormais la base réelle pour ces quatre migrations.

**Ne fusionner qu'après concordance.** Les empreintes reposent sur les définitions telles que Postgres les restitue ; une version de Postgres différente entre PGlite et Supabase peut faire varier une empreinte sans que l'objet diffère. En cas d'écart, la requête 3 désigne l'objet concerné : on l'examine, sans jamais rien réexécuter.
