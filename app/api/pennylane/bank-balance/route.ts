import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/supabaseServer";
import { supabaseAdmin, supabaseAdminConfigured } from "@/lib/supabaseAdmin";
import { getOrCreateCompanyForBilling } from "@/lib/billing";
import { chargerDroitsOrganisation, refusOffre } from "@/lib/offres";
import { obtenirTokenPennylane, resumeErreurSupabaseSansSecret } from "@/lib/pennylaneRepository";
import { CompanyApiTokenCredentialProvider } from "@/lib/pennylaneCredentialProvider";
import { listBankAccounts, PennylaneApiError } from "@/lib/pennylaneClient";
import { cleChiffrementConfiguree } from "@/lib/pennylaneCrypto";
import { messageErreurUtilisationPennylane } from "@/lib/pennylaneMessages";
import {
  appliquerDecisions,
  compteDepuisPennylane,
  comptesAffiches,
  consoliderSolde,
  dateParisISO,
  MESSAGE_SCOPE_SOLDE,
  messageEchecSolde,
  type CompteBancaire,
  type DecisionCompte,
  type ReponseSoldeBancaire,
} from "@/lib/soldeBancaire";

// Solde bancaire initial depuis Pennylane (lecture seule : GET /api/external/v2/bank_accounts).
// Appelée par le cockpit : par le bouton « Synchroniser Pennylane », une fois les factures et leurs
// statuts Payée enregistrés, et par le choix des comptes. Le jeton reste côté serveur ; tout est
// borné à la société de l'utilisateur connecté.
//
// Ordre : lire les comptes chez Pennylane -> mémoriser les comptes vus et les choix envoyés ->
// consolider (lib/soldeBancaire.ts). Le couple solde / date du relevé n'est écrit qu'en cas de
// succès complet, en une seule écriture. Toute erreur (Pennylane injoignable, scope absent, compte
// inclus disparu, nouveau compte à décider, solde illisible) laisse le solde enregistré intact :
// jamais un zéro, jamais un total partiel. Date du relevé = jour de la récupération à Paris :
// l'API n'expose aucune date du solde (constat du 26/11/2026, voir lib/soldeBancaire.ts).

export const maxDuration = 60;

interface LigneCompte {
  pennylane_account_id: string;
  name: string;
  currency: string;
  included: boolean | null;
}

const reponse = (corps: ReponseSoldeBancaire, status = 200) => NextResponse.json(corps, { status });

export async function POST(req: NextRequest) {
  if (!supabaseAdminConfigured || !supabaseAdmin || !cleChiffrementConfiguree()) {
    console.error("[pennylane/bank-balance] config serveur manquante");
    return NextResponse.json({ error: "Configuration serveur incomplète." }, { status: 500 });
  }
  const auth = await requireUser(req);
  if (!auth) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });

  let corps: { decisions?: unknown };
  try {
    corps = await req.json();
  } catch {
    corps = {};
  }
  const demandees: DecisionCompte[] = Array.isArray(corps.decisions)
    ? corps.decisions
        .filter((d): d is { pennylaneId: string; inclus: boolean } => !!d && typeof d.pennylaneId === "string" && typeof d.inclus === "boolean")
        .slice(0, 200)
        .map((d) => ({ pennylaneId: d.pennylaneId, inclus: d.inclus }))
    : [];

  let companyId: string;
  try {
    const company = await getOrCreateCompanyForBilling(auth.supabase, auth.user);
    if (!company?.id) return NextResponse.json({ error: "Société introuvable." }, { status: 500 });
    // Route du cockpit Futur (projection de trésorerie) : réservée aux offres qui l'incluent.
    if (!(await chargerDroitsOrganisation(auth.supabase, company.id)).capacites.canViewForecast) {
      return NextResponse.json(refusOffre("canViewForecast"), { status: 403 });
    }
    companyId = company.id;
  } catch (erreur) {
    console.error(`[pennylane/bank-balance] échec de résolution de la société pour l'utilisateur ${auth.user.id}`, erreur);
    return NextResponse.json({ error: "Société introuvable." }, { status: 500 });
  }

  let token: string | null;
  try {
    token = await obtenirTokenPennylane(supabaseAdmin, companyId);
  } catch (erreur) {
    console.error(`[pennylane/bank-balance] lecture du credential échouée ${resumeErreurSupabaseSansSecret(erreur)}`);
    return NextResponse.json({ error: "Configuration serveur incomplète." }, { status: 500 });
  }
  if (!token) return reponse({ statut: "erreur", code: "non_connecte", message: "Aucune connexion Pennylane enregistrée." }, 404);

  // 1. Comptes chez Pennylane. Échec : rien n'est écrit, le solde enregistré reste.
  let comptes: CompteBancaire[];
  const recupereLe = new Date();
  try {
    comptes = (await listBankAccounts(new CompanyApiTokenCredentialProvider(token))).map(compteDepuisPennylane);
  } catch (erreur) {
    if (erreur instanceof PennylaneApiError) {
      console.warn(`[pennylane/bank-balance] company=${companyId} échec Pennylane reason=${erreur.reason}`);
      const message = erreur.reason === "insufficient_scope" ? MESSAGE_SCOPE_SOLDE : messageErreurUtilisationPennylane(erreur.reason, erreur.endpoint);
      return reponse({ statut: "erreur", code: erreur.reason === "insufficient_scope" ? "scope" : erreur.reason, message });
    }
    console.error("[pennylane/bank-balance] réponse Pennylane inattendue", erreur instanceof Error ? erreur.message : "");
    return reponse({ statut: "erreur", code: "reponse_inattendue", message: "Réponse Pennylane inattendue : solde non mis à jour." });
  }

  // 2. Comptes mémorisés et choix de l'utilisateur.
  const { data: lignes, error: erreurLecture } = await supabaseAdmin
    .from("pennylane_bank_accounts")
    .select("pennylane_account_id, name, currency, included")
    .eq("company_id", companyId);
  if (erreurLecture) {
    console.error(`[pennylane/bank-balance] lecture des comptes impossible ${resumeErreurSupabaseSansSecret(erreurLecture)}`);
    return reponse({ statut: "erreur", code: "stockage", message: "Comptes bancaires illisibles dans Novanta : solde non mis à jour." });
  }
  const memorises = (lignes ?? []) as LigneCompte[];
  const connus = new Set([...memorises.map((l) => l.pennylane_account_id), ...comptes.map((c) => c.pennylaneId)]);
  const decisions = appliquerDecisions(
    memorises.map((l) => ({ pennylaneId: l.pennylane_account_id, inclus: l.included })),
    demandees,
    connus
  );
  const decisionDe = new Map(decisions.map((d) => [d.pennylaneId, d.inclus]));
  const affiches = comptesAffiches(
    comptes,
    decisions,
    memorises.map((l) => ({ pennylaneId: l.pennylane_account_id, nom: l.name, devise: l.currency }))
  );

  // 3. Mémoriser les comptes vus (nom, devise, dernier solde) et les choix : jamais de suppression.
  const maintenant = recupereLe.toISOString();
  const aEcrire = [
    ...comptes.map((c) => ({
      company_id: companyId,
      pennylane_account_id: c.pennylaneId,
      name: c.nom,
      currency: c.devise,
      included: decisionDe.get(c.pennylaneId) ?? null,
      last_balance: c.solde,
      last_seen_at: maintenant,
      updated_at: maintenant,
    })),
    // Comptes mémorisés absents de Pennylane : seul un choix explicite les modifie.
    ...memorises
      .filter((l) => !comptes.some((c) => c.pennylaneId === l.pennylane_account_id) && demandees.some((d) => d.pennylaneId === l.pennylane_account_id))
      .map((l) => ({
        company_id: companyId,
        pennylane_account_id: l.pennylane_account_id,
        name: l.name,
        currency: l.currency,
        included: decisionDe.get(l.pennylane_account_id) ?? null,
        updated_at: maintenant,
      })),
  ];
  for (const ligne of aEcrire) {
    const { error } = await supabaseAdmin.from("pennylane_bank_accounts").upsert(ligne, { onConflict: "company_id,pennylane_account_id" });
    if (error) {
      console.error(`[pennylane/bank-balance] écriture des comptes impossible ${resumeErreurSupabaseSansSecret(error)}`);
      return reponse({ statut: "erreur", code: "stockage", message: "Choix des comptes non enregistré : solde non mis à jour.", comptes: affiches });
    }
  }

  // 4. Consolidation : le solde n'est écrit qu'en cas de succès complet.
  const resultat = consoliderSolde(comptes, decisions);
  console.log(
    `[pennylane/bank-balance] company=${companyId} comptes=${comptes.length} decisions_envoyees=${demandees.length} statut=${resultat.statut}${resultat.statut === "erreur" ? ` raison=${resultat.raison}` : ""}`
  );
  if (resultat.statut === "a_decider") return reponse({ statut: "a_decider", comptes: affiches });
  if (resultat.statut === "erreur") {
    const noms = resultat.comptes.map((id) => affiches.find((c) => c.pennylaneId === id)?.nom ?? id);
    return reponse({ statut: "erreur", code: resultat.raison, message: messageEchecSolde(resultat.raison, noms), comptes: affiches });
  }

  const detail = { inclus: resultat.inclus, exclus: resultat.exclus, autresDevises: resultat.autresDevises };
  const dateReleve = dateParisISO(recupereLe);
  const { error: erreurSolde } = await supabaseAdmin.from("cash_settings").upsert(
    {
      company_id: companyId,
      solde_initial: resultat.total,
      date_releve: dateReleve,
      balance_source: "pennylane",
      balance_fetched_at: maintenant,
      balance_accounts: detail,
      updated_at: maintenant,
    },
    { onConflict: "company_id" }
  );
  if (erreurSolde) {
    console.error(`[pennylane/bank-balance] écriture du solde impossible ${resumeErreurSupabaseSansSecret(erreurSolde)}`);
    return reponse({ statut: "erreur", code: "stockage", message: "Solde non enregistré dans Novanta : le solde précédent est conservé.", comptes: affiches });
  }
  return reponse({ statut: "mis_a_jour", solde: resultat.total, dateReleve, recupereLe: maintenant, detail, comptes: affiches });
}
