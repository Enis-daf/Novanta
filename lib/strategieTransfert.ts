import { referencesActiviteRompues, validerModele } from "./strategieApi";
import type { CleOrigine } from "./strategieImportFutur";
import { cibleDe, estLigneCa, LigneStrategique, ModeleStrategique } from "./strategieMoteur";

// Déplacement de lignes entre modèles du Long terme (Activité actuelle ↔ scénarios, scénario ↔
// scénario). Fonctions pures, partagées par l'écran (aperçu) et l'API (seule à écrire).
//
// Un DÉPLACEMENT, pas une copie : la ligne garde son identifiant et tous ses paramètres, quitte sa
// source et rejoint sa destination ; une entrée reste une entrée, une sortie une sortie. Rien n'est
// déplacé sans figurer dans la sélection : les lignes liées sont PROPOSÉES (cases visibles), jamais
// ajoutées en silence. Une référence qui ne peut pas suivre sans ambiguïté bloque le déplacement,
// avec une explication. Le résultat est validé comme un enregistrement (validerModele, références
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

  // 1. Bases dont une ligne déplacée a besoin, restées dans la source.
  for (const l of deplacees) {
    for (const id of dependancesInternes(l)) {
      if (selection.has(id)) continue;
      const base = source.lignes.find((x) => x.id === id);
      if (!base) continue; // référence déjà absente : signalée par le moteur, refusée par la validation
      const role = l.repartitionRef === id ? "répartition" : "base";
      proposer(base, `${role} de ${nomLigne(l)}`);
      blocages.push(`${nomLigne(l)} a besoin de ${nomLigne(base)} (${role}) : déplacez-les ensemble.`);
    }
  }

  // 2. Lignes restantes qui s'appuient sur une ligne déplacée.
  for (const z of restantes) {
    const deps = dependancesInternes(z);
    const touchees = deps.filter((id) => selection.has(id));
    if (touchees.length === 0) continue;
    const autres = deps.filter((id) => !selection.has(id) && id !== z.id);
    const libelles = touchees.map((id) => nomLigne(source.lignes.find((x) => x.id === id)!)).join(", ");
    if (autres.length > 0) {
      // Charge partagée : elle dépend aussi de lignes qui restent. Jamais déplacée d'office.
      const reste = autres.map((id) => source.lignes.find((x) => x.id === id)).filter((x): x is LigneStrategique => !!x);
      blocages.push(`${nomLigne(z)} s'appuie sur ${libelles} et aussi sur ${reste.map(nomLigne).join(", ")}, qui reste${reste.length > 1 ? "nt" : ""} : modifiez d'abord sa base.`);
    } else {
      proposer(z, `dépend de ${libelles}`);
      blocages.push(`${nomLigne(z)} s'appuie sur ${libelles} : déplacez-la aussi, ou modifiez d'abord sa base.`);
    }
  }

  // 3. BFR de la source calculé sur une ligne déplacée : il reste au modèle, jamais déplacé.
  if (source.bfr?.sources.type === "lignes" && source.bfr.sources.ids.some((id) => selection.has(id))) {
    blocages.push(`Le BFR de ${nomModele(source)} est calculé sur ${deplacees.filter((l) => source.bfr!.sources.ids.includes(l.id)).map(nomLigne).join(", ")} : retirez-la d'abord de sa base.`);
  }

  // 4. Activité actuelle : lignes qui servent de base ou de CA modifié à un scénario.
  if (source.type === "activite") {
    for (const scenario of modeles) {
      if (scenario.type !== "scenario") continue;
      for (const l of scenario.lignes) {
        const touchees = referencesActivite(l).filter((id) => selection.has(id));
        if (touchees.length === 0) continue;
        blocages.push(`${nomLigne(l)} (scénario « ${scenario.nom.trim() || "sans nom"} ») s'appuie sur ${touchees.map((id) => nomLigne(source.lignes.find((x) => x.id === id)!)).join(", ")} : modifiez d'abord ce scénario.`);
      }
    }
  }

  // 5. Conversion de chaque ligne vers la destination.
  const arrivees: LigneStrategique[] = [];
  for (const l of deplacees) {
    const c = convertir(l, source, destination, activite);
    if ("blocage" in c) blocages.push(c.blocage);
    else arrivees.push(c.ligne);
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

  // Validation complète, comme un enregistrement : les deux modèles, puis les scénarios qui
  // s'appuient sur l'Activité actuelle si elle change. Une erreur = rien n'est produit.
  const apres = modeles.map((m) => (m.id === source.id ? nouvelleSource : m.id === destination.id ? nouvelleDestination : m));
  const activiteApres = apres.find((m) => m.type === "activite") ?? null;
  const valides = new Map<string, ModeleStrategique>();
  for (const m of [nouvelleSource, nouvelleDestination]) {
    const v = validerModele(m, activiteApres);
    if (!v.ok) return { proposees, blocages: [`${nomModele(m)[0].toUpperCase()}${nomModele(m).slice(1)} : ${v.erreur}`], avertissements, resultat: null };
    valides.set(m.id, v.valeur);
  }
  if (source.type === "activite" || destination.type === "activite") {
    const rompue = activiteApres ? referencesActiviteRompues(activiteApres, apres) : null;
    if (rompue) return { proposees, blocages: [rompue], avertissements, resultat: null };
    for (const m of apres) {
      if (m.type !== "scenario" || valides.has(m.id)) continue;
      const v = validerModele(m, activiteApres);
      if (!v.ok) return { proposees, blocages: [`Le scénario « ${m.nom} » ne serait plus valide : ${v.erreur}`], avertissements, resultat: null };
    }
  }
  return { proposees, blocages: [], avertissements, resultat: { source: valides.get(source.id)!, destination: valides.get(destination.id)! } };
}
