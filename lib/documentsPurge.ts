// Purge quotidienne de la bibliothèque (cron Vercel, Production seulement) :
//  1. fichiers des documents supprimés depuis plus de 30 jours ;
//  2. dépôts ouverts depuis plus de 24 h et jamais confirmés (envoi interrompu).
// Un document n'est marqué purgé que si la suppression de ses fichiers a réussi : relançable.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supprimerObjets } from "./documentsServeur";

type Ligne = { id: string; storage_path: string };
const LOT = 200;

export interface BilanPurge {
  purges: number;
  abandons: number;
  echecs: number;
}

export async function purgerDocuments(admin: SupabaseClient): Promise<BilanPurge> {
  const bilan: BilanPurge = { purges: 0, abandons: 0, echecs: 0 };
  for (const [lecture, confirmation, cle] of [
    ["documents_a_purger", "documents_purge_confirmer", "purges"],
    ["documents_depots_abandonnes", "documents_depots_abandonnes_retirer", "abandons"],
  ] as const) {
    // Lots successifs, bornés : une exécution traite au plus 10 lots par catégorie.
    for (let tour = 0; tour < 10; tour++) {
      const { data, error } = await admin.rpc(lecture, { p_limite: LOT });
      if (error) {
        bilan.echecs++;
        break;
      }
      const lignes = (data ?? []) as Ligne[];
      if (!lignes.length) break;
      if (!(await supprimerObjets(admin, lignes.map((l) => l.storage_path)))) {
        bilan.echecs++;
        break;
      }
      const r = await admin.rpc(confirmation, { p_ids: lignes.map((l) => l.id) });
      if (r.error) {
        bilan.echecs++;
        break;
      }
      bilan[cle] += Number(r.data ?? 0);
      if (lignes.length < LOT) break;
    }
  }
  return bilan;
}
