import type { SupabaseClient } from "@supabase/supabase-js";

// Offres commerciales de Novanta et droits qui en découlent. SEUL endroit où l'on sait ce que
// contient une offre : les écrans et les routes ne demandent qu'une capacité (« puis-je afficher
// le BFR ? »), jamais « suis-je en Pilotage ? ».
//
// Chaîne : organisation (companies.plan, plan_override, plan_override_until — voir
// supabase/migrations/20261028_organization_plan.sql — et l'essai Stripe) -> offre effective ->
// capacités -> accès.
// Les rôles utilisateur n'entrent pas ici : l'offre appartient à l'organisation.

// Ordre croissant : sert à trouver l'offre minimale qui ouvre une capacité.
export const OFFRES = ["essential", "forecast", "steering"] as const;
export type Offre = (typeof OFFRES)[number];

export const LIBELLES_OFFRES: Record<Offre, string> = {
  essential: "Essentiel",
  forecast: "Prévision",
  steering: "Pilotage",
};

// Repli pour une valeur absente ou inattendue : l'offre la plus restreinte, jamais une offre
// supérieure par défaut (fail-closed). La base l'empêche déjà (NOT NULL + CHECK).
export const OFFRE_DE_REPLI: Offre = "essential";

export const CAPACITES = [
  "canViewReporting",
  "canViewForecast",
  "canViewVarianceAnalysis",
  "canViewWorkingCapital",
  "canViewDSO",
  "canViewDPO",
  "canViewActions",
  "canViewProbabilisticForecast",
  "canViewStrategicScenarios",
  "canViewTasks",
  "canViewDocuments",
] as const;
export type Capacite = (typeof CAPACITES)[number];
export type Capacites = Record<Capacite, boolean>;

// LA matrice. Déplacer une capacité d'une offre à l'autre se fait ici, sans migration : les
// organisations ne stockent que leur offre.
//  - canViewReporting        : module Passé, onglets de reporting (Général -> Cash flow).
//  - canViewForecast         : module Futur (projection de trésorerie, fiabilité de la projection).
//  - canViewVarianceAnalysis : onglet « Analyse d'écarts » du module Passé.
//  - canViewWorkingCapital   : onglet « BFR » du module Passé.
//  - canViewDSO / canViewDPO : Délai clients / Délai fournisseurs de l'onglet BFR (cartouche,
//    distribution, courbe, export PDF) ; s'affichent dans cet onglet, donc requièrent aussi le BFR.
//  - canViewActions          : module Action.
//  - canViewProbabilisticForecast : onglet « Perspectives pondérées » de Futur — prévision
//    probabiliste (simulations, fourchettes, risque de passer sous zéro, délais de paiement
//    appris de l'historique, besoin de financement). Calcul serveur seulement
//    (app/api/futur/probabiliste), revérifié à chaque appel ; requiert aussi canViewForecast.
//  - canViewStrategicScenarios : onglet « Stratégique » de Futur — Activité actuelle et scénarios
//    à 1 / 3 / 5 ans, et leur contribution au cockpit. Hypothèses lues et écrites par
//    app/api/strategique seulement, offre revérifiée à chaque appel ; requiert aussi canViewForecast.
//  - canViewTasks / canViewDocuments : onglet « Tâches » d'Action et bibliothèque « Documents » de
//    l'entreprise. Lus et écrits par des routes serveur seulement (lib/espaceClientAcces.ts), offre
//    revérifiée à chaque appel.
const OFFRES_PAR_CAPACITE: Record<Capacite, readonly Offre[]> = {
  canViewReporting: ["essential", "forecast", "steering"],
  canViewForecast: ["forecast", "steering"],
  canViewVarianceAnalysis: ["forecast", "steering"],
  canViewWorkingCapital: ["forecast", "steering"],
  canViewDSO: ["steering"],
  canViewDPO: ["steering"],
  canViewActions: ["steering"],
  canViewProbabilisticForecast: ["steering"],
  canViewStrategicScenarios: ["steering"],
  canViewTasks: ["steering"],
  canViewDocuments: ["steering"],
};

export function estOffre(valeur: unknown): valeur is Offre {
  return typeof valeur === "string" && (OFFRES as readonly string[]).includes(valeur);
}

export function capacitesDeLOffre(offre: Offre): Capacites {
  const capacites = {} as Capacites;
  for (const capacite of CAPACITES) capacites[capacite] = OFFRES_PAR_CAPACITE[capacite].includes(offre);
  return capacites;
}

// Offre la plus basse qui ouvre la capacité : c'est elle qu'on nomme à l'utilisateur.
export function offreMinimale(capacite: Capacite): Offre {
  return OFFRES.find((offre) => OFFRES_PAR_CAPACITE[capacite].includes(offre)) ?? OFFRES[OFFRES.length - 1];
}

export function messageOffreRequise(capacite: Capacite): string {
  return `Disponible avec l'offre ${LIBELLES_OFFRES[offreMinimale(capacite)]}`;
}

// Colonnes de companies telles que lues en base, non encore validées.
export interface OffreOrganisationBrute {
  plan?: unknown;
  plan_override?: unknown;
  plan_override_until?: unknown;
  // Essai Stripe (écrits par app/api/stripe/webhook) : pendant un essai, la fin de période Stripe
  // est la fin de l'essai.
  subscription_status?: unknown;
  subscription_current_period_end?: unknown;
  // Offre payante en cours (abonnement Stripe actif, ou accès ouvert à la main par Novanta). false :
  // aucune offre payante, l'organisation utilise Essentiel — jamais un blocage du produit.
  access_enabled?: unknown;
}

// Offre accordée pendant un essai actif : l'essai n'est pas un niveau à part, il ouvre Pilotage.
export const OFFRE_ESSAI: Offre = "steering";

export interface DroitsOrganisation {
  // Offre contractuelle : companies.plan, après repli éventuel ; Essentiel sans offre payante en cours.
  offreContractuelle: Offre;
  // Offre qui détermine les droits : l'override s'il est valide, sinon Pilotage pendant un essai
  // actif, sinon l'offre contractuelle.
  offreEffective: Offre;
  overrideActif: boolean;
  essaiActif: boolean;
  capacites: Capacites;
}

// Un override n'est retenu que s'il porte une offre connue ET que son échéance, si elle existe, est
// une date lisible encore à venir. Toute autre forme est ignorée : jamais d'accès supplémentaire
// sur une valeur douteuse.
function overrideValide(brute: OffreOrganisationBrute, maintenant: Date): Offre | null {
  if (!estOffre(brute.plan_override)) return null;
  const jusquAu = brute.plan_override_until;
  if (jusquAu === null || jusquAu === undefined) return brute.plan_override;
  if (typeof jusquAu !== "string") return null;
  const fin = new Date(jusquAu).getTime();
  if (Number.isNaN(fin) || fin <= maintenant.getTime()) return null;
  return brute.plan_override;
}

// Essai actif : statut Stripe exactement "trialing" ET fin d'essai lisible encore à venir. La date
// fait foi même si le webhook de fin d'essai n'est pas encore arrivé : l'essai s'éteint de lui-même
// à l'échéance, sans intervention. Sans date lisible, pas d'essai (jamais d'accès sur une valeur
// douteuse).
function essaiEnCours(brute: OffreOrganisationBrute, maintenant: Date): boolean {
  if (brute.subscription_status !== "trialing") return false;
  if (typeof brute.subscription_current_period_end !== "string") return false;
  const fin = new Date(brute.subscription_current_period_end).getTime();
  return !Number.isNaN(fin) && fin > maintenant.getTime();
}

// Priorité : override manuel de Novanta (décision explicite, y compris pour montrer une offre
// inférieure en démo) > essai actif > offre contractuelle. Ni l'essai ni l'override ne modifient
// companies.plan : à leur fin, l'organisation retrouve son offre contractuelle.
// Sans offre payante en cours (access_enabled = false, ex. nouvelle société ou abonnement terminé),
// l'offre contractuelle est Essentiel, gratuite : companies.plan (Pilotage par défaut) n'ouvre rien.
export function droitsOrganisation(brute: OffreOrganisationBrute, maintenant: Date = new Date()): DroitsOrganisation {
  const offreContractuelle =
    brute.access_enabled === false ? "essential" : estOffre(brute.plan) ? brute.plan : OFFRE_DE_REPLI;
  const override = overrideValide(brute, maintenant);
  const essaiActif = override === null && essaiEnCours(brute, maintenant);
  const offreEffective = override ?? (essaiActif ? OFFRE_ESSAI : offreContractuelle);
  return {
    offreContractuelle,
    offreEffective,
    overrideActif: override !== null,
    essaiActif,
    capacites: capacitesDeLOffre(offreEffective),
  };
}

// Lit l'offre de l'organisation avec le client de l'appelant (navigateur ou route serveur scopée à
// l'utilisateur) : la RLS de companies ne laisse lire que sa propre société. Une société illisible
// est une erreur, jamais un droit par défaut — à l'appelant d'appliquer son comportement fail-closed.
export async function chargerDroitsOrganisation(
  supabase: SupabaseClient,
  organizationId: string,
  maintenant: Date = new Date()
): Promise<DroitsOrganisation> {
  const { data, error } = await supabase
    .from("companies")
    .select("plan, plan_override, plan_override_until, subscription_status, subscription_current_period_end, access_enabled")
    .eq("id", organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Offre de l'organisation illisible.");
  return droitsOrganisation(data, maintenant);
}

export const CODE_OFFRE_REQUISE = "offre_requise";

// Corps de la réponse 403 des routes serveur quand l'offre ne couvre pas la capacité.
export function refusOffre(capacite: Capacite): { error: string; code: string; offreRequise: Offre } {
  return { error: `${messageOffreRequise(capacite)}.`, code: CODE_OFFRE_REQUISE, offreRequise: offreMinimale(capacite) };
}
