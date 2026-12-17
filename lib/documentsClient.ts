// Espace client · Documents, côté navigateur : appels /api/documents et import d'un fichier en trois
// temps (ouverture du dépôt par le serveur, envoi direct vers l'espace de stockage privé avec le jeton
// reçu, contrôle du contenu par le serveur). Le navigateur ne choisit ni la société, ni le chemin.
import { supabase } from "./supabaseClient";
import { creerAppel, type AppelTaches } from "./tachesAffichage";
import { controlerFichierDeclare, type DocumentBibliotheque } from "./documents";

const jeton = async () => (await supabase?.auth.getSession())?.data.session?.access_token ?? null;

const MESSAGES: Record<number, string> = {
  401: "Votre session a expiré : reconnectez-vous.",
  403: "Votre offre n'inclut pas la bibliothèque de documents.",
  404: "Élément introuvable : il a peut-être été supprimé.",
};

export function creerAppelDocuments(): AppelTaches {
  return creerAppel("/api/documents", jeton, fetch, MESSAGES);
}

export type ResultatImport = { ok: true; document: DocumentBibliotheque } | { ok: false; nom: string; erreur: string };

/** Importe un fichier dans un dossier (null = racine de la bibliothèque). */
export async function importerFichier(appel: AppelTaches, fichier: File, dossier: string | null): Promise<ResultatImport> {
  const nom = fichier.name;
  const motif = controlerFichierDeclare(nom, fichier.size);
  if (motif) return { ok: false, nom, erreur: motif };
  if (!supabase) return { ok: false, nom, erreur: "Configuration incomplète." };

  const depot = await appel<{ id: string; chemin: string; jeton: string; mime: string }>("/depot", {
    methode: "POST",
    corps: { nom, taille: fichier.size, dossier },
  });
  if (!depot.ok) return { ok: false, nom, erreur: depot.erreur };

  const envoi = await supabase.storage
    .from("documents")
    .uploadToSignedUrl(depot.donnees.chemin, depot.donnees.jeton, fichier, { contentType: depot.donnees.mime, upsert: false });
  // Un envoi interrompu laisse un dépôt en attente, retiré par la purge quotidienne.
  if (envoi.error) return { ok: false, nom, erreur: "L'envoi du fichier a échoué. Réessayez." };

  const confirmation = await appel<{ document: DocumentBibliotheque | null }>(`/${depot.donnees.id}/confirmer`, { methode: "POST" });
  if (!confirmation.ok) return { ok: false, nom, erreur: confirmation.erreur };
  if (!confirmation.donnees.document) return { ok: false, nom, erreur: "Le document n'a pas pu être relu." };
  return { ok: true, document: confirmation.donnees.document };
}

/** URL signée (60 s) d'aperçu ou de téléchargement. */
export async function lienDocument(appel: AppelTaches, id: string, mode: "apercu" | "telechargement"): Promise<{ ok: true; url: string } | { ok: false; erreur: string }> {
  const r = await appel<{ url: string }>(`/${id}/lien?mode=${mode}`);
  return r.ok ? { ok: true, url: r.donnees.url } : { ok: false, erreur: r.erreur };
}

/** Lance le téléchargement d'un document (pièce jointe servie par le stockage). */
export async function telecharger(appel: AppelTaches, id: string): Promise<string | null> {
  const r = await lienDocument(appel, id, "telechargement");
  if (!r.ok) return r.erreur;
  const a = document.createElement("a");
  a.href = r.url;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  return null;
}
