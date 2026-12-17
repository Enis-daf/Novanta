// Espace client · Tâches : traitements des routes /api/taches. Les fichiers app/api/taches/** ne
// font que déléguer ici, ce qui permet de tester chaque route avec un contrôle d'accès simulé.
// Chaque traitement passe par routeTaches : session, société, offre Pilotage, Compte démo seul hors
// Production (lib/espaceClientAcces.ts), puis lecture filtrée sur la société ou fonction taches_*.
import { NextRequest, NextResponse } from "next/server";
import {
  estUuid,
  lireFiltres,
  validerArchivage,
  validerCommentaire,
  validerDependance,
  validerDeplacement,
  validerElement,
  validerLibelle,
  validerPersonne,
  validerTache,
} from "./taches";
import { ecrire, lireCorps, lireFiche, listerChantiers, listerPersonnes, listerTaches, routeTaches } from "./tachesServeur";

type Controle = Parameters<typeof routeTaches>[4];

const invalide = (erreur: string) => NextResponse.json({ error: erreur }, { status: 400 });
const introuvable = (quoi = "Tâche introuvable.") => NextResponse.json({ error: quoi }, { status: 404 });
const fait = () => NextResponse.json({ ok: true });

/** GET /api/taches : liste filtrée (non archivées par défaut). */
export function listeTaches(req: NextRequest, controle?: Controle) {
  return routeTaches(
    req,
    "lecture",
    "taches/liste",
    async (ctx) => {
      const filtres = lireFiltres(req.nextUrl.searchParams);
      if (!filtres.ok) return invalide(filtres.erreur);
      return NextResponse.json(await listerTaches(ctx, filtres.valeur));
    },
    controle
  );
}

/** POST /api/taches : création. */
export function creerTache(req: NextRequest, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/creation",
    async (ctx) => {
      const v = validerTache(await lireCorps(req), "creation");
      if (!v.ok) return invalide(v.erreur);
      const id = await ecrire<string>(ctx, "taches_creer", { p_donnees: v.valeur });
      return NextResponse.json({ id }, { status: 201 });
    },
    controle
  );
}

/** GET /api/taches/chantiers : chantiers de la société (filtre, rattachement). */
export function chantiersTaches(req: NextRequest, controle?: Controle) {
  return routeTaches(req, "lecture", "taches/chantiers", async (ctx) => NextResponse.json({ chantiers: await listerChantiers(ctx) }), controle);
}

/** GET /api/taches/[id] : fiche (checklist, commentaires, historique). */
export function ficheTache(req: NextRequest, id: string, controle?: Controle) {
  return routeTaches(
    req,
    "lecture",
    "taches/fiche",
    async (ctx) => {
      if (!estUuid(id)) return introuvable();
      const fiche = await lireFiche(ctx, id);
      return fiche ? NextResponse.json({ tache: fiche }) : introuvable();
    },
    controle
  );
}

/** PATCH /api/taches/[id] : modification partielle. */
export function modifierTache(req: NextRequest, id: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/modification",
    async (ctx) => {
      if (!estUuid(id)) return introuvable();
      const v = validerTache(await lireCorps(req), "modification");
      if (!v.ok) return invalide(v.erreur);
      await ecrire(ctx, "taches_modifier", { p_tache: id, p_donnees: v.valeur });
      return fait();
    },
    controle
  );
}

/** POST /api/taches/[id]/deplacer : { statut, rang } (Kanban). */
export function deplacerTache(req: NextRequest, id: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/deplacement",
    async (ctx) => {
      if (!estUuid(id)) return introuvable();
      const v = validerDeplacement(await lireCorps(req));
      if (!v.ok) return invalide(v.erreur);
      await ecrire(ctx, "taches_deplacer", { p_tache: id, p_statut: v.valeur.statut, p_rang: v.valeur.rang });
      return fait();
    },
    controle
  );
}

/** POST /api/taches/[id]/archiver : { archiver: true | false }. */
export function archiverTache(req: NextRequest, id: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/archivage",
    async (ctx) => {
      if (!estUuid(id)) return introuvable();
      const v = validerArchivage(await lireCorps(req));
      if (!v.ok) return invalide(v.erreur);
      await ecrire(ctx, "taches_archiver", { p_tache: id, p_archiver: v.valeur });
      return fait();
    },
    controle
  );
}

/** POST /api/taches/[id]/checklist : { libelle }. */
export function ajouterElement(req: NextRequest, id: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/checklist",
    async (ctx) => {
      if (!estUuid(id)) return introuvable();
      const v = validerLibelle(await lireCorps(req));
      if (!v.ok) return invalide(v.erreur);
      const element = await ecrire<string>(ctx, "taches_checklist_ajouter", { p_tache: id, p_libelle: v.valeur });
      return NextResponse.json({ id: element }, { status: 201 });
    },
    controle
  );
}

/** PATCH /api/taches/checklist/[element] : { libelle?, fait? }. */
export function modifierElement(req: NextRequest, element: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/checklist",
    async (ctx) => {
      if (!estUuid(element)) return introuvable("Élément introuvable.");
      const v = validerElement(await lireCorps(req));
      if (!v.ok) return invalide(v.erreur);
      await ecrire(ctx, "taches_checklist_modifier", { p_element: element, p_libelle: v.valeur.libelle, p_fait: v.valeur.fait });
      return fait();
    },
    controle
  );
}

/** DELETE /api/taches/checklist/[element]. */
export function supprimerElement(req: NextRequest, element: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/checklist",
    async (ctx) => {
      if (!estUuid(element)) return introuvable("Élément introuvable.");
      await ecrire(ctx, "taches_checklist_supprimer", { p_element: element });
      return fait();
    },
    controle
  );
}

/** POST /api/taches/[id]/commentaires : { texte }. */
export function ajouterCommentaire(req: NextRequest, id: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/commentaires",
    async (ctx) => {
      if (!estUuid(id)) return introuvable();
      const v = validerCommentaire(await lireCorps(req));
      if (!v.ok) return invalide(v.erreur);
      const commentaire = await ecrire<string>(ctx, "taches_commentaire_ajouter", { p_tache: id, p_texte: v.valeur });
      return NextResponse.json({ id: commentaire }, { status: 201 });
    },
    controle
  );
}

/** PATCH /api/taches/commentaires/[commentaire] : { texte } (auteur seulement). */
export function modifierCommentaire(req: NextRequest, commentaire: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/commentaires",
    async (ctx) => {
      if (!estUuid(commentaire)) return introuvable("Commentaire introuvable.");
      const v = validerCommentaire(await lireCorps(req));
      if (!v.ok) return invalide(v.erreur);
      await ecrire(ctx, "taches_commentaire_modifier", { p_commentaire: commentaire, p_texte: v.valeur });
      return fait();
    },
    controle
  );
}

/** DELETE /api/taches/commentaires/[commentaire] (auteur seulement ; masquage). */
export function supprimerCommentaire(req: NextRequest, commentaire: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/commentaires",
    async (ctx) => {
      if (!estUuid(commentaire)) return introuvable("Commentaire introuvable.");
      await ecrire(ctx, "taches_commentaire_supprimer", { p_commentaire: commentaire });
      return fait();
    },
    controle
  );
}

// ---------------------------------------------------------------------------------------------
// Personnes (responsables) : objets métier de la société, sans compte ni accès
// ---------------------------------------------------------------------------------------------

/** GET /api/taches/personnes : personnes de la société, archivées comprises. */
export function personnesTaches(req: NextRequest, controle?: Controle) {
  return routeTaches(req, "lecture", "taches/personnes", async (ctx) => NextResponse.json({ personnes: await listerPersonnes(ctx) }), controle);
}

/** POST /api/taches/personnes : { prenom, nom?, initiales, couleur }. */
export function creerPersonne(req: NextRequest, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/personnes",
    async (ctx) => {
      const v = validerPersonne(await lireCorps(req), "creation");
      if (!v.ok) return invalide(v.erreur);
      const id = await ecrire<string>(ctx, "taches_personne_creer", { p_donnees: v.valeur });
      return NextResponse.json({ id }, { status: 201 });
    },
    controle
  );
}

/** PATCH /api/taches/personnes/[personne] : { prenom?, nom?, initiales?, couleur? } ou { archiver }. */
export function modifierPersonne(req: NextRequest, personne: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/personnes",
    async (ctx) => {
      if (!estUuid(personne)) return introuvable("Personne introuvable.");
      const corps = await lireCorps(req);
      if (corps && typeof corps === "object" && "archiver" in corps) {
        const a = validerArchivage(corps);
        if (!a.ok) return invalide(a.erreur);
        await ecrire(ctx, "taches_personne_archiver", { p_personne: personne, p_archiver: a.valeur });
        return fait();
      }
      const v = validerPersonne(corps, "modification");
      if (!v.ok) return invalide(v.erreur);
      await ecrire(ctx, "taches_personne_modifier", { p_personne: personne, p_donnees: v.valeur });
      return fait();
    },
    controle
  );
}

// ---------------------------------------------------------------------------------------------
// Dépendances fin-début
// ---------------------------------------------------------------------------------------------

/** POST /api/taches/[id]/dependances : { predecesseur } — la tâche [id] dépend de predecesseur. */
export function ajouterDependance(req: NextRequest, id: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/dependances",
    async (ctx) => {
      if (!estUuid(id)) return introuvable();
      const v = validerDependance(await lireCorps(req));
      if (!v.ok) return invalide(v.erreur);
      await ecrire(ctx, "taches_dependance_ajouter", { p_tache: id, p_predecesseur: v.valeur });
      return fait();
    },
    controle
  );
}

/** DELETE /api/taches/[id]/dependances/[predecesseur]. */
export function supprimerDependance(req: NextRequest, id: string, predecesseur: string, controle?: Controle) {
  return routeTaches(
    req,
    "ecriture",
    "taches/dependances",
    async (ctx) => {
      if (!estUuid(id) || !estUuid(predecesseur)) return introuvable("Dépendance introuvable.");
      await ecrire(ctx, "taches_dependance_supprimer", { p_tache: id, p_predecesseur: predecesseur });
      return fait();
    },
    controle
  );
}
