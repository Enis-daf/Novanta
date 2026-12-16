/**
 * Opérateur Novanta : le compte qui accède aux Tâches et Documents de toutes les entreprises, depuis
 * l'espace /novanta. Un seul opérateur, désigné par l'identifiant IMMUABLE de son compte (auth.users.id)
 * dans une variable serveur — jamais par une adresse e-mail, jamais par une valeur envoyée par le
 * navigateur. Indépendant de Novanta Diagnostic.
 *
 * Fail-closed : variable absente, vide ou qui n'est pas un UUID ⇒ aucun opérateur.
 * Variable serveur seulement (pas de préfixe NEXT_PUBLIC_) : elle n'est jamais envoyée au navigateur.
 */

export const VARIABLE_OPERATEUR = "NOVANTA_OPERATEUR_USER_ID";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function estUuid(valeur: unknown): valeur is string {
  return typeof valeur === "string" && UUID.test(valeur);
}

/** Identifiant de l'opérateur, en minuscules ; null si la variable n'est pas un UUID valide. */
export function identifiantOperateur(env: NodeJS.ProcessEnv = process.env): string | null {
  const brut = env[VARIABLE_OPERATEUR];
  if (typeof brut !== "string") return null;
  const valeur = brut.trim().toLowerCase();
  return estUuid(valeur) ? valeur : null;
}

/** Vrai seulement si l'utilisateur de la session est exactement l'opérateur configuré. */
export function estOperateurNovanta(userId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const operateur = identifiantOperateur(env);
  return operateur !== null && typeof userId === "string" && userId.toLowerCase() === operateur;
}
