import { validerModele } from "./strategieApi";
import type { CleOrigine } from "./strategieImportFutur";
import { cibleDe, estLigneCa, LigneStrategique, ModeleStrategique, moisEffet } from "./strategieMoteur";

// Déplacement de lignes entre modèles du Long terme (Activité actuelle ↔ scénarios, scénario ↔
// scénario). Fonctions pures, partagées par l'écran (aperçu) et l'API (seule à écrire).
//
// Un DÉPLACEMENT, pas une copie : la ligne garde son identifiant et tous ses paramètres, quitte sa
// source et rejoint sa destination ; une entrée reste une entrée, une sortie une sortie. Rien n'est
// déplacé sans figurer dans la sélection : les lignes liées sont PROPOSÉES (cases visibles), jamais
// ajoutées en silence. Les références entre périmètres sont CONSERVÉES : une ligne restée dans la
// source peut s'appuyer sur une ligne déplacée (et inversement) ; sa contribution suit l'activation
// du modèle qui la porte (lib/strategieMoteur.ts::ReferencesExternes). Seule une véritable
// incompatibilité bloque, avec une explication. Le résultat est validé comme un enregistrement (validerModele, références
// des scénarios à l'Activité actuelle) : en cas d'erreur, aucun modèle n'est produit — l'API écrit
// les deux modèles dans une seule transaction (strategie_transferer_lignes), ou rien.
//
// Seules conversions faites, parce qu'elles ne changent aucun montant :
//  - CA de l'Activité actuelle → scénario : « Nouvelle source de CA » (la ligne garde ses montants) ;
//  - ligne de scénario calculée sur des lignes de l'Activité actuelle → Activité actuelle : même base,
//    exprimée dans le modèle, sur le CA de référence (suivi des scénarios décoché, comme avant).
// Jamais : une modification de CA de scénario (variation) transformée en montant de l'Activité
// actuelle, ni une base « CA total » qui changerait de modèle.

export interface LigneProposee {
  id: string;
  libelle: string;
  raison: string;
}

export interface AnalyseTransfert {
  // Lignes liées hors sélection, qui peuvent suivre (à cocher par l'utilisateur).
  proposees: LigneProposee[];
  // Ce qui interdit le déplacement tel que sélectionné.
  blocages: string[];
  // Effets à connaître, sans blocage (scénario inactif, bases qui changent…).
  avertissements: string[];
  // Modèles à enregistrer ensemble, dans cet ordre (source puis destination) ; null si bloqué.
  resultat: { source: ModeleStrategique; destination: ModeleStrategique } | null;
}

export const MESSAGE_RECALCUL = "Les lignes dépendantes seront automatiquement recalculées selon les scénarios actifs.";

export const MESSAGE_SCENARIO_INACTIF = "Cette ligne ne sera plus prise en compte dans la projection tant que ce scénario restera désactivé.";

const nomLigne = (l: LigneStrategique) => `« ${l.libelle.trim() || "(sans libellé)"} »`;
const nomModele = (m: ModeleStrategique) => (m.type === "activite" ? "l'Activité actuelle" : `le scénario « ${m.nom.trim() || "sans nom"} »`);

/** Lignes du même modèle dont `ligne` dépend (base en lignes, répartition identique). */
function dependancesInternes(ligne: LigneStrategique): string[] {
  const ids: string[] = [];
  if (ligne.repartitionRef) ids.push(ligne.repartitionRef);
  if (ligne.mode === "calcule" && ligne.sources?.perimetre === "modele" && ligne.sources.type === "lignes") ids.push(...ligne.sources.ids);
  return ids;
}

/** Lignes de l'Activité actuelle qu'une ligne de scénario désigne (base ou CA modifié). */
function referencesActivite(ligne: LigneStrategique): string[] {
  const ids: string[] = [];
  if (ligne.mode === "calcule" && ligne.sources?.perimetre === "activite" && ligne.sources.type === "lignes") ids.push(...ligne.sources.ids);
  if (ligne.cible && ligne.cible !== "aucune" && ligne.cible.type === "lignes") ids.push(...ligne.cible.ids);
  return ids;
}

const memeCle = (a: CleOrigine, b: CleOrigine) => a.type === b.type && a.id === b.id;

/**
 * Sélection de départ pour une ligne : elle-même, plus les lignes liées qui peuvent la suivre sans
 * ambiguïté (dépendantes dont toutes les bases partent aussi ; bases dont elle a besoin), jusqu'à
 * stabilité. Affichée cochée, modifiable : rien n'est déplacé sans être visible.
 */
export function selectionInitiale(source: ModeleStrategique, ligneId: string): string[] {
  const selection = new Set([ligneId]);
  for (let change = true; change; ) {
    change = false;
    for (const l of source.lignes) {
      if (selection.has(l.id)) {
        for (const id of dependancesInternes(l)) {
          if (!selection.has(id) && source.lignes.some((x) => x.id === id)) {
            selection.add(id);
            change = true;
          }
        }
        continue;
      }
      const deps = dependancesInternes(l);
      if (deps.length > 0 && deps.some((id) => selection.has(id)) && deps.every((id) => selection.has(id))) {
        selection.add(l.id);
        change = true;
      }
    }
  }
  return source.lignes.filter((l) => selection.has(l.id)).map((l) => l.id);
}

/** Ligne telle qu'elle arrive dans la destination, ou la raison qui l'en empêche. */
function convertir(ligne: LigneStrategique, source: ModeleStrategique, destination: ModeleStrategique, activite: ModeleStrategique | null): { ligne: LigneStrategique } | { blocage: string } {
  const copie: LigneStrategique = { ...ligne };
  const sel = ligne.mode === "calcule" ? ligne.sources : null;
  if (sel?.perimetre === "modele" && sel.type === "ca_total") {
    return { blocage: `${nomLigne(ligne)} est calculée sur le CA total de ${nomModele(source)} : sa base changerait de modèle. Choisissez d'abord une base en lignes.` };
  }
  if (source.type === "scenario") {
    const cible = estLigneCa(ligne) ? cibleDe(ligne, activite?.lignes ?? []) : null;
    if (destination.type === "activite") {
      if (cible) {
        return { blocage: `${nomLigne(ligne)} modifie un CA de l'Activité actuelle : c'est une variation, pas un montant. Elle ne peut pas y être déplacée telle quelle.` };
      }
      if (sel?.perimetre === "activite") {
        if (sel.type === "ca_total") return { blocage: `${nomLigne(ligne)} est calculée sur le CA total de l'Activité actuelle : dans l'Activité actuelle, elle se calculerait sur elle-même. Choisissez d'abord une base en lignes.` };
        // Même base, exprimée dans le modèle : CA de référence, sans le suivi des scénarios.
        copie.sources = { ...sel, perimetre: "modele", inclureScenarios: false };
      }
      copie.cible = null;
    }
  } else if (destination.type === "scenario" && estLigneCa(ligne) && ligne.mode !== "ponctuel") {
    copie.cible = "aucune";
  }
  return { ligne: copie };
}

/**
 * Analyse et prépare le déplacement de `ids` (lignes de `sourceId`) vers `destinationId`, sur les
 * modèles tels qu'enregistrés. Aucun effet de bord.
 */
/**
 * Prise d'effet d'une ligne déplacée : celle qu'elle avait (scénario ou ligne) est conservée en
 * propre si elle est plus tardive que celle du scénario d'arrivée, sinon elle hérite de ce dernier.
 * Vers la Situation de base : plus de date (jamais datée) — signalé.
 */
function dateEffetArrivee(ligne: LigneStrategique, source: ModeleStrategique, destination: ModeleStrategique, avertissements: string[]): string | null {
  const mois = moisEffet(source, ligne);
  if (destination.type === "activite") {
    if (mois) avertissements.push(`${nomLigne(ligne)} : sa prise d'effet (${mois.slice(5, 7)}/${mois.slice(0, 4)}) ne s'applique pas dans l'Activité actuelle.`);
    return null;
  }
  const arrivee = moisEffet(destination, null);
  if (!mois || (arrivee && mois <= arrivee)) {
    if (arrivee && mois !== arrivee) avertissements.push(`${nomLigne(ligne)} : prend effet en ${arrivee.slice(5, 7)}/${arrivee.slice(0, 4)}, comme ${nomModele(destination)}.`);
    return null;
  }
  return `${mois}-01`;
}

export function analyserTransfert(modeles: ModeleStrategique[], sourceId: string, destinationId: string, ids: string[]): AnalyseTransfert {
  const vide: AnalyseTransfert = { proposees: [], blocages: [], avertissements: [], resultat: null };
  const source = modeles.find((m) => m.id === sourceId);
  const destination = modeles.find((m) => m.id === destinationId);
  if (!source || !destination) return { ...vide, blocages: ["Modèle introuvable : rechargez la page."] };
  if (source.id === destination.id) return { ...vide, blocages: ["Choisissez une autre destination que le modèle actuel."] };
  const selection = new Set(ids);
  if (selection.size === 0 || [...selection].some((id) => !source.lignes.some((l) => l.id === id))) {
    return { ...vide, blocages: ["Ligne introuvable : rechargez la page."] };
  }
  const deplacees = source.lignes.filter((l) => selection.has(l.id));
  const restantes = source.lignes.filter((l) => !selection.has(l.id));
  const activite = modeles.find((m) => m.type === "activite") ?? null;
  const proposees: LigneProposee[] = [];
  const blocages: string[] = [];
  const avertissements: string[] = [];
  const proposer = (l: LigneStrategique, raison: string) => {
    if (!proposees.some((p) => p.id === l.id)) proposees.push({ id: l.id, libelle: l.libelle.trim() || "(sans libellé)", raison });
  };

  // Références qui traversent désormais deux modèles : conservées, recalculées selon l'activation.
  let traverse = false;
  // Bases restées dans la source : proposées (le choix reste à l'utilisateur), jamais exigées.
  for (const l of deplacees) {
    for (const id of dependancesInternes(l)) {
      const base = source.lignes.find((x) => x.id === id);
      if (!base || selection.has(id)) continue;
      traverse = true;
      proposer(base, `base de ${nomLigne(l)}`);
    }
  }

  // Lignes restantes qui s'appuient sur une ligne déplacée : elles restent et la suivent. Celles qui
  // ne dépendent que de la sélection sont proposées (case à cocher), jamais déplacées d'office.
  for (const z of restantes) {
    const deps = dependancesInternes(z);
    const touchees = deps.filter((id) => selection.has(id));
    if (touchees.length === 0) continue;
    traverse = true;
    if (deps.every((id) => selection.has(id) || id === z.id)) {
      proposer(z, `dépend de ${touchees.map((id) => nomLigne(source.lignes.find((x) => x.id === id)!)).join(", ")}`);
    }
  }
  if (source.bfr?.sources.type === "lignes" && source.bfr.sources.ids.some((id) => selection.has(id))) traverse = true;

  // Seule incompatibilité restante entre modèles : un scénario qui MODIFIE une ligne de l'Activité
  // actuelle (« Modifier un CA existant ») — il ne peut viser qu'une ligne de l'Activité actuelle.
  for (const autre of modeles) {
    if (autre.id === source.id && source.type !== "activite") continue;
    for (const l of autre.lignes) {
      if (selection.has(l.id)) continue;
      if (l.mode === "calcule" && l.sources?.type === "lignes" && l.sources.ids.some((id) => selection.has(id)) && autre.id !== source.id) traverse = true;
      if (autre.bfr?.sources.type === "lignes" && autre.bfr.sources.ids.some((id) => selection.has(id)) && autre.id !== source.id) traverse = true;
      if (source.type !== "activite" || autre.type !== "scenario") continue;
      const cible = l.cible && l.cible !== "aucune" && l.cible.type === "lignes" ? l.cible.ids.filter((id) => selection.has(id)) : [];
      if (cible.length > 0) {
        blocages.push(`${nomLigne(l)} (scénario « ${autre.nom.trim() || "sans nom"} ») modifie ${cible.map((id) => nomLigne(source.lignes.find((x) => x.id === id)!)).join(", ")} : une modification de CA ne vise qu'une ligne de l'Activité actuelle. Modifiez d'abord ce scénario.`);
      }
    }
  }

  // 5. Conversion de chaque ligne vers la destination.
  const arrivees: LigneStrategique[] = [];
  for (const l of deplacees) {
    const c = convertir(l, source, destination, activite);
    if ("blocage" in c) blocages.push(c.blocage);
    else arrivees.push({ ...c.ligne, dateEffet: dateEffetArrivee(l, source, destination, avertissements) });
  }

  // 6. Référence Futur : une source reprise n'est jamais recréée d'office dans l'Activité actuelle.
  let originesSource = source.originesRetirees;
  let originesDestination = destination.originesRetirees;
  for (const l of deplacees) {
    if (!l.origine) continue;
    if (source.type === "activite") originesSource = [...(originesSource ?? []).filter((c) => !memeCle(c, l.origine!)), { type: l.origine.type, id: l.origine.id }];
    if (destination.type === "activite") {
      if (destination.lignes.some((x) => x.origine && memeCle(x.origine, l.origine!))) {
        blocages.push(`${nomLigne(l)} : cette source de Futur est déjà reprise dans l'Activité actuelle.`);
      }
      originesDestination = (originesDestination ?? []).filter((c) => !memeCle(c, l.origine!));
    }
  }

  // Effets à connaître (le résultat consolidé peut changer : c'est attendu).
  if (traverse) avertissements.push(MESSAGE_RECALCUL);
  if (destination.type === "scenario" && !destination.actif) avertissements.push(MESSAGE_SCENARIO_INACTIF);
  if (source.type === "scenario" && !source.actif && (destination.type === "activite" || destination.actif)) {
    avertissements.push("La ligne quitte un scénario désactivé : elle sera désormais prise en compte dans la projection.");
  }
  if (deplacees.some(estLigneCa)) {
    const surCaTotal = (m: ModeleStrategique) =>
      m.lignes.some((l) => !selection.has(l.id) && l.mode === "calcule" && l.sources?.type === "ca_total" && l.sources.perimetre === "modele") ||
      m.bfr?.sources.type === "ca_total";
    const concernes = [source, destination].filter(surCaTotal);
    if (concernes.length > 0) avertissements.push(`Les calculs sur le CA total de ${concernes.map(nomModele).join(" et de ")} suivront le nouveau périmètre.`);
    if (source.type === "activite" && modeles.some((m) => m.type === "scenario" && m.lignes.some((l) => (l.sources?.perimetre === "activite" && l.sources.type === "ca_total") || (l.cible && l.cible !== "aucune" && l.cible.type === "ca_total")))) {
      avertissements.push("Les scénarios calculés sur le CA total de l'Activité actuelle porteront sur le CA restant.");
    }
  }

  if (blocages.length > 0) return { proposees, blocages, avertissements, resultat: null };

  const nouvelleSource: ModeleStrategique = { ...source, lignes: restantes, ...(source.type === "activite" ? { originesRetirees: originesSource ?? [] } : {}) };
  const nouvelleDestination: ModeleStrategique = {
    ...destination,
    lignes: [...destination.lignes, ...arrivees],
    ...(destination.type === "activite" ? { originesRetirees: originesDestination ?? [] } : {}),
  };

  // Validation complète, comme un enregistrement : TOUS les modèles de la société après déplacement
  // (bases dans d'autres modèles, cycles, références orphelines). Une erreur = rien n'est produit.
  const apres = modeles.map((m) => (m.id === source.id ? nouvelleSource : m.id === destination.id ? nouvelleDestination : m));
  const activiteApres = apres.find((m) => m.type === "activite") ?? null;
  const valides = new Map<string, ModeleStrategique>();
  for (const m of [nouvelleSource, nouvelleDestination, ...apres.filter((x) => x.id !== source.id && x.id !== destination.id)]) {
    const v = validerModele(m, activiteApres, apres);
    if (!v.ok) return { proposees, blocages: [`${nomModele(m)[0].toUpperCase()}${nomModele(m).slice(1)} : ${v.erreur}`], avertissements, resultat: null };
    valides.set(m.id, v.valeur);
  }
  return { proposees, blocages: [], avertissements, resultat: { source: valides.get(source.id)!, destination: valides.get(destination.id)! } };
}
