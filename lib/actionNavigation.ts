// Module Action : onglet affiché et adresse. L'onglet est porté par le paramètre ?vue= de /action
// (pas de route par onglet) : un lien direct, un rechargement et les boutons précédent / suivant
// du navigateur retrouvent le même onglet.
//
// Onglet par défaut (adresse /action sans ?vue=) : Tâches quand l'offre l'inclut (Pilotage), Suivi
// sinon — on n'ouvre jamais par défaut un onglet auquel la société n'a pas accès. L'onglet par
// défaut n'apparaît pas dans l'adresse ; les autres, si. Anciennes adresses : ?vue=decision et
// ?vue=taches gardent leur sens ; /action sans paramètre suit la nouvelle règle.

export type VueAction = "taches" | "decision" | "suivi";

/** Ordre d'affichage des onglets. */
export const ONGLETS_ACTION: readonly { cle: VueAction; libelle: string }[] = [
  { cle: "taches", libelle: "Tâches" },
  { cle: "decision", libelle: "Décision" },
  { cle: "suivi", libelle: "Suivi" },
];

const VUES: readonly string[] = ONGLETS_ACTION.map((o) => o.cle);

export function vueParDefaut(tachesAutorisees: boolean): VueAction {
  return tachesAutorisees ? "taches" : "suivi";
}

/** Onglet à afficher pour une adresse (valeur de ?vue=, absente ou inconnue ⇒ onglet par défaut). */
export function vueDepuisAdresse(recherche: string, tachesAutorisees: boolean): VueAction {
  const demandee = new URLSearchParams(recherche).get("vue");
  return demandee && VUES.includes(demandee) ? (demandee as VueAction) : vueParDefaut(tachesAutorisees);
}

/**
 * Adresse après le choix d'un onglet : ?vue= retiré pour l'onglet par défaut, posé sinon. Les
 * paramètres propres à l'onglet Tâches (vue d'affichage, fiche ouverte) ne suivent pas hors de lui.
 */
export function adressePourVue(href: string, vue: VueAction, tachesAutorisees: boolean): string {
  const url = new URL(href);
  if (vue === vueParDefaut(tachesAutorisees)) url.searchParams.delete("vue");
  else url.searchParams.set("vue", vue);
  if (vue !== "taches") {
    url.searchParams.delete("tache");
    url.searchParams.delete("affichage");
  }
  return url.toString();
}
