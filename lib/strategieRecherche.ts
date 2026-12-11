// Recherche dans les hypothèses du Long terme (Situation de base et scénarios) : un filtre STRICTEMENT
// visuel. Ce module ne reçoit que des libellés et ne rend que des identifiants à afficher : il ne
// modifie jamais une ligne, et rien de ce qu'il renvoie n'est transmis au moteur, à la persistance
// ni à l'export — ceux-ci lisent toujours le modèle complet.

import type { DirectionLigne, LigneStrategique } from "./strategieMoteur";

/** Texte comparable : sans accents, sans casse, espaces superflus réduits. */
export function normaliserRecherche(texte: string): string {
  return texte
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Recherche partielle : la requête (normalisée) est contenue dans le libellé (normalisé). */
export function libelleCorrespond(libelle: string, requete: string): boolean {
  const r = normaliserRecherche(requete);
  return r === "" || normaliserRecherche(libelle).includes(r);
}

export interface RubriqueFiltree {
  total: number; // lignes de la rubrique
  resultats: number; // lignes affichées
  visibles: Set<string>;
}

export interface EtatRecherche {
  active: boolean;
  rubriques: Record<DirectionLigne, RubriqueFiltree>;
  aucunResultat: boolean;
}

/**
 * Lignes à afficher par rubrique. `maintenues` : lignes modifiées pendant la recherche, gardées
 * visibles même si leur nouveau libellé ne correspond plus (aucune ligne ne disparaît sous les
 * doigts de l'utilisateur).
 */
export function filtrerLignes(lignes: readonly Pick<LigneStrategique, "id" | "direction" | "libelle">[], requete: string, maintenues: ReadonlySet<string> = new Set()): EtatRecherche {
  const active = normaliserRecherche(requete) !== "";
  const rubrique = (direction: DirectionLigne): RubriqueFiltree => {
    const propres = lignes.filter((l) => l.direction === direction);
    const visibles = new Set(propres.filter((l) => !active || maintenues.has(l.id) || libelleCorrespond(l.libelle, requete)).map((l) => l.id));
    return { total: propres.length, resultats: visibles.size, visibles };
  };
  const rubriques = { entree: rubrique("entree"), sortie: rubrique("sortie") };
  return { active, rubriques, aucunResultat: active && rubriques.entree.resultats + rubriques.sortie.resultats === 0 };
}

/** « 2 résultats sur 8 » (affiché à côté du titre de la rubrique pendant une recherche). */
export function libelleResultats(r: RubriqueFiltree): string {
  return `${r.resultats} résultat${r.resultats > 1 ? "s" : ""} sur ${r.total}`;
}

/**
 * Lignes maintenues visibles : réinitialisées à chaque changement de requête ; s'enrichissent des
 * lignes modifiées (nouvel objet) ou ajoutées depuis le rendu précédent, tant que la requête reste
 * la même. Fonction pure : l'appelant conserve l'état précédent (référence React).
 */
export function lignesMaintenues(
  precedent: { requete: string; lignes: readonly LigneStrategique[]; ids: ReadonlySet<string> },
  requete: string,
  lignes: readonly LigneStrategique[]
): { requete: string; lignes: readonly LigneStrategique[]; ids: ReadonlySet<string> } {
  if (normaliserRecherche(requete) !== normaliserRecherche(precedent.requete)) return { requete, lignes, ids: new Set() };
  if (lignes === precedent.lignes) return precedent;
  const avant = new Map(precedent.lignes.map((l) => [l.id, l]));
  const ids = new Set(precedent.ids);
  for (const l of lignes) if (avant.get(l.id) !== l) ids.add(l.id);
  return { requete, lignes, ids };
}

/**
 * Rubrique repliée ? Hors recherche : la préférence de l'utilisateur (`replies`). Pendant une
 * recherche : dépliée si elle contient des résultats (sauf repli demandé pendant cette recherche,
 * `repliesRecherche`), repliée sinon. La préférence `replies` n'est jamais lue pour la recherche ni
 * modifiée par elle : effacer la recherche la restaure telle quelle.
 */
export function rubriqueRepliee(direction: DirectionLigne, etat: EtatRecherche, replies: ReadonlySet<DirectionLigne>, repliesRecherche: ReadonlySet<DirectionLigne>): boolean {
  if (!etat.active) return replies.has(direction);
  return etat.rubriques[direction].resultats === 0 || repliesRecherche.has(direction);
}
