/**
 * Solde bancaire initial depuis Pennylane (GET /api/external/v2/bank_accounts, scope
 * bank_accounts:readonly). Logique pure, testée : lecture d'un compte, consolidation des comptes
 * sélectionnés, date du relevé.
 *
 * Constat du 26/11/2026 (réponse réelle QANNT comparée à l'affichage Pennylane) :
 *  - `balance` = le solde affiché dans Pennylane, au centime, en texte ("258518.95") ;
 *  - `updated_at` ne date PAS le solde : resté au 06/11 sur un compte synchronisé le 26/11. L'API
 *    publique n'expose aucune date du solde. La date du relevé est donc le jour de la récupération
 *    (à Paris), affichée comme telle — jamais présentée comme un solde en temps réel.
 *
 * Règles (jamais un total partiel ni un zéro par défaut) :
 *  - seuls les comptes dans la devise de Novanta (EUR) s'additionnent ; les autres sont signalés ;
 *  - un compte jamais vu doit être inclus ou exclu par l'utilisateur avant tout total ;
 *  - un compte inclus absent de Pennylane, dans une autre devise ou au solde illisible : erreur ;
 *  - aucun compte inclus : erreur (un total vide n'est pas un solde de 0) ;
 *  - un solde de 0 lu chez Pennylane est un vrai 0.
 */

export const DEVISE_NOVANTA = "EUR";

/** Élément de la liste Pennylane — seuls les champs utilisés ici. */
export interface CompteBancairePennylaneRaw {
  id: number | string;
  name?: string | null;
  currency?: string | null;
  balance?: string | null;
  updated_at?: string | null;
}

export interface CompteBancaire {
  pennylaneId: string;
  nom: string;
  devise: string;
  solde: number | null; // null = absent ou illisible, jamais confondu avec 0
}

/** Choix de l'utilisateur pour un compte : inclus, exclu, ou pas encore décidé (null). */
export interface DecisionCompte {
  pennylaneId: string;
  inclus: boolean | null;
}

export interface LigneSolde {
  pennylaneId: string;
  nom: string;
  devise: string;
  solde: number | null;
}

export type ResultatConsolidation =
  | { statut: "ok"; total: number; inclus: LigneSolde[]; exclus: LigneSolde[]; autresDevises: LigneSolde[] }
  | { statut: "a_decider"; nouveaux: LigneSolde[]; autresDevises: LigneSolde[] }
  | { statut: "erreur"; raison: RaisonEchecSolde; comptes: string[] };

export type RaisonEchecSolde = "compte_absent" | "compte_autre_devise" | "solde_illisible" | "aucun_compte_inclus";

const MONTANT = /^-?\d+(\.\d+)?$/;

/** Solde Pennylane en euros ; null si absent ou illisible (jamais 0 par défaut). */
export function lireSolde(brut: unknown): number | null {
  if (typeof brut !== "string" || !MONTANT.test(brut.trim())) return null;
  const valeur = Number(brut.trim());
  return Number.isFinite(valeur) ? valeur : null;
}

export function compteDepuisPennylane(item: CompteBancairePennylaneRaw): CompteBancaire {
  return {
    pennylaneId: String(item.id),
    nom: (item.name ?? "").trim() || `Compte ${item.id}`,
    // "EUR" : valeur par défaut documentée par Pennylane pour ce champ.
    devise: (item.currency ?? "").trim().toUpperCase() || "EUR",
    solde: lireSolde(item.balance),
  };
}

const ligne = (c: CompteBancaire): LigneSolde => ({ pennylaneId: c.pennylaneId, nom: c.nom, devise: c.devise, solde: c.solde });

export function consoliderSolde(comptes: CompteBancaire[], decisions: DecisionCompte[]): ResultatConsolidation {
  const decisionDe = new Map(decisions.map((d) => [d.pennylaneId, d.inclus]));
  const presents = new Set(comptes.map((c) => c.pennylaneId));

  // Un compte inclus doit toujours être là : sinon, aucun total (jamais partiel en silence).
  const absents = decisions.filter((d) => d.inclus === true && !presents.has(d.pennylaneId)).map((d) => d.pennylaneId);
  if (absents.length > 0) return { statut: "erreur", raison: "compte_absent", comptes: absents };

  const autreDevise = comptes.filter((c) => c.devise !== DEVISE_NOVANTA);
  const inclusAutreDevise = autreDevise.filter((c) => decisionDe.get(c.pennylaneId) === true).map((c) => c.pennylaneId);
  if (inclusAutreDevise.length > 0) return { statut: "erreur", raison: "compte_autre_devise", comptes: inclusAutreDevise };

  const enDevise = comptes.filter((c) => c.devise === DEVISE_NOVANTA);
  const nouveaux = enDevise.filter((c) => (decisionDe.get(c.pennylaneId) ?? null) === null);
  if (nouveaux.length > 0) return { statut: "a_decider", nouveaux: nouveaux.map(ligne), autresDevises: autreDevise.map(ligne) };

  const inclus = enDevise.filter((c) => decisionDe.get(c.pennylaneId) === true);
  if (inclus.length === 0) return { statut: "erreur", raison: "aucun_compte_inclus", comptes: [] };
  const illisibles = inclus.filter((c) => c.solde === null).map((c) => c.pennylaneId);
  if (illisibles.length > 0) return { statut: "erreur", raison: "solde_illisible", comptes: illisibles };

  // Addition en centimes : 0,10 + 0,20 = 0,30 exactement.
  const centimes = inclus.reduce((somme, c) => somme + Math.round((c.solde as number) * 100), 0);
  return {
    statut: "ok",
    total: centimes / 100,
    inclus: inclus.map(ligne),
    exclus: enDevise.filter((c) => decisionDe.get(c.pennylaneId) === false).map(ligne),
    autresDevises: autreDevise.map(ligne),
  };
}

/**
 * Décisions après un choix de l'utilisateur : ses choix (inclure / exclure) remplacent les
 * précédents, seulement pour des comptes connus (déjà vus ou renvoyés par Pennylane) ; les autres
 * décisions sont gardées telles quelles. Jamais une décision effacée en silence.
 */
export function appliquerDecisions(existantes: DecisionCompte[], demandees: DecisionCompte[], idsConnus: ReadonlySet<string>): DecisionCompte[] {
  const resultat = new Map(existantes.map((d) => [d.pennylaneId, d.inclus]));
  for (const d of demandees) {
    if (typeof d.inclus === "boolean" && idsConnus.has(d.pennylaneId)) resultat.set(d.pennylaneId, d.inclus);
  }
  return [...resultat.entries()].map(([pennylaneId, inclus]) => ({ pennylaneId, inclus }));
}

/** Scope bank_accounts:readonly absent : les tokens existants doivent être remplacés. */
export const MESSAGE_SCOPE_SOLDE =
  "Votre token Pennylane ne permet pas de lire les comptes bancaires. Créez dans Pennylane un nouveau token qui inclut l'autorisation bank_accounts:readonly, en plus des autorisations actuelles, puis remplacez-le dans Intégrations. La synchronisation des factures n'est pas concernée.";

/** Date (YYYY-MM-DD) à Paris de l'instant donné : la date du relevé d'un solde récupéré. */
export function dateParisISO(instant: Date): string {
  const parties = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const v = (type: string) => parties.find((p) => p.type === type)?.value ?? "";
  return `${v("year")}-${v("month")}-${v("day")}`;
}

/** Message d'un échec de consolidation, pour l'écran. */
export function messageEchecSolde(raison: RaisonEchecSolde, noms: string[]): string {
  const liste = noms.join(", ");
  switch (raison) {
    case "compte_absent":
      return `Solde non mis à jour : ${noms.length > 1 ? "les comptes inclus" : "le compte inclus"} ${liste} ${noms.length > 1 ? "ne sont" : "n'est"} plus renvoyé${noms.length > 1 ? "s" : ""} par Pennylane. Vérifiez vos comptes dans Pennylane, ou excluez-le du solde.`;
    case "compte_autre_devise":
      return `Solde non mis à jour : ${liste} n'est plus en euros. Excluez-le du solde pour continuer.`;
    case "solde_illisible":
      return `Solde non mis à jour : Pennylane n'a pas renvoyé de solde lisible pour ${liste}.`;
    case "aucun_compte_inclus":
      return "Solde non mis à jour : aucun compte bancaire n'est inclus dans le solde.";
  }
}

// --- Échange cockpit <-> route /api/pennylane/bank-balance ---

/** Un compte tel que l'écran le montre : son solde, sa devise, le choix de l'utilisateur. */
export interface CompteAffiche {
  pennylaneId: string;
  nom: string;
  devise: string;
  solde: number | null;
  inclus: boolean | null; // null = nouveau, à décider
  present: boolean; // false = mémorisé mais plus renvoyé par Pennylane
}

/** Détail enregistré avec un solde Pennylane (cash_settings.balance_accounts). */
export interface DetailSoldePennylane {
  inclus: LigneSolde[];
  exclus: LigneSolde[];
  autresDevises: LigneSolde[];
}

export type ReponseSoldeBancaire =
  | { statut: "mis_a_jour"; solde: number; dateReleve: string; recupereLe: string; detail: DetailSoldePennylane; comptes: CompteAffiche[] }
  | { statut: "a_decider"; comptes: CompteAffiche[] }
  | { statut: "erreur"; code: string; message: string; comptes?: CompteAffiche[] };

/** Origine du solde affiché dans le cockpit (cash_settings.balance_source et suivantes). */
export interface OrigineSolde {
  source: "manual" | "pennylane" | null; // null = saisi avant la synchronisation Pennylane
  recupereLe: string | null; // ISO, instant de la récupération chez Pennylane
  detail: DetailSoldePennylane | null;
}

export const ORIGINE_SOLDE_INCONNUE: OrigineSolde = { source: null, recupereLe: null, detail: null };

/** Liste affichée : comptes renvoyés par Pennylane puis comptes mémorisés absents, chacun avec son choix. */
export function comptesAffiches(comptes: CompteBancaire[], decisions: DecisionCompte[], memorises: { pennylaneId: string; nom: string; devise: string }[]): CompteAffiche[] {
  const decisionDe = new Map(decisions.map((d) => [d.pennylaneId, d.inclus]));
  const presents = new Set(comptes.map((c) => c.pennylaneId));
  return [
    ...comptes.map((c) => ({ ...ligne(c), inclus: decisionDe.get(c.pennylaneId) ?? null, present: true })),
    ...memorises
      .filter((m) => !presents.has(m.pennylaneId))
      .map((m) => ({ pennylaneId: m.pennylaneId, nom: m.nom, devise: m.devise, solde: null, inclus: decisionDe.get(m.pennylaneId) ?? null, present: false })),
  ];
}

/** Origine du solde lue dans cash_settings ; valeurs absentes ou inattendues -> inconnue. */
export function origineDepuisLigne(ligne: Record<string, unknown> | null | undefined): OrigineSolde {
  if (!ligne) return ORIGINE_SOLDE_INCONNUE;
  const source = ligne.balance_source === "manual" || ligne.balance_source === "pennylane" ? ligne.balance_source : null;
  if (source !== "pennylane") return { source, recupereLe: null, detail: null };
  const brut = ligne.balance_accounts as Partial<DetailSoldePennylane> | null;
  const detail =
    brut && Array.isArray(brut.inclus) ? { inclus: brut.inclus, exclus: Array.isArray(brut.exclus) ? brut.exclus : [], autresDevises: Array.isArray(brut.autresDevises) ? brut.autresDevises : [] } : null;
  return { source, recupereLe: typeof ligne.balance_fetched_at === "string" ? ligne.balance_fetched_at : null, detail };
}
