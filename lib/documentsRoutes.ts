// Espace client · Documents : traitements des routes /api/documents et des liens depuis une tâche
// (/api/taches/[id]/documents). Les fichiers app/api/** ne font que déléguer ici, ce qui permet de
// tester chaque route avec un contrôle d'accès simulé.
import { NextRequest, NextResponse } from "next/server";
import {
  controlerContenu,
  estUuidDocument,
  lireFiltreDocuments,
  validerCreationDossier,
  validerDepot,
  validerLienDocument,
  validerModificationDocument,
  validerRenommageDossier,
  type Extension,
} from "./documents";
import {
  documentsDeLaTache,
  ecrireDocuments,
  empreinteSha256,
  ErreurDocuments,
  exigerEcriture,
  lireBibliotheque,
  lireCorpsDocuments,
  lireDocument,
  listerDocuments,
  lireObjet,
  reponseErreur,
  routeDocuments,
  supprimerObjets,
  urlDeDepot,
  urlSignee,
} from "./documentsServeur";
import { routeTaches } from "./tachesServeur";

type Controle = Parameters<typeof routeDocuments>[4];
type ControleTaches = Parameters<typeof routeTaches>[4];

const invalide = (erreur: string) => NextResponse.json({ error: erreur }, { status: 400 });
const introuvable = (quoi = "Document introuvable.") => NextResponse.json({ error: quoi }, { status: 404 });
const fait = () => NextResponse.json({ ok: true });

// ---------------------------------------------------------------------------------------------
// Bibliothèque et dossiers
// ---------------------------------------------------------------------------------------------

/** GET /api/documents/bibliotheque : dossiers, derniers ajouts, droit d'écriture. */
export function bibliotheque(req: NextRequest, controle?: Controle) {
  return routeDocuments(req, "lecture", "documents/bibliotheque", async (ctx) => NextResponse.json(await lireBibliotheque(ctx)), controle);
}

/** GET /api/documents?dossier=<id|racine> ou ?q=<texte> : documents d'un dossier, ou recherche par nom. */
export function listeDocuments(req: NextRequest, controle?: Controle) {
  return routeDocuments(
    req,
    "lecture",
    "documents/liste",
    async (ctx) => {
      const filtre = lireFiltreDocuments(req.nextUrl.searchParams);
      if (!filtre.ok) return invalide(filtre.erreur);
      return NextResponse.json(await listerDocuments(ctx, filtre.valeur));
    },
    controle
  );
}

/** POST /api/documents/dossiers : { nom, parent? }. */
export function creerDossier(req: NextRequest, controle?: Controle) {
  return routeDocuments(
    req,
    "ecriture",
    "documents/dossiers",
    async (ctx) => {
      exigerEcriture(ctx);
      const v = validerCreationDossier(await lireCorpsDocuments(req));
      if (!v.ok) return invalide(v.erreur);
      const id = await ecrireDocuments<string>(ctx, "documents_dossier_creer", { p_parent: v.valeur.parent, p_nom: v.valeur.nom });
      return NextResponse.json({ id }, { status: 201 });
    },
    controle
  );
}

/** PATCH /api/documents/dossiers/[id] : { nom }. */
export function renommerDossier(req: NextRequest, id: string, controle?: Controle) {
  return routeDocuments(
    req,
    "ecriture",
    "documents/dossiers",
    async (ctx) => {
      exigerEcriture(ctx);
      if (!estUuidDocument(id)) return introuvable("Dossier introuvable.");
      const v = validerRenommageDossier(await lireCorpsDocuments(req));
      if (!v.ok) return invalide(v.erreur);
      await ecrireDocuments(ctx, "documents_dossier_renommer", { p_dossier: id, p_nom: v.valeur });
      return fait();
    },
    controle
  );
}

/** DELETE /api/documents/dossiers/[id] : dossier vide seulement. */
export function supprimerDossier(req: NextRequest, id: string, controle?: Controle) {
  return routeDocuments(
    req,
    "ecriture",
    "documents/dossiers",
    async (ctx) => {
      exigerEcriture(ctx);
      if (!estUuidDocument(id)) return introuvable("Dossier introuvable.");
      await ecrireDocuments(ctx, "documents_dossier_supprimer", { p_dossier: id });
      return fait();
    },
    controle
  );
}

// ---------------------------------------------------------------------------------------------
// Dépôt
// ---------------------------------------------------------------------------------------------

/**
 * POST /api/documents/depot : { nom, taille, dossier? }. Ouvre le dépôt (ligne en attente, chemin
 * généré par la base) et renvoie le jeton d'envoi direct vers le stockage, avec le type MIME imposé.
 */
export function ouvrirDepot(req: NextRequest, controle?: Controle) {
  return routeDocuments(
    req,
    "ecriture",
    "documents/depot",
    async (ctx) => {
      exigerEcriture(ctx);
      const v = validerDepot(await lireCorpsDocuments(req));
      if (!v.ok) return invalide(v.erreur);
      const depot = await ecrireDocuments<{ id: string; chemin: string; mime: string }>(ctx, "documents_depot_ouvrir", {
        p_dossier: v.valeur.dossier,
        p_nom: v.valeur.nom,
        p_extension: v.valeur.extension,
        p_taille: v.valeur.taille,
      });
      const { jeton } = await urlDeDepot(ctx.admin, depot.chemin);
      return NextResponse.json({ id: depot.id, chemin: depot.chemin, jeton, mime: depot.mime }, { status: 201 });
    },
    controle
  );
}

/**
 * POST /api/documents/[id]/confirmer : relit le fichier reçu (taille réelle, signature, archive
 * Office sans macro), calcule son empreinte et le rend disponible. Fichier absent ou non conforme :
 * dépôt refusé, objet supprimé, motif renvoyé (422).
 */
export function confirmerDepot(req: NextRequest, id: string, controle?: Controle) {
  return routeDocuments(
    req,
    "ecriture",
    "documents/confirmation",
    async (ctx) => {
      exigerEcriture(ctx);
      if (!estUuidDocument(id)) return introuvable("Dépôt introuvable.");
      const { data, error } = await ctx.admin
        .from("documents")
        .select("storage_path, extension")
        .eq("organization_id", ctx.societeId)
        .eq("id", id)
        .eq("status", "pending")
        .maybeSingle();
      if (error) throw new ErreurDocuments(500, "Le dépôt n'a pas pu être lu.", error.code);
      if (!data) return introuvable("Dépôt introuvable.");
      const { storage_path: chemin, extension } = data as { storage_path: string; extension: Extension };

      const octets = await lireObjet(ctx.admin, chemin);
      const motif = octets ? controlerContenu(octets, extension) : "Le fichier n'a pas été reçu. Réessayez.";
      if (motif || !octets) {
        await ecrireDocuments(ctx, "documents_depot_refuser", { p_document: id, p_motif: motif });
        await supprimerObjets(ctx.admin, [chemin]);
        return NextResponse.json({ error: motif }, { status: 422 });
      }
      await ecrireDocuments(ctx, "documents_depot_confirmer", { p_document: id, p_taille: octets.length, p_sha256: empreinteSha256(octets) });
      const lu = await lireDocument(ctx, id);
      return NextResponse.json({ document: lu?.document ?? null });
    },
    controle
  );
}

// ---------------------------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------------------------

/** GET /api/documents/[id] : document et tâches associées. */
export function ficheDocument(req: NextRequest, id: string, controle?: Controle) {
  return routeDocuments(
    req,
    "lecture",
    "documents/fiche",
    async (ctx) => {
      if (!estUuidDocument(id)) return introuvable();
      const lu = await lireDocument(ctx, id);
      return lu ? NextResponse.json(lu) : introuvable();
    },
    controle
  );
}

/** PATCH /api/documents/[id] : { nom } (renommage) ou { dossier } (déplacement ; null = racine). */
export function modifierDocument(req: NextRequest, id: string, controle?: Controle) {
  return routeDocuments(
    req,
    "ecriture",
    "documents/modification",
    async (ctx) => {
      exigerEcriture(ctx);
      if (!estUuidDocument(id)) return introuvable();
      const v = validerModificationDocument(await lireCorpsDocuments(req));
      if (!v.ok) return invalide(v.erreur);
      if ("nom" in v.valeur) await ecrireDocuments(ctx, "documents_renommer", { p_document: id, p_nom: v.valeur.nom });
      else await ecrireDocuments(ctx, "documents_deplacer", { p_document: id, p_dossier: v.valeur.dossier });
      return fait();
    },
    controle
  );
}

/** DELETE /api/documents/[id] : suppression logique ; renvoie le nombre de tâches qui y étaient associées. */
export function supprimerDocument(req: NextRequest, id: string, controle?: Controle) {
  return routeDocuments(
    req,
    "ecriture",
    "documents/suppression",
    async (ctx) => {
      exigerEcriture(ctx);
      if (!estUuidDocument(id)) return introuvable();
      const taches = await ecrireDocuments<number>(ctx, "documents_supprimer", { p_document: id });
      return NextResponse.json({ ok: true, taches });
    },
    controle
  );
}

/**
 * GET /api/documents/[id]/lien?mode=apercu|telechargement : URL signée de 60 s sur le domaine du
 * stockage (jamais servie par Novanta), en pièce jointe pour un téléchargement. Journalisé.
 */
export function lienDocument(req: NextRequest, id: string, controle?: Controle) {
  return routeDocuments(
    req,
    "lecture",
    "documents/lien",
    async (ctx) => {
      if (!estUuidDocument(id)) return introuvable();
      const mode = req.nextUrl.searchParams.get("mode");
      if (mode !== "apercu" && mode !== "telechargement") return invalide("Mode invalide.");
      const cible = await ecrireDocuments<{ chemin: string; nom: string }>(ctx, "documents_consulter", { p_document: id, p_mode: mode });
      const url = await urlSignee(ctx.admin, cible.chemin, mode === "telechargement" ? cible.nom : null);
      return NextResponse.json({ url });
    },
    controle
  );
}

// ---------------------------------------------------------------------------------------------
// Depuis une tâche
// ---------------------------------------------------------------------------------------------

/** GET /api/taches/[id]/documents : documents associés à la tâche. */
export function documentsTache(req: NextRequest, tache: string, controle?: ControleTaches) {
  return routeTaches(
    req,
    "lecture",
    "taches/documents",
    async (ctx) => {
      if (!estUuidDocument(tache)) return introuvable("Tâche introuvable.");
      try {
        const documents = await documentsDeLaTache(ctx, tache);
        return documents ? NextResponse.json({ documents }) : introuvable("Tâche introuvable.");
      } catch (e) {
        return reponseErreur(e, "taches/documents");
      }
    },
    controle
  );
}

/** POST /api/taches/[id]/documents : { document } — associe un document de la bibliothèque. */
export function associerDocument(req: NextRequest, tache: string, controle?: ControleTaches) {
  return routeTaches(
    req,
    "ecriture",
    "taches/documents",
    async (ctx) => {
      try {
        if (!estUuidDocument(tache)) return introuvable("Tâche introuvable.");
        const v = validerLienDocument(await lireCorpsDocuments(req));
        if (!v.ok) return invalide(v.erreur);
        await ecrireDocuments(ctx, "documents_lier", { p_tache: tache, p_document: v.valeur });
        return fait();
      } catch (e) {
        return reponseErreur(e, "taches/documents");
      }
    },
    controle
  );
}

/** DELETE /api/taches/[id]/documents/[document] : retire l'association, le document reste. */
export function retirerDocument(req: NextRequest, tache: string, document: string, controle?: ControleTaches) {
  return routeTaches(
    req,
    "ecriture",
    "taches/documents",
    async (ctx) => {
      try {
        if (!estUuidDocument(tache) || !estUuidDocument(document)) return introuvable("Association introuvable.");
        await ecrireDocuments(ctx, "documents_delier", { p_tache: tache, p_document: document });
        return fait();
      } catch (e) {
        return reponseErreur(e, "taches/documents");
      }
    },
    controle
  );
}
