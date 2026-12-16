import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Capacites } from "./offres";
import type { AccesEspaceClient, Acteur } from "./espaceClientAcces";
import {
  cheminDossier,
  controlerContenu,
  controlerFichierDeclare,
  entreesZip,
  extensionDe,
  lireFiltreDocuments,
  motifRecherche,
  motifRefusFormat,
  sousDossiers,
  tailleLisible,
  trierDocuments,
  validerCreationDossier,
  validerDepot,
  validerLienDocument,
  validerModificationDocument,
  type DocumentBibliotheque,
  type Dossier,
} from "./documents";
import * as routes from "./documentsRoutes";
import { purgerDocuments } from "./documentsPurge";

const SA = "11111111-1111-4111-8111-111111111111";
const SB = "22222222-2222-4222-8222-222222222222";
const UA = "33333333-3333-4333-8333-333333333333";
const UN = "99999999-9999-4999-8999-999999999999";
const D1 = "44444444-4444-4444-8444-444444444444";
const T1 = "55555555-5555-4555-8555-555555555555";
const CLIENT: Acteur = { type: "client", userId: UA };
const NOVANTA: Acteur = { type: "novanta", userId: UN };

// --- Fichiers de test --------------------------------------------------------------------------

const octets = (texte: string) => new TextEncoder().encode(texte);

/** Archive ZIP minimale (entrées vides, stockées), lisible par entreesZip. */
function zip(noms: string[]): Uint8Array {
  const locaux: number[] = [];
  const central: number[] = [];
  const u16 = (t: number[], v: number) => t.push(v & 0xff, (v >> 8) & 0xff);
  const u32 = (t: number[], v: number) => t.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  for (const nom of noms) {
    const n = [...octets(nom)];
    const decalage = locaux.length;
    // En-tête local : signature, 22 octets à zéro (version → tailles), longueur du nom, extra, nom.
    u32(locaux, 0x04034b50);
    for (let i = 0; i < 11; i++) u16(locaux, 0);
    u16(locaux, n.length);
    u16(locaux, 0);
    locaux.push(...n);
    // Répertoire central : signature, 24 octets à zéro, nom (28), extra (30), commentaire (32),
    // disque (34), attributs (36, 38), décalage de l'en-tête local (42), nom (46).
    u32(central, 0x02014b50);
    for (let i = 0; i < 12; i++) u16(central, 0);
    u16(central, n.length);
    u16(central, 0);
    u16(central, 0);
    u16(central, 0);
    u16(central, 0);
    u32(central, 0);
    u32(central, decalage);
    central.push(...n);
  }
  const fin: number[] = [];
  u32(fin, 0x06054b50);
  u16(fin, 0);
  u16(fin, 0);
  u16(fin, noms.length);
  u16(fin, noms.length);
  u32(fin, central.length);
  u32(fin, locaux.length);
  u16(fin, 0);
  return new Uint8Array([...locaux, ...central, ...fin]);
}

describe("formats acceptés", () => {
  test("extensions : 7 formats, .jpeg compté comme .jpg, casse ignorée", () => {
    assert.equal(extensionDe("Bilan 2025.PDF"), "pdf");
    assert.equal(extensionDe("photo.jpeg"), "jpg");
    assert.equal(extensionDe("budget.xlsx"), "xlsx");
    for (const n of ["macro.xlsm", "ancien.xls", "page.html", "image.svg", "script.exe", "sans-extension", "archive.zip"]) assert.equal(extensionDe(n), null, n);
  });

  test("motifs de refus explicites : macros, anciens formats, le reste", () => {
    assert.match(motifRefusFormat("a.xlsm")!, /macros/);
    assert.match(motifRefusFormat("a.docm")!, /macros/);
    assert.match(motifRefusFormat("a.xls")!, /\.xlsx/);
    assert.match(motifRefusFormat("a.svg")!, /PDF, Excel, Word, PowerPoint, CSV, PNG ou JPG/);
    assert.equal(motifRefusFormat("a.pptx"), null);
  });

  test("taille : vide et plus de 25 Mo refusés", () => {
    assert.match(controlerFichierDeclare("a.pdf", 0)!, /vide/);
    assert.match(controlerFichierDeclare("a.pdf", 25 * 1024 * 1024 + 1)!, /25 Mo/);
    assert.equal(controlerFichierDeclare("a.pdf", 25 * 1024 * 1024), null);
  });
});

describe("contrôle du contenu réel", () => {
  test("PDF, PNG, JPG : signature binaire exigée", () => {
    assert.equal(controlerContenu(octets("%PDF-1.7\n..."), "pdf"), null);
    assert.match(controlerContenu(octets("<html><script>alert(1)</script>"), "pdf")!, /PDF valide/);
    assert.equal(controlerContenu(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]), "png"), null);
    assert.match(controlerContenu(octets("GIF89a"), "png")!, /PNG/);
    assert.equal(controlerContenu(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "jpg"), null);
    assert.match(controlerContenu(octets("<svg/>"), "jpg")!, /JPG/);
    assert.match(controlerContenu(new Uint8Array(), "pdf")!, /vide/);
  });

  test("Office : archive moderne au bon contenu, sans projet VBA", () => {
    const docx = zip(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
    assert.deepEqual(entreesZip(docx), ["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
    assert.equal(controlerContenu(docx, "docx"), null);
    assert.equal(controlerContenu(zip(["[Content_Types].xml", "xl/workbook.xml"]), "xlsx"), null);
    assert.equal(controlerContenu(zip(["[Content_Types].xml", "ppt/presentation.xml"]), "pptx"), null);
    // Archive quelconque renommée, mauvais contenu, macro, fichier chiffré ou ancien format.
    assert.match(controlerContenu(zip(["photo.png"]), "docx")!, /Word valide/);
    assert.match(controlerContenu(docx, "xlsx")!, /Excel valide/);
    assert.match(controlerContenu(zip(["[Content_Types].xml", "xl/workbook.xml", "xl/vbaProject.bin"]), "xlsx")!, /macros/);
    assert.match(controlerContenu(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), "docx")!, /mot de passe ou ancien format/);
    assert.match(controlerContenu(octets("%PDF-1.4"), "pptx")!, /PowerPoint valide/);
    assert.equal(entreesZip(docx.subarray(0, docx.length - 10)), null);
  });

  test("CSV : texte (UTF-8 ou Latin-1), pas de contenu binaire", () => {
    assert.equal(controlerContenu(octets("date;montant\n2026-12-01;1 200,50\n"), "csv"), null);
    assert.equal(controlerContenu(new Uint8Array([0x64, 0xe9, 0x62, 0x69, 0x74, 0x0a]), "csv"), null);
    assert.match(controlerContenu(new Uint8Array([0x61, 0x00, 0x62]), "csv")!, /binaire/);
    assert.match(controlerContenu(new Uint8Array(Array.from({ length: 50 }, () => 0x01)), "csv")!, /binaire/);
  });
});

describe("validation des requêtes", () => {
  test("dossier : nom rogné, 1 à 120 caractères, parent facultatif, champ inconnu refusé", () => {
    assert.deepEqual(validerCreationDossier({ nom: "  TVA  " }), { ok: true, valeur: { nom: "TVA", parent: null } });
    assert.deepEqual(validerCreationDossier({ nom: "TVA", parent: D1 }), { ok: true, valeur: { nom: "TVA", parent: D1 } });
    assert.equal(validerCreationDossier({ nom: " " }).ok, false);
    assert.equal(validerCreationDossier({ nom: "x".repeat(121) }).ok, false);
    assert.equal(validerCreationDossier({ nom: "x", parent: "racine" }).ok, false);
    assert.equal(validerCreationDossier({ nom: "x", societe: SB }).ok, false);
  });

  test("dépôt : nom sans chemin, format et taille contrôlés, société jamais acceptée", () => {
    assert.deepEqual(validerDepot({ nom: "C:\\Users\\moi\\Bilan.pdf", taille: 1200 }), {
      ok: true,
      valeur: { nom: "Bilan.pdf", taille: 1200, dossier: null, extension: "pdf" },
    });
    const chemin = validerDepot({ nom: "../../etc/passwd.pdf", taille: 10 });
    assert.equal(chemin.ok && chemin.valeur.nom, "passwd.pdf");
    assert.equal(validerDepot({ nom: "a.xlsm", taille: 10 }).ok, false);
    assert.equal(validerDepot({ nom: "a.pdf", taille: 0 }).ok, false);
    assert.equal(validerDepot({ nom: "a.pdf", taille: 1.5 }).ok, false);
    assert.equal(validerDepot({ nom: "a.pdf", taille: 10, organization_id: SB }).ok, false);
    assert.equal(validerDepot({ nom: "a.pdf", taille: 10, chemin: "x" }).ok, false);
  });

  test("modification : renommage OU déplacement (null = racine)", () => {
    assert.deepEqual(validerModificationDocument({ nom: " Bilan " }), { ok: true, valeur: { nom: "Bilan" } });
    assert.deepEqual(validerModificationDocument({ dossier: null }), { ok: true, valeur: { dossier: null } });
    assert.deepEqual(validerModificationDocument({ dossier: D1 }), { ok: true, valeur: { dossier: D1 } });
    assert.equal(validerModificationDocument({}).ok, false);
    assert.equal(validerModificationDocument({ nom: "a", dossier: D1 }).ok, false);
    assert.equal(validerModificationDocument({ nom: "" }).ok, false);
    assert.equal(validerLienDocument({ document: D1 }).ok, true);
    assert.equal(validerLienDocument({ document: "x" }).ok, false);
  });

  test("filtre : dossier, racine ou recherche ; motif de recherche échappé", () => {
    assert.deepEqual(lireFiltreDocuments(new URLSearchParams("")), { ok: true, valeur: { dossier: null } });
    assert.deepEqual(lireFiltreDocuments(new URLSearchParams(`dossier=${D1}`)), { ok: true, valeur: { dossier: D1 } });
    assert.deepEqual(lireFiltreDocuments(new URLSearchParams("q=%20bilan%20")), { ok: true, valeur: { recherche: "bilan" } });
    assert.equal(lireFiltreDocuments(new URLSearchParams("dossier=x")).ok, false);
    assert.equal(motifRecherche("100%_a"), "%100\\%\\_a%");
  });
});

describe("affichage", () => {
  const doc = (id: string, nom: string, deposeLe: string): DocumentBibliotheque => ({
    id,
    dossierId: null,
    nom,
    extension: "pdf",
    taille: 1,
    deposePar: "client",
    deposeLe,
    modifieLe: deposeLe,
    supprimable: true,
  });
  test("tri par nom (naturel, accents) et par date", () => {
    const docs = [doc("1", "Bilan 10.pdf", "2026-12-03"), doc("2", "bilan 2.pdf", "2026-12-01"), doc("3", "Échéancier.pdf", "2026-12-02")];
    assert.deepEqual(trierDocuments(docs, "nom", "asc").map((d) => d.id), ["2", "1", "3"]);
    assert.deepEqual(trierDocuments(docs, "date", "desc").map((d) => d.id), ["1", "3", "2"]);
  });
  test("arborescence : enfants ordonnés, fil d'Ariane", () => {
    const dossiers: Dossier[] = [
      { id: "a", parentId: null, nom: "Compta", position: 1, documents: 0 },
      { id: "b", parentId: null, nom: "Stratégie", position: 0, documents: 0 },
      { id: "c", parentId: "a", nom: "TVA", position: 0, documents: 2 },
    ];
    assert.deepEqual(sousDossiers(dossiers, null).map((d) => d.id), ["b", "a"]);
    assert.deepEqual(cheminDossier(dossiers, "c").map((d) => d.nom), ["Compta", "TVA"]);
    assert.deepEqual(cheminDossier(dossiers, null), []);
  });
  test("tailles lisibles", () => {
    assert.equal(tailleLisible(500), "500 o");
    assert.equal(tailleLisible(2048), "2 Ko");
    assert.equal(tailleLisible(1.5 * 1024 * 1024), "1,5 Mo");
  });
});

// --- Routes ------------------------------------------------------------------------------------

type Resultat = { data: unknown; error: { code?: string; message?: string } | null };
interface Options {
  rpc?: (fn: string, args: Record<string, unknown>) => Resultat | undefined;
  tables?: Record<string, Resultat>;
  objet?: Uint8Array | null;
}

function fauxAdmin(options: Options = {}) {
  const appels = {
    rpc: [] as [string, Record<string, unknown>][],
    requetes: [] as { table: string; ops: [string, unknown[]][] }[],
    stockage: [] as [string, unknown[]][],
  };
  const admin = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      appels.rpc.push([fn, args]);
      return options.rpc?.(fn, args) ?? { data: null, error: null };
    },
    from: (table: string) => {
      const requete = { table, ops: [] as [string, unknown[]][] };
      appels.requetes.push(requete);
      const resultat = (): Resultat => options.tables?.[table] ?? { data: [], error: null };
      const constructeur: unknown = new Proxy(
        {},
        {
          get(_, prop) {
            if (prop === "then") return (ok: (r: Resultat) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(resultat()).then(ok, ko);
            if (prop === "maybeSingle")
              return () => {
                const r = resultat();
                return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error });
              };
            return (...args: unknown[]) => {
              requete.ops.push([String(prop), args]);
              return constructeur;
            };
          },
        }
      );
      return constructeur;
    },
    storage: {
      from: (espace: string) => ({
        createSignedUploadUrl: async (chemin: string) => {
          appels.stockage.push(["depot", [espace, chemin]]);
          return { data: { token: "jeton", path: chemin, signedUrl: "https://stockage/depot" }, error: null };
        },
        download: async (chemin: string) => {
          appels.stockage.push(["lecture", [espace, chemin]]);
          const o = options.objet;
          return o ? { data: new Blob([new Uint8Array(o)]), error: null } : { data: null, error: { message: "absent" } };
        },
        remove: async (chemins: string[]) => {
          appels.stockage.push(["suppression", [espace, chemins]]);
          return { data: [], error: null };
        },
        createSignedUrl: async (chemin: string, duree: number, opts?: { download?: string }) => {
          appels.stockage.push(["url", [espace, chemin, duree, opts]]);
          return { data: { signedUrl: `https://stockage/${chemin}` }, error: null };
        },
      }),
    },
  };
  return { admin: admin as unknown as SupabaseClient, appels };
}

type Demande = { fonctionnalite: string; operation: string; societeDemandee?: string | null };
function controle(admin: SupabaseClient, acteur: Acteur = CLIENT, societeId = SA, capacites: Partial<Capacites> = { canViewDocuments: true }) {
  const demandes: Demande[] = [];
  const f = async (_req: NextRequest, demande: Demande): Promise<AccesEspaceClient> => {
    demandes.push(demande);
    return { ok: true, acteur, societeId, admin, capacites: capacites as Capacites };
  };
  return { f, demandes };
}
const refusant = (statut: number) => async (): Promise<AccesEspaceClient> => ({ ok: false, reponse: NextResponse.json({ error: "refus" }, { status: statut }) });
const req = (chemin: string, methode = "GET", corps?: unknown) =>
  new NextRequest(`http://localhost${chemin}`, {
    method: methode,
    body: corps === undefined ? undefined : typeof corps === "string" ? corps : JSON.stringify(corps),
    headers: { "content-type": "application/json" },
  });
const sansActeur = (args: Record<string, unknown>, societe = SA, acteur = CLIENT) => {
  const { p_organisation, p_acteur_kind, p_acteur_user, ...reste } = args;
  assert.deepEqual([p_organisation, p_acteur_kind, p_acteur_user], [societe, acteur.type, acteur.userId]);
  return reste;
};

describe("routes : accès", () => {
  test("refus du contrôle d'accès renvoyé tel quel, sans aucun appel", async () => {
    const { admin, appels } = fauxAdmin();
    void admin;
    for (const statut of [401, 403, 404, 503]) {
      assert.equal((await routes.bibliotheque(req("/api/documents/bibliotheque"), refusant(statut))).status, statut);
      assert.equal((await routes.ouvrirDepot(req("/api/documents/depot", "POST", { nom: "a.pdf", taille: 1 }), refusant(statut))).status, statut);
      assert.equal((await routes.lienDocument(req(`/api/documents/${D1}/lien?mode=apercu`), D1, refusant(statut))).status, statut);
      assert.equal((await routes.associerDocument(req(`/api/taches/${T1}/documents`, "POST", { document: D1 }), T1, refusant(statut))).status, statut);
    }
    assert.equal(appels.rpc.length + appels.requetes.length + appels.stockage.length, 0);
  });

  test("fonctionnalité « documents », lecture pour GET, écriture sinon ; liens depuis une tâche contrôlés comme les tâches", async () => {
    const { admin } = fauxAdmin({ rpc: () => ({ data: { id: D1, chemin: `${SA}/${D1}`, mime: "application/pdf" }, error: null }) });
    const c = controle(admin);
    await routes.bibliotheque(req("/api/documents/bibliotheque"), c.f);
    await routes.listeDocuments(req("/api/documents?dossier=racine"), c.f);
    await routes.creerDossier(req("/api/documents/dossiers", "POST", { nom: "TVA" }), c.f);
    await routes.ouvrirDepot(req("/api/documents/depot", "POST", { nom: "a.pdf", taille: 10 }), c.f);
    await routes.supprimerDocument(req(`/api/documents/${D1}`, "DELETE"), D1, c.f);
    assert.deepEqual(c.demandes.map((d) => `${d.fonctionnalite}/${d.operation}`), [
      "documents/lecture",
      "documents/lecture",
      "documents/ecriture",
      "documents/ecriture",
      "documents/ecriture",
    ]);
    const t = controle(admin);
    await routes.documentsTache(req(`/api/taches/${T1}/documents`), T1, t.f);
    await routes.associerDocument(req(`/api/taches/${T1}/documents`, "POST", { document: D1 }), T1, t.f);
    await routes.retirerDocument(req(`/api/taches/${T1}/documents/${D1}`, "DELETE"), T1, D1, t.f);
    assert.deepEqual(t.demandes.map((d) => `${d.fonctionnalite}/${d.operation}`), ["taches/lecture", "taches/ecriture", "taches/ecriture"]);
  });

  test("lecture seule (opérateur, société hors Pilotage) : consultation permise, toute écriture refusée (403) sans appel", async () => {
    const { admin, appels } = fauxAdmin({ rpc: () => ({ data: { chemin: `${SB}/${D1}`, nom: "a.pdf" }, error: null }) });
    const op = controle(admin, NOVANTA, SB, { canViewDocuments: false });
    assert.equal((await routes.lienDocument(req(`/api/documents/${D1}/lien?mode=telechargement`), D1, op.f)).status, 200);
    const n = appels.rpc.length;
    for (const r of [
      await routes.creerDossier(req("/api/documents/dossiers", "POST", { nom: "X" }), op.f),
      await routes.renommerDossier(req(`/api/documents/dossiers/${D1}`, "PATCH", { nom: "X" }), D1, op.f),
      await routes.supprimerDossier(req(`/api/documents/dossiers/${D1}`, "DELETE"), D1, op.f),
      await routes.ouvrirDepot(req("/api/documents/depot", "POST", { nom: "a.pdf", taille: 1 }), op.f),
      await routes.confirmerDepot(req(`/api/documents/${D1}/confirmer`, "POST"), D1, op.f),
      await routes.modifierDocument(req(`/api/documents/${D1}`, "PATCH", { nom: "b" }), D1, op.f),
      await routes.supprimerDocument(req(`/api/documents/${D1}`, "DELETE"), D1, op.f),
    ])
      assert.equal(r.status, 403);
    assert.equal(appels.rpc.length, n);
    // La bibliothèque en lecture seule ne crée pas les dossiers proposés.
    const { admin: a2, appels: ap2 } = fauxAdmin();
    const r = await routes.bibliotheque(req("/api/documents/bibliotheque"), controle(a2, NOVANTA, SB, { canViewDocuments: false }).f);
    assert.equal((await r.json()).ecriture, false);
    assert.equal(ap2.rpc.length, 0);
  });
});

describe("routes : traitements", () => {
  test("bibliothèque : dossiers proposés créés à la première ouverture, lectures filtrées sur la société", async () => {
    const { admin, appels } = fauxAdmin({
      tables: {
        document_folders: { data: [{ id: D1, parent_id: null, name: "Financements", position: 0 }], error: null },
        documents: { data: [{ folder_id: D1 }, { folder_id: D1 }, { folder_id: null }], error: null },
      },
    });
    const r = await routes.bibliotheque(req(`/api/documents/bibliotheque?societe=${SB}`), controle(admin).f);
    const corps = await r.json();
    assert.deepEqual(appels.rpc, [["documents_initialiser", { p_organisation: SA }]]);
    assert.deepEqual(corps.dossiers, [{ id: D1, parentId: null, nom: "Financements", position: 0, documents: 2 }]);
    assert.equal(corps.ecriture, true);
    for (const q of appels.requetes) assert.ok(q.ops.some(([op, args]) => op === "eq" && args[0] === "organization_id" && args[1] === SA), q.table);
  });

  test("dépôt : paramètres de la fonction, jeton d'envoi sur le chemin généré par la base", async () => {
    const { admin, appels } = fauxAdmin({ rpc: () => ({ data: { id: D1, chemin: `${SA}/${D1}`, mime: "application/pdf" }, error: null }) });
    const r = await routes.ouvrirDepot(req("/api/documents/depot", "POST", { nom: "Bilan.pdf", taille: 2048, dossier: D1 }), controle(admin).f);
    assert.equal(r.status, 201);
    assert.deepEqual(await r.json(), { id: D1, chemin: `${SA}/${D1}`, jeton: "jeton", mime: "application/pdf" });
    assert.deepEqual(sansActeur(appels.rpc[0][1]), { p_dossier: D1, p_nom: "Bilan.pdf", p_extension: "pdf", p_taille: 2048 });
    assert.equal(appels.rpc[0][0], "documents_depot_ouvrir");
    assert.deepEqual(appels.stockage, [["depot", ["documents", `${SA}/${D1}`]]]);
    assert.equal((await routes.ouvrirDepot(req("/api/documents/depot", "POST", { nom: "a.xlsm", taille: 10 }), controle(admin).f)).status, 400);
  });

  test("confirmation : fichier conforme rendu disponible avec sa taille réelle et son empreinte", async () => {
    const contenu = octets("%PDF-1.7 contenu");
    const { admin, appels } = fauxAdmin({ tables: { documents: { data: [{ storage_path: `${SA}/${D1}`, extension: "pdf" }], error: null } }, objet: contenu });
    const r = await routes.confirmerDepot(req(`/api/documents/${D1}/confirmer`, "POST"), D1, controle(admin).f);
    assert.equal(r.status, 200);
    assert.equal(appels.rpc[0][0], "documents_depot_confirmer");
    const args = sansActeur(appels.rpc[0][1]);
    assert.equal(args.p_taille, contenu.length);
    assert.match(String(args.p_sha256), /^[0-9a-f]{64}$/);
    assert.ok(!appels.stockage.some(([op]) => op === "suppression"));
  });

  test("confirmation : contenu non conforme ou fichier absent ⇒ dépôt refusé, objet supprimé, 422", async () => {
    for (const objet of [octets("<html>piège</html>"), null]) {
      const { admin, appels } = fauxAdmin({ tables: { documents: { data: [{ storage_path: `${SA}/${D1}`, extension: "pdf" }], error: null } }, objet });
      const r = await routes.confirmerDepot(req(`/api/documents/${D1}/confirmer`, "POST"), D1, controle(admin).f);
      assert.equal(r.status, 422);
      assert.equal(appels.rpc[0][0], "documents_depot_refuser");
      assert.deepEqual(appels.stockage.at(-1), ["suppression", ["documents", [`${SA}/${D1}`]]]);
    }
    const { admin } = fauxAdmin({ tables: { documents: { data: [], error: null } } });
    assert.equal((await routes.confirmerDepot(req(`/api/documents/${D1}/confirmer`, "POST"), D1, controle(admin).f)).status, 404);
  });

  test("lien : URL signée de 60 s ; pièce jointe au nom du document pour un téléchargement ; mode inconnu refusé", async () => {
    const { admin, appels } = fauxAdmin({ rpc: () => ({ data: { chemin: `${SA}/${D1}`, nom: "Bilan.pdf" }, error: null }) });
    const c = controle(admin);
    const apercu = await routes.lienDocument(req(`/api/documents/${D1}/lien?mode=apercu`), D1, c.f);
    assert.deepEqual(await apercu.json(), { url: `https://stockage/${SA}/${D1}` });
    await routes.lienDocument(req(`/api/documents/${D1}/lien?mode=telechargement`), D1, c.f);
    assert.deepEqual(appels.stockage, [
      ["url", ["documents", `${SA}/${D1}`, 60, undefined]],
      ["url", ["documents", `${SA}/${D1}`, 60, { download: "Bilan.pdf" }]],
    ]);
    assert.deepEqual(sansActeur(appels.rpc[1][1]), { p_document: D1, p_mode: "telechargement" });
    assert.equal((await routes.lienDocument(req(`/api/documents/${D1}/lien?mode=executer`), D1, c.f)).status, 400);
  });

  test("modification, suppression, liens : bons paramètres ; identifiant mal formé 404 ; erreurs SQL traduites", async () => {
    const { admin, appels } = fauxAdmin({ rpc: (fn) => ({ data: fn === "documents_supprimer" ? 2 : null, error: null }) });
    const c = controle(admin, NOVANTA, SB);
    await routes.modifierDocument(req(`/api/documents/${D1}`, "PATCH", { nom: "Bilan" }), D1, c.f);
    await routes.modifierDocument(req(`/api/documents/${D1}`, "PATCH", { dossier: null }), D1, c.f);
    const s = await routes.supprimerDocument(req(`/api/documents/${D1}`, "DELETE"), D1, c.f);
    assert.deepEqual(await s.json(), { ok: true, taches: 2 });
    await routes.associerDocument(req(`/api/taches/${T1}/documents`, "POST", { document: D1 }), T1, c.f);
    await routes.retirerDocument(req(`/api/taches/${T1}/documents/${D1}`, "DELETE"), T1, D1, c.f);
    assert.deepEqual(
      appels.rpc.map(([fn, a]) => [fn, sansActeur(a, SB, NOVANTA)]),
      [
        ["documents_renommer", { p_document: D1, p_nom: "Bilan" }],
        ["documents_deplacer", { p_document: D1, p_dossier: null }],
        ["documents_supprimer", { p_document: D1 }],
        ["documents_lier", { p_tache: T1, p_document: D1 }],
        ["documents_delier", { p_tache: T1, p_document: D1 }],
      ]
    );
    const n = appels.rpc.length;
    assert.equal((await routes.supprimerDocument(req("/api/documents/x", "DELETE"), "x", c.f)).status, 404);
    assert.equal((await routes.retirerDocument(req(`/api/taches/${T1}/documents/x`, "DELETE"), T1, "x", c.f)).status, 404);
    assert.equal(appels.rpc.length, n);
    for (const [code, statut] of [["P0002", 404], ["22023", 400], ["55000", 409], ["42501", 403], ["08006", 500]] as const) {
      const { admin: a } = fauxAdmin({ rpc: () => ({ data: null, error: { code, message: "message" } }) });
      assert.equal((await routes.supprimerDocument(req(`/api/documents/${D1}`, "DELETE"), D1, controle(a).f)).status, statut, code);
      assert.equal((await routes.associerDocument(req(`/api/taches/${T1}/documents`, "POST", { document: D1 }), T1, controle(a).f)).status, statut, code);
    }
  });
});

describe("purge", () => {
  test("fichiers supprimés d'abord ; documents marqués purgés ensuite ; échec du stockage ⇒ rien de marqué", async () => {
    const lignes = [{ id: D1, storage_path: `${SA}/${D1}` }];
    const { admin, appels } = fauxAdmin({
      rpc: (fn) =>
        fn === "documents_a_purger" ? { data: lignes, error: null } : fn === "documents_depots_abandonnes" ? { data: [], error: null } : { data: 1, error: null },
    });
    assert.deepEqual(await purgerDocuments(admin), { purges: 1, abandons: 0, echecs: 0 });
    assert.deepEqual(appels.stockage, [["suppression", ["documents", [`${SA}/${D1}`]]]]);
    assert.deepEqual(appels.rpc.map(([fn]) => fn), ["documents_a_purger", "documents_purge_confirmer", "documents_depots_abandonnes"]);

    const { admin: a2, appels: ap2 } = fauxAdmin({ rpc: (fn) => (fn === "documents_a_purger" ? { data: lignes, error: null } : { data: [], error: null }) });
    (a2 as unknown as { storage: { from: () => { remove: () => Promise<Resultat> } } }).storage.from = () => ({ remove: async () => ({ data: null, error: { message: "panne" } }) });
    assert.equal((await purgerDocuments(a2)).echecs, 1);
    assert.ok(!ap2.rpc.some(([fn]) => fn === "documents_purge_confirmer"));
  });
});
