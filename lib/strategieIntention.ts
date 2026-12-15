/**
 * Long terme, scénario : « Nouvelle source / Nouvelle dépense » ou « Modifier un CA / une dépense
 * existante ». Garde-fou contextuel et conversion explicite — aucune logique de calcul ici : le moteur
 * (lib/strategieMoteur.ts) n'est pas touché, la conversion ne fait que changer le paramétrage de la
 * ligne, et seulement sur action de l'utilisateur (jamais d'office, jamais à l'enregistrement).
 *
 * Cas d'origine (2026-12-15, « Victoire du RN en 2027 ») : une ligne « Baisse du CA France » calculée
 * à −10 % du CA supply France, enregistrée en « Nouvelle source de CA ». Elle baisse le CA total,
 * mais le CA supply France reste inchangé : ses dépendances (COGS France, CA récurrent France…) ne
 * bougent pas. Le moteur fait exactement ce que le paramétrage demande ; le garde-fou rend l'écart
 * entre l'intention probable et le paramétrage visible, et la conversion le corrige sans ressaisie.
 */
import { GROUPES_ETAGE } from "./futurPnl";
import { cibleDe, estLigneCa, type CibleCa, type EtageLongTerme, type LigneStrategique, type ModeleStrategique } from "./strategieMoteur";

export interface AlerteIntention {
  depense: boolean;
  visees: LigneStrategique[]; // lignes de la Situation de base prises comme base de calcul
  caTotal: boolean; // base = CA total de référence
  suivent: LigneStrategique[]; // dépendances qui suivraient une modification (suivi des scénarios coché)
  nonSuivies: LigneStrategique[]; // dépendances au suivi désactivé : inchangées dans tous les cas
  bfrSuit: boolean; // BFR de la Situation de base calculé sur une ligne visée, suivi coché
  surCaTotal: LigneStrategique[]; // lignes calculées sur le CA total : elles comptent déjà la ligne
}

function compatible(ligne: LigneStrategique, visee: LigneStrategique): boolean {
  return ligne.direction === "sortie" ? visee.direction === "sortie" : estLigneCa(visee);
}

/** Dépendances (lignes calculées, BFR) de la Situation de base sur les lignes `ids`. */
function dependances(activite: ModeleStrategique, ids: Set<string>) {
  const suivent: LigneStrategique[] = [];
  const nonSuivies: LigneStrategique[] = [];
  for (const l of activite.lignes) {
    if (l.mode !== "calcule" || !l.sources || l.sources.type !== "lignes" || ids.has(l.id)) continue;
    if (!l.sources.ids.some((id) => ids.has(id))) continue;
    (l.sources.inclureScenarios ? suivent : nonSuivies).push(l);
  }
  const bfr = activite.bfr;
  const bfrSuit = !!bfr && bfr.sources.type === "lignes" && bfr.sources.inclureScenarios && bfr.sources.ids.some((id) => ids.has(id));
  return { suivent, nonSuivies, bfrSuit };
}

/**
 * Ligne de scénario « nouvelle » (sans cible) calculée sur des lignes existantes de la Situation de
 * base, dont l'intention est probablement de les MODIFIER :
 * - CA : coefficient négatif sur un CA existant (une baisse n'est pas une nouvelle source de CA) ;
 * - dépense : coefficient non nul sur une dépense existante dont des lignes dépendent en suivant les
 *   scénarios (ex. hausse des salaires : les charges sociales calculées sur eux ne suivraient pas).
 * null : rien à signaler.
 */
export function alerteIntention(ligne: LigneStrategique, activite: ModeleStrategique | null): AlerteIntention | null {
  if (!activite || ligne.mode !== "calcule" || !ligne.sources || typeof ligne.taux !== "number" || ligne.taux === 0) return null;
  if (ligne.direction === "entree" && !estLigneCa(ligne)) return null;
  if (cibleDe(ligne, activite.lignes) !== null) return null; // déjà une modification
  const depense = ligne.direction === "sortie";
  if (!depense && ligne.taux > 0) return null;
  const caTotal = !depense && ligne.sources.type === "ca_total" && ligne.sources.perimetre === "activite";
  const visees = caTotal ? activite.lignes.filter(estLigneCa) : activite.lignes.filter((l) => ligne.sources!.type === "lignes" && ligne.sources!.ids.includes(l.id) && compatible(ligne, l));
  if (visees.length === 0) return null;
  const { suivent, nonSuivies, bfrSuit } = dependances(activite, new Set(visees.map((l) => l.id)));
  if (depense && suivent.length === 0 && !bfrSuit) return null;
  const surCaTotal = depense ? [] : activite.lignes.filter((l) => l.mode === "calcule" && l.sources?.type === "ca_total");
  return { depense, visees, caTotal, suivent, nonSuivies, bfrSuit, surCaTotal };
}

export type Conversion = { ok: true; ligne: LigneStrategique; abandonnes: string[] } | { ok: false; raison: string };

const libelleEtage = (etage: EtageLongTerme) => GROUPES_ETAGE.find((g) => g.cle === etage)?.libelle ?? etage;

/**
 * Conversion d'une ligne « nouvelle » calculée en « Modifier un CA / une dépense existante ».
 * Conservés : identifiant (aucun doublon, références existantes intactes), libellé, coefficient,
 * lignes visées, date de prise d'effet propre, répartition variable. Les paramètres qu'une
 * modification ne peut pas porter sont listés dans `abandonnes` AVANT conversion (l'écran les
 * affiche) ; aucun n'est abandonné en silence.
 */
export function conversionEnModification(ligne: LigneStrategique, activite: ModeleStrategique | null): Conversion {
  if (!activite) return { ok: false, raison: "La Situation de base n'est pas renseignée." };
  if (ligne.mode !== "calcule" || !ligne.sources || typeof ligne.taux !== "number") return { ok: false, raison: "Seule une ligne calculée (base × %) peut être convertie." };
  const depense = ligne.direction === "sortie";
  const abandonnes: string[] = [];
  let cible: CibleCa;
  if (ligne.sources.type === "ca_total") {
    if (depense) return { ok: false, raison: "Une dépense ne peut pas modifier le CA total." };
    cible = { type: "ca_total", ids: [], profil: "cible" };
  } else {
    const ids: string[] = [];
    for (const id of ligne.sources.ids) {
      const visee = activite.lignes.find((l) => l.id === id);
      if (visee && compatible(ligne, visee)) ids.push(id);
      else abandonnes.push(`Base « ${visee?.libelle.trim() || "ligne d'un autre modèle"} » : ${depense ? "pas une dépense" : "pas un CA"} de la Situation de base, retirée de la base.`);
    }
    if (ids.length === 0) return { ok: false, raison: depense ? "Aucune dépense de la Situation de base dans la base de calcul." : "Aucun CA de la Situation de base dans la base de calcul." };
    cible = { type: "lignes", ids, profil: "cible" };
  }
  let etage = ligne.etage;
  if (depense) {
    const etages = [...new Set(cible.ids.map((id) => activite.lignes.find((l) => l.id === id)!.etage))];
    if (etages.length > 1) return { ok: false, raison: "Les dépenses de la base sont à des étages P&L différents : une modification porte sur un seul étage. Séparez la ligne par étage avant de la convertir." };
    etage = etages[0] ?? null;
    if (ligne.etage && etage && ligne.etage !== etage)
      abandonnes.push(`Étage P&L « ${libelleEtage(ligne.etage)} » : remplacé par celui de la dépense modifiée (« ${libelleEtage(etage)} »).`);
  }
  if (ligne.sources.perimetre === "modele") abandonnes.push("Base « Scénario actuel » : une modification porte sur la Situation de base.");
  if (ligne.decalage === "annee_suivante") abandonnes.push("Début « année suivante » : une modification s'applique au mois même de la ligne modifiée.");
  if (ligne.decalage === "recurrent") abandonnes.push(`Récurrent cumulé${ligne.montantInitial ? ` (récurrent déjà acquis : ${ligne.montantInitial} €)` : ""} : une modification s'applique au mois même de la ligne modifiée.`);
  if (ligne.repartition === "lissee") abandonnes.push("Répartition lissée : la modification suit le profil mensuel de la ligne modifiée.");
  if (ligne.dateDebut || ligne.dateFin)
    abandonnes.push(`Bornes de l'ancien paramétrage (${[ligne.dateDebut && `du ${ligne.dateDebut}`, ligne.dateFin && `au ${ligne.dateFin}`].filter(Boolean).join(" ")}) : utilisez la date de prise d'effet.`);
  return {
    ok: true,
    abandonnes,
    ligne: {
      ...ligne,
      nature: depense ? null : "ca",
      etage: depense ? etage : ligne.etage,
      cible,
      sources: { type: cible.type, ids: cible.ids, perimetre: "activite", inclureScenarios: false },
      decalage: "meme_periode",
      repartition: "variable",
      dateDebut: null,
      dateFin: null,
      montantInitial: null,
    },
  };
}
