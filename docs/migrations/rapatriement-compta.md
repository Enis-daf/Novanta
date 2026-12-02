# Rapatriement des migrations comptables sur main (arbitrage A3)

## Pourquoi

Trois migrations du chantier P&L comptable ont été **appliquées en production le 2026-10-30**. Leurs fichiers n'existaient que sur la branche suspendue `feature/pnl-cash-estime-compta` : le dépôt ne décrivait donc pas la base réelle. Le lot 13 du Diagnostic (transfert vers le compte Novanta classique) doit pouvoir écrire dans `accounting_mapping_rules` à partir de `main`.

| Fichier | Contenu |
|---|---|
| `20261030_accounting_pnl.sql` | Règles de correspondance, journal, plan de comptes, copie des lignes, réglages, état de synchronisation ; colonnes `kpi_source` et `kpi_definition` sur Action et les objectifs ; `action_lancer_chantier` qui enregistre la source d'un indicateur. |
| `20261031_accounting_monthly_balances.sql` | Balance mensuelle par compte. |
| `20261101_accounting_sync_runs_adjustments.sql` | Exercices, exécutions de synchronisation, choix de source de stocks, retraitements de gestion et leur journal. |

Les fichiers sont copiés **à l'octet près** depuis la branche suspendue (empreintes git identiques). Les deux versions successives de `20261031` ne diffèrent que par un commentaire : les objets créés sont les mêmes.

## Ce que cette PR ne fait pas

- **Elle ne réexécute aucune migration** : les trois fichiers sont déjà appliqués. Le dépôt n'a ni configuration Supabase ni intégration qui les exécuterait à la fusion.
- **Elle n'active pas le chantier P&L comptable** : aucun code, aucune route, aucun drapeau. Aucun fichier de `main` n'utilise ces tables (le seul identifiant `accounting_status` est un champ des factures Pennylane). Pennylane reste non confirmé.
- **Elle n'apporte pas `20261102_accounting_fec_imports.sql`**, qui n'a jamais été appliquée.

## Conformité avec la base réelle

`docs/migrations/verification-rapatriement-compta.sql` contient des requêtes **en lecture seule** :
- **requête 1** : empreintes des colonnes, contraintes, index, fonctions et triggers créés ou modifiés par les trois fichiers ;
- **requête 2** : sécurité ;
- **requête 3** : détail objet par objet, utile seulement si une empreinte diffère ;
- **requête 4** : nombre de lignes, pour information.

`scripts/migrations/verifierRapatriementCompta.mjs` calcule les valeurs attendues. Il rejoue sous PGlite `supabase/schema.sql` et les 40 migrations de `main`, dans l'ordre, dont les trois rapatriées. Il vérifie aussi qu'un rejeu accidentel des trois fichiers ne changerait aucun objet.

### Valeurs attendues

| Requête | Champ | Attendu |
|---|---|---|
| 1 | tables_comptables | 12 |
| 1 | tables_fec_presentes | 0 |
| 1 | empreinte_colonnes | `a723122df89819a77ec88e4a13ae9751` |
| 1 | empreinte_contraintes | `2266a698344285a56d094242e7273e37` |
| 1 | empreinte_index | `5e9bf8182d7c3da5907b61f5ff1cfdd9` |
| 1 | empreinte_fonctions | `83fad22347804926282c6b3e7de25387` |
| 1 | empreinte_triggers | `56eed2e1e144ef93d9b60580519e4cf1` |
| 2 | rls_actives / policies / droits_clients / fonctions_exposees | 12 / 0 / 0 / 0 |

**Ne fusionner qu'après concordance.** Les empreintes reposent sur les définitions telles que Postgres les restitue ; une version de Postgres différente entre PGlite et Supabase peut faire varier une empreinte sans que l'objet diffère. En cas d'écart, la requête 3 désigne l'objet concerné : on l'examine, sans jamais rien réexécuter.
