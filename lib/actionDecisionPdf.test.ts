import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { lirePhotographieDecision, PhotographieDecision } from "./actionDecision";
import { genererPdfDecision, nomFichierDecision } from "./actionDecisionPdf";

// Photographie telle qu'enregistrée en base : le PDF ne lit rien d'autre.
const PHOTO: PhotographieDecision = {
  version: 1,
  organisation: "Société test",
  donneesLuesLe: "2026-12-07T09:58:00.000Z",
  decideur: { id: "u1", email: "dirigeant@test.local" },
  chantier: null,
  decision: {
    retenue: "Engager un chantier de restauration de la rentabilité",
    changement: "Hausse de prix de 6 % et renégociation des achats",
    justification: "Réduire le risque de rupture de trésorerie en février.",
    reserves: "",
  },
  elements: [
    {
      id: "e1",
      source: { type: "passe_pnl", cle: "encaissements", typePeriode: "month", periodeDebut: "2026-11-01", comparaison: "aucune" },
      lecture: {
        disponible: true,
        libelle: "Encaissements",
        origine: "Passé › P&L",
        mention: "HT estimé",
        unite: "eur",
        uniteLibre: null,
        valeur: 85_000,
        valeurTexte: null,
        raison: null,
        periode: { libelle: "Novembre 2026", debut: "2026-11-01", fin: "2026-11-30" },
        provisoire: false,
        sens: "up",
        comparaison: null,
        serie: { titre: "Douze derniers mois", forme: "barres", unite: "eur", points: [{ libelle: "Octobre 2026", valeur: 90_000 }, { libelle: "Novembre 2026", valeur: 85_000 }] },
        parametres: [{ libelle: "Lecture des montants", valeur: "HT estimé" }],
        avertissements: [],
      },
      critere: { type: "seuil", porte: "valeur", operateur: ">=", seuil: 100_000 },
      reponse: null,
      resultat: "non_satisfait",
      statut: "non_valide",
      commentaire: "Activité insuffisante.",
    },
    {
      id: "e2",
      source: { type: "futur_projection", cle: "rupture" },
      lecture: {
        disponible: true,
        libelle: "Rupture de trésorerie projetée",
        origine: "Futur › Projection de trésorerie",
        mention: "TTC",
        unite: "date",
        uniteLibre: null,
        valeur: null,
        valeurTexte: "10 févr. 2027",
        raison: null,
        periode: { libelle: "Projection", debut: "2026-12-07", fin: "2027-03-07" },
        provisoire: false,
        sens: "up",
        comparaison: null,
        serie: { titre: "Solde projeté", forme: "courbe", unite: "eur", points: [{ libelle: "7 déc. 2026", valeur: 40_000 }, { libelle: "10 févr. 2027", valeur: -12_000 }] },
        parametres: [{ libelle: "Solde de départ", valeur: "40 000 €" }],
        avertissements: [],
      },
      critere: { type: "qualitatif", texte: "Aucune rupture sur l'horizon" },
      reponse: "non",
      resultat: "non_satisfait",
      statut: "non_valide",
      commentaire: "",
    },
    {
      // Saisie libre longue : sa valeur doit rester dans sa colonne de la synthèse.
      id: "e3",
      source: { type: "saisie_libre", nature: "constat", intitule: "Hausse des tarifs fournisseurs", valeur: "Deux fournisseurs annoncent une hausse de 8 % au 1er janvier, confirmée par courrier recommandé reçu le 2 décembre.", origine: "" },
      lecture: {
        disponible: true,
        libelle: "Hausse des tarifs fournisseurs",
        origine: "Saisie libre · Constat",
        mention: null,
        unite: "texte",
        uniteLibre: null,
        valeur: null,
        valeurTexte: "Deux fournisseurs annoncent une hausse de 8 % au 1er janvier, confirmée par courrier recommandé reçu le 2 décembre.",
        raison: null,
        periode: null,
        provisoire: false,
        sens: null,
        comparaison: null,
        serie: null,
        parametres: [],
        avertissements: ["Élément saisi par l'utilisateur : il ne provient pas des données de Novanta."],
      },
      critere: null,
      reponse: null,
      resultat: "sans_critere",
      statut: "valide_reserve",
      commentaire: "",
    },
  ],
  revision: { revisesId: null, numero: 1 },
};

const policeLocale = (fichier: string) => readFile(path.join(import.meta.dirname, "../public/fonts", fichier)).then((b) => new Uint8Array(b));

test("PDF de décision : un vrai fichier, généré depuis la seule photographie", async () => {
  const relue = lirePhotographieDecision(JSON.parse(JSON.stringify(PHOTO)));
  assert.ok(relue);
  const octets = (await genererPdfDecision(relue!, { valideeLe: "2026-12-07T10:02:00.000Z" }, policeLocale)) as ArrayBuffer;
  if (process.env.PDF_DECISION_SORTIE) await writeFile(process.env.PDF_DECISION_SORTIE, Buffer.from(octets));
  const texte = Buffer.from(octets).toString("latin1");
  assert.ok(texte.startsWith("%PDF-"));
  assert.ok(octets.byteLength > 10_000);
  // Lexend embarquée (identité visuelle), pages A4 portrait.
  assert.match(texte, /\/FontName \/[A-Z+]*Lexend/);
  assert.match(texte, /\/MediaBox \[0 0 595\.27/);
  assert.equal(nomFichierDecision(PHOTO, "2026-12-07T10:02:00.000Z"), "Novanta - Décision - Engager un chantier de restauration de la rentabilité - 2026-12-07.pdf");
});
