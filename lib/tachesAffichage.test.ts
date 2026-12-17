import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ajouterJours,
  appliquerDeplacement,
  bloquants,
  bornesGantt,
  colonnesKanban,
  datesApres,
  debutDeSemaine,
  decaler,
  ecartJours,
  grilleMois,
  intervalle,
  libelleMois,
  moisVoisin,
  rangDepot,
  aujourdhuiParis,
  creerAppelTaches,
  dateFr,
  differences,
  estEnRetard,
  FILTRES_ECRAN_VIDES,
  filtresActifs,
  filtrerParRecherche,
  finDeMois,
  finDeSemaine,
  libelleEvenement,
  parametresFiltres,
  trierTaches,
  valeursDeTache,
} from "./tachesAffichage";
import { lireFiltres, validerTache, type Tache } from "./taches";

const tache = (p: Partial<Tache> = {}): Tache => ({
  id: "11111111-1111-4111-8111-111111111111",
  titre: "Relancer le client",
  description: "",
  statut: "todo",
  priorite: "normal",
  responsable: null,
  predecesseurs: [],
  debut: null,
  echeance: null,
  chantier: null,
  position: 0,
  termineeLe: null,
  archiveeLe: null,
  creePar: "client",
  creeLe: "2026-12-01T10:00:00Z",
  modifieeLe: "2026-12-01T10:00:00Z",
  ...p,
});

test("dates : jour de Paris, bornes de semaine et de mois, format français", () => {
  // 23h30 UTC le 31/12 = déjà le 1er janvier à Paris.
  assert.equal(aujourdhuiParis(new Date("2026-12-31T23:30:00Z")), "2027-01-01");
  assert.equal(ajouterJours("2026-03-01", -1), "2026-02-28");
  assert.equal(finDeSemaine("2026-12-16"), "2026-12-20"); // mercredi → dimanche
  assert.equal(finDeSemaine("2026-12-20"), "2026-12-20"); // dimanche → lui-même
  assert.equal(finDeMois("2028-02-10"), "2028-02-29");
  assert.equal(dateFr("2026-12-16"), "16/12/2026");
  assert.equal(dateFr(null), "");
});

test("retard : échéance passée et tâche non terminée seulement", () => {
  assert.equal(estEnRetard(tache({ echeance: "2026-12-15" }), "2026-12-16"), true);
  assert.equal(estEnRetard(tache({ echeance: "2026-12-16" }), "2026-12-16"), false);
  assert.equal(estEnRetard(tache({ echeance: "2026-12-15", statut: "done" }), "2026-12-16"), false);
  assert.equal(estEnRetard(tache(), "2026-12-16"), false);
});

test("filtres de l'écran → paramètres acceptés par la route", () => {
  const j = "2026-12-16";
  assert.equal(parametresFiltres(FILTRES_ECRAN_VIDES, j), "");
  const cas = [
    { ...FILTRES_ECRAN_VIDES, echeance: "retard" as const },
    { ...FILTRES_ECRAN_VIDES, echeance: "semaine" as const, responsable: "33333333-3333-4333-8333-333333333333" },
    { ...FILTRES_ECRAN_VIDES, echeance: "mois" as const, priorite: "high" as const, chantier: "aucun" },
    { ...FILTRES_ECRAN_VIDES, echeance: "sans" as const, statut: "waiting" as const, archivees: true },
    { ...FILTRES_ECRAN_VIDES, responsable: "aucun", chantier: "22222222-2222-4222-8222-222222222222" },
  ];
  for (const f of cas) {
    const lu = lireFiltres(new URLSearchParams(parametresFiltres(f, j)));
    assert.equal(lu.ok, true, JSON.stringify(f));
  }
  const retard = new URLSearchParams(parametresFiltres(cas[0], j));
  assert.equal(retard.get("statut"), "todo,in_progress,waiting,to_review");
  assert.equal(retard.get("echeance_au"), "2026-12-15");
  const semaine = new URLSearchParams(parametresFiltres(cas[1], j));
  assert.deepEqual([semaine.get("echeance_du"), semaine.get("echeance_au")], ["2026-12-16", "2026-12-20"]);
  // La recherche reste à l'écran.
  assert.equal(parametresFiltres({ ...FILTRES_ECRAN_VIDES, recherche: "relevés" }, j), "");
});

test("filtres actifs, recherche sans accents, ordre de la liste", () => {
  assert.equal(filtresActifs(FILTRES_ECRAN_VIDES), false);
  assert.equal(filtresActifs({ ...FILTRES_ECRAN_VIDES, recherche: "  " }), false);
  assert.equal(filtresActifs({ ...FILTRES_ECRAN_VIDES, archivees: true }), true);

  const liste = [tache({ titre: "Transmettre les relevés" }), tache({ titre: "Autre", description: "Voir les RELEVES" }), tache({ titre: "Rien" })];
  assert.equal(filtrerParRecherche(liste, "releves").length, 2);
  assert.equal(filtrerParRecherche(liste, "").length, 3);

  const triees = trierTaches([
    tache({ id: "a", statut: "done", position: 0 }),
    tache({ id: "b", statut: "todo", position: 1 }),
    tache({ id: "c", statut: "in_progress", position: 0 }),
    tache({ id: "d", statut: "todo", position: 0 }),
  ]);
  assert.deepEqual(
    triees.map((t) => t.id),
    ["d", "b", "c", "a"]
  );
});

test("historique : une phrase lisible par type d'événement, détails lus défensivement", () => {
  assert.equal(libelleEvenement({ type: "statut", details: { avant: "todo", apres: "in_progress" } }), "Statut : À faire → En cours");
  assert.equal(
    libelleEvenement({ type: "modification", details: { champs: ["due_date"], avant: { due_date: null }, apres: { due_date: "2026-12-31" } } }),
    "Échéance : — → 31/12/2026"
  );
  assert.equal(libelleEvenement({ type: "modification", details: { champs: ["assignee"], avant: { assignee: null }, apres: { assignee: "novanta" } } }), "Attribution : — → Novanta");
  const marie = { id: "p1", prenom: "Marie", nom: "Durand", initiales: "MD", couleur: "#0f766e" as const, archivee: true };
  assert.equal(
    libelleEvenement({ type: "modification", details: { champs: ["assignee_person_id"], avant: { assignee_person_id: null }, apres: { assignee_person_id: "p1" } } }, new Map([["p1", marie]])),
    "Responsable : — → Marie Durand"
  );
  assert.equal(libelleEvenement({ type: "modification", details: { champs: ["assignee_person_id"], avant: { assignee_person_id: "p9" }, apres: { assignee_person_id: null } } }), "Responsable : personne supprimée → —");
  assert.equal(libelleEvenement({ type: "dependance_ajout", details: { sens: "predecesseur", titre: "Balance" } }), "Dépend désormais de « Balance »");
  assert.equal(libelleEvenement({ type: "dependance_suppression", details: { sens: "successeur", titre: "Reporting" } }), "« Reporting » ne dépend plus de cette tâche");
  assert.equal(libelleEvenement({ type: "modification", details: { champs: ["title", "description"] } }), "Modifié : titre, description");
  assert.equal(libelleEvenement({ type: "rattachement", details: { titre: "Baisser le DSO" } }), "Rattachée au chantier « Baisser le DSO »");
  assert.equal(libelleEvenement({ type: "chantier_supprime", details: {} }), "Chantier supprimé : la tâche est conservée, sans chantier");
  assert.equal(libelleEvenement({ type: "checklist_modification", details: { libelle: "Relevé BNP", fait: true } }), "Checklist : « Relevé BNP » fait");
  // Détails absents ou inattendus : jamais d'erreur.
  assert.equal(libelleEvenement({ type: "statut", details: {} }), "Statut modifié");
  assert.equal(libelleEvenement({ type: "modification", details: { champs: "x" } }), "Tâche modifiée");
});

test("fiche : seuls les champs modifiés partent, au format accepté par la route", () => {
  const t = tache({ echeance: "2026-12-20" });
  const avant = valeursDeTache(t);
  assert.deepEqual(differences(avant, { ...avant }), {});
  assert.deepEqual(differences(avant, { ...avant, titre: "  Relancer le client  " }), {});
  const diff = differences(avant, { ...avant, echeance: null, responsable: "33333333-3333-4333-8333-333333333333", statut: "done" });
  assert.deepEqual(diff, { echeance: null, responsable: "33333333-3333-4333-8333-333333333333", statut: "done" });
  assert.equal(validerTache(diff, "modification").ok, true);
});

test("client : jeton en en-tête, société jamais envoyée, erreurs traduites", async () => {
  const appels: { url: string; init: RequestInit }[] = [];
  const reponses: Response[] = [
    new Response(JSON.stringify({ taches: [], tronquee: false }), { status: 200 }),
    new Response(JSON.stringify({ error: "Offre Pilotage requise.", offreRequise: "steering" }), { status: 403 }),
    new Response("pas du json", { status: 500 }),
  ];
  const faux = (async (url: string, init: RequestInit) => {
    appels.push({ url, init });
    return reponses.shift()!;
  }) as unknown as typeof fetch;
  const appel = creerAppelTaches(async () => "jeton-test", faux);

  const ok = await appel<{ taches: unknown[] }>("?statut=todo");
  assert.equal(ok.ok, true);
  assert.equal(appels[0].url, "/api/taches?statut=todo");
  assert.equal((appels[0].init.headers as Record<string, string>).Authorization, "Bearer jeton-test");

  const refus = await appel("", { methode: "POST", corps: { titre: "x" } });
  assert.deepEqual(refus, { ok: false, statut: 403, erreur: "Offre Pilotage requise.", offreRequise: "steering" });
  assert.equal(appels[1].init.body, JSON.stringify({ titre: "x" }));
  assert.ok(!String(appels[1].init.body).includes("organization"));

  const panne = await appel("/x");
  assert.equal(panne.ok, false);
  assert.equal(!panne.ok && panne.erreur, "L'opération n'a pas abouti. Réessayez.");

  const sansSession = await creerAppelTaches(async () => null, faux)("");
  assert.equal(!sansSession.ok && sansSession.statut, 401);

  const horsLigne = await creerAppelTaches(async () => "j", (async () => {
    throw new TypeError("réseau");
  }) as unknown as typeof fetch)("");
  assert.equal(!horsLigne.ok && horsLigne.statut, 0);
});

test("garde-fous : l'écran ne lit ni n'écrit les tables, et n'envoie jamais la société", () => {
  for (const fichier of [
    "components/ActionTaches.tsx",
    "components/FicheTache.tsx",
    "components/TachesKanban.tsx",
    "components/TachesCalendrier.tsx",
    "components/TachesGantt.tsx",
    "components/TachesPersonnes.tsx",
    "lib/tachesAffichage.ts",
  ]) {
    const source = readFileSync(fichier, "utf8");
    assert.ok(!/\.from\(\s*["']task/.test(source), `${fichier} : accès direct à une table`);
    assert.ok(!/\.rpc\(/.test(source), `${fichier} : appel direct d'une fonction`);
    assert.ok(!/organization_?[iI]d|societe/.test(source), `${fichier} : société envoyée par le navigateur`);
  }
  const module = readFileSync("components/ActionModule.tsx", "utf8");
  const onglets = readFileSync("lib/actionNavigation.ts", "utf8");
  assert.ok(module.includes("ONGLETS_ACTION.map"), "onglets lus depuis lib/actionNavigation.ts");
  assert.ok(onglets.includes('{ cle: "decision", libelle: "Décision" }') && onglets.includes('{ cle: "suivi", libelle: "Suivi" }'), "Décision et Suivi conservés");
  assert.ok(!module.includes("Qui fait quoi"), "pas de slogan sur l'onglet Tâches");
  assert.match(readFileSync("components/ActionTaches.tsx", "utf8"), /useState<Affichage>\("kanban"\)/, "Kanban par défaut");
});

test("Kanban : colonnes, rang de dépôt, déplacement local identique au serveur", () => {
  const liste = [
    tache({ id: "a", statut: "todo", position: 0 }),
    tache({ id: "b", statut: "todo", position: 1 }),
    tache({ id: "c", statut: "todo", position: 2 }),
    tache({ id: "d", statut: "in_progress", position: 0 }),
  ];
  const col = colonnesKanban(liste);
  assert.deepEqual(col.todo.map((t) => t.id), ["a", "b", "c"]);
  assert.deepEqual(col.done, []);

  // Rang = place parmi les autres cartes de la colonne cible.
  assert.equal(rangDepot(["a", "b", "c"], "c", "a"), 0);
  assert.equal(rangDepot(["a", "b", "c"], "a", "c"), 1);
  assert.equal(rangDepot(["a", "b", "c"], "a", null), 2);
  assert.equal(rangDepot(["a", "b", "c"], "b", "b"), 1);
  assert.equal(rangDepot(["d"], "a", null), 1);
  assert.equal(rangDepot(["d"], "a", "d"), 0);

  // Réordonner dans une colonne.
  const r1 = colonnesKanban(appliquerDeplacement(liste, "c", "todo", 0));
  assert.deepEqual(r1.todo.map((t) => [t.id, t.position]), [["c", 0], ["a", 1], ["b", 2]]);
  // Changer de colonne : l'ancienne est renumérotée, terminée datée.
  const r2 = appliquerDeplacement(liste, "a", "done", 0, "2026-12-16T10:00:00Z");
  const c2 = colonnesKanban(r2);
  assert.deepEqual(c2.todo.map((t) => [t.id, t.position]), [["b", 0], ["c", 1]]);
  assert.deepEqual(c2.done.map((t) => [t.id, t.termineeLe]), [["a", "2026-12-16T10:00:00Z"]]);
  const r3 = appliquerDeplacement(r2, "a", "in_progress", 0);
  assert.equal(r3.find((t) => t.id === "a")!.termineeLe, null);
  assert.deepEqual(colonnesKanban(r3).in_progress.map((t) => t.id), ["a", "d"]);
});

test("dépendances : bloquée tant qu'un prédécesseur connu n'est pas terminé", () => {
  const balance = tache({ id: "balance", statut: "in_progress" });
  const reporting = tache({ id: "reporting", predecesseurs: ["balance", "inconnue"] });
  const parId = new Map([balance, reporting].map((t) => [t.id, t]));
  assert.deepEqual(bloquants(reporting, parId).map((t) => t.id), ["balance"]);
  assert.deepEqual(bloquants({ ...reporting, statut: "done" }, parId), []);
  parId.set("balance", { ...balance, statut: "done" });
  assert.deepEqual(bloquants(reporting, parId), []);
});

test("calendrier : grille du lundi au dimanche, mois voisins, libellés", () => {
  const g = grilleMois("2026-12-16");
  assert.equal(g[0][0], "2026-11-30");
  assert.equal(g.at(-1)![6], "2027-01-03");
  assert.ok(g.every((s) => s.length === 7));
  assert.equal(grilleMois("2027-02-01").length, 4); // février 2027 commence un lundi
  assert.equal(moisVoisin("2026-12-31", 1), "2027-01-01");
  assert.equal(moisVoisin("2026-01-15", -1), "2025-12-01");
  assert.equal(libelleMois("2026-12-01"), "décembre 2026");
  assert.equal(debutDeSemaine("2026-12-20"), "2026-12-14");
  assert.equal(ecartJours("2026-12-30", "2027-01-02"), 3);
});

test("intervalles : une date = un jour ; décalage et glissements du Gantt sans inverser les bornes", () => {
  assert.deepEqual(intervalle({ debut: null, echeance: "2026-12-20" }), { du: "2026-12-20", au: "2026-12-20" });
  assert.deepEqual(intervalle({ debut: "2026-12-18", echeance: "2026-12-20" }), { du: "2026-12-18", au: "2026-12-20" });
  assert.equal(intervalle({ debut: null, echeance: null }), null);
  assert.deepEqual(decaler({ debut: null, echeance: "2026-12-31" }, 2), { debut: null, echeance: "2027-01-02" });

  const base = { debut: "2027-01-04", echeance: "2027-01-08" };
  assert.deepEqual(datesApres(base, "deplacer", 7), { debut: "2027-01-11", echeance: "2027-01-15" });
  assert.deepEqual(datesApres(base, "fin", 3), { debut: "2027-01-04", echeance: "2027-01-11" });
  assert.deepEqual(datesApres(base, "fin", -10), { debut: "2027-01-04", echeance: "2027-01-04" });
  assert.deepEqual(datesApres(base, "debut", -2), { debut: "2027-01-02", echeance: "2027-01-08" });
  assert.deepEqual(datesApres(base, "debut", 9), { debut: "2027-01-08", echeance: "2027-01-08" });
  // Échéance seule : étirer le début crée un intervalle complet.
  assert.deepEqual(datesApres({ debut: null, echeance: "2027-01-08" }, "debut", -3), { debut: "2027-01-05", echeance: "2027-01-08" });

  const b = bornesGantt([{ debut: "2026-10-01", echeance: "2026-10-03" }, { debut: null, echeance: "2027-06-30" }], "2026-12-16");
  assert.equal(new Date(`${b.du}T00:00:00Z`).getUTCDay(), 1);
  assert.equal(new Date(`${b.au}T00:00:00Z`).getUTCDay(), 0);
  assert.ok(b.du <= "2026-09-24" && b.au >= "2027-07-14");
});
