import { ajouterJours, estDateValide, genererOccurrencesRecurrentes, parseDateISO, toISODate } from "./dates";
import { normaliserPonderations, totalDansTolerance, totalPonderations } from "./saisonnalite";
import type { EtageDepense } from "./futurPnl";
import type { ChargeFixe, RentreeReguliere } from "./types";
import type { EtageLongTerme, LigneStrategique, ModeleStrategique } from "./strategieMoteur";

// Long terme — reprise des charges fixes et des rentrées régulières de Futur dans l'Activité
// actuelle. Fonctions pures.
//
// INITIALISATION, PAS LIAISON : une ligne reprise devient une hypothèse Long terme comme une autre.
// Elle garde seulement la référence de sa source (type + identifiant réel, jamais le libellé) et
// l'empreinte de la source au moment de la reprise : de quoi reconnaître une source déjà reprise,
// signaler un écart, une source supprimée ou une nouveauté — sans jamais rien écraser ni recréer
// d'office une ligne que l'utilisateur a retirée.
//
// Conventions reprises de Futur, sans second moteur de récurrence :
//  - montant annuel = occurrences de la récurrence sur une année civile entière
//    (lib/dates.ts::genererOccurrencesRecurrentes) × montant d'une occurrence. C'est un montant
//    « année pleine » : le Long terme le répartit sur les mois de son année et ne compte que les mois
//    compris entre la première occurrence et la date de fin (lib/strategieMoteur.ts::serieRepartie).
//  - rentrée saisonnalisée : son montant annuel et ses 12 coefficients mensuels.
//  - étage P&L : celui de la charge ; « TVA » est présentée sous Extra P&L comme dans Futur
//    (lib/futurPnl.ts::GROUPES_ETAGE) ; sans étage → À classer.
//  - montants tels que saisis dans Futur (trésorerie : TTC quand la dépense porte de la TVA) — aucun
//    taux de TVA n'est inventé (arbitrage d'Enis, 2026-12-08).
// Hors périmètre : lignes ponctuelles, charges « À couper » (et charges calculées sur une source
// coupée), lignes terminées avant le début de la projection.

export type TypeOrigine = "charge_fixe" | "rentree_reguliere";

export interface CleOrigine {
  type: TypeOrigine;
  id: string;
}

export interface OrigineFutur extends CleOrigine {
  empreinte: string; // état de la source lors de la reprise (ou du dernier « Garder mes hypothèses »)
}

export function memeOrigine(a: CleOrigine, b: CleOrigine): boolean {
  return a.type === b.type && a.id === b.id;
}

export type SourceFutur = { type: "charge_fixe"; source: ChargeFixe } | { type: "rentree_reguliere"; source: RentreeReguliere };

export interface DonneesFutur {
  chargesFixes: ChargeFixe[];
  rentreesRegulieres: RentreeReguliere[];
}

/** Ligne non reprise, avec sa raison (affichée dans « Actualiser depuis Futur »). */
export interface SourceEcartee {
  origine: CleOrigine;
  libelle: string;
  raison: string;
  // true : hors périmètre par nature (ponctuelle, coupée, terminée) — pas un problème à traiter.
  silencieuse: boolean;
}

function arrondirCentimes(n: number): number {
  return Math.round(n * 100) / 100;
}

function libelleSource(s: SourceFutur): string {
  return s.source.libelle.trim().slice(0, 120) || "(sans libellé)";
}

function dateDebutSource(s: SourceFutur): string {
  return s.type === "charge_fixe" ? s.source.datePrevue : s.source.dateDebut;
}

function frequenceSource(s: SourceFutur) {
  return s.type === "charge_fixe" ? s.source.recurrence : s.source.frequence;
}

export function cleSource(s: SourceFutur): CleOrigine {
  return { type: s.type, id: s.source.id };
}

export function sourcesFutur(donnees: DonneesFutur): SourceFutur[] {
  return [
    ...donnees.rentreesRegulieres.map((source) => ({ type: "rentree_reguliere" as const, source })),
    ...donnees.chargesFixes.map((source) => ({ type: "charge_fixe" as const, source })),
  ];
}

/**
 * Empreinte d'une source : uniquement ce qui fait l'hypothèse économique (montant, rythme, dates,
 * calcul, saisonnalité, étage, état « À couper »). Comparée à celle enregistrée sur la ligne pour
 * détecter une modification dans Futur — jamais pour retrouver une ligne (l'identifiant sert à ça).
 */
export function empreinteSource(s: SourceFutur): string {
  if (s.type === "charge_fixe") {
    const c = s.source;
    return JSON.stringify(["cf", c.libelle.trim(), c.modeMontant === "calcule" ? null : c.montant, c.datePrevue, c.recurrence, c.dateFin, c.modeMontant, c.tauxCalcul, c.sourceCalculType, c.sourceCalculId, c.aCouper, c.etagePnlManuel ?? null]);
  }
  const r = s.source;
  const profil = r.modeMontant === "saisonnalise" ? r.profilSaisonnalite : null;
  return JSON.stringify(["rr", r.libelle.trim(), r.modeMontant === "saisonnalise" ? null : r.montant, r.dateDebut, r.frequence, r.dateFin, r.modeMontant, profil?.montantAnnuel ?? null, profil?.ponderationsMensuelles ?? null]);
}

/**
 * Nombre d'occurrences de la récurrence sur l'année civile `annee` entière, avec la génération
 * d'occurrences de Futur. L'ancre est reculée d'un nombre entier de pas pour précéder le 1er
 * janvier : la phase (jour de semaine, jour du mois) est conservée, le début réel de la ligne est
 * porté par sa première occurrence dans le Long terme.
 */
export function occurrencesAnneePleine(dateDebut: string, frequence: "quotidien" | "hebdomadaire" | "mensuel", annee: number): number {
  if (frequence === "mensuel") return 12;
  const pas = frequence === "quotidien" ? 1 : 7;
  const debutAnnee = new Date(annee, 0, 1);
  let ancre = parseDateISO(dateDebut);
  if (ancre > debutAnnee) {
    const jours = Math.round((ancre.getTime() - debutAnnee.getTime()) / 86_400_000);
    ancre = ajouterJours(ancre, -Math.ceil(jours / pas) * pas);
  }
  const finAnnee = new Date(annee, 11, 31);
  return genererOccurrencesRecurrentes(toISODate(ancre), frequence, null, finAnnee).filter((d) => d.getFullYear() === annee).length;
}

/** Jour d'ancrage du Long terme : 1 à 28 (un 29, 30 ou 31 devient le 28 du même mois). */
function ancrage(date: string): string {
  const jour = Number(date.slice(8, 10));
  return jour > 28 ? `${date.slice(0, 8)}28` : date;
}

function etageDepuisFutur(etage: EtageDepense | null | undefined): EtageLongTerme | null {
  if (!etage) return null;
  return etage === "vat" ? "extra_pnl" : etage;
}

function ligneBase(s: SourceFutur, id: string): LigneStrategique {
  return {
    id,
    direction: s.type === "charge_fixe" ? "sortie" : "entree",
    libelle: libelleSource(s),
    mode: "annuel",
    nature: s.type === "rentree_reguliere" ? "ca" : null,
    dateDebut: null,
    dateFin: null,
    modeMontants: "saisie",
    montantsAnnuels: null,
    croissance: null,
    ponderations: null,
    repartitionRef: null,
    montant: null,
    sources: null,
    taux: null,
    decalage: "meme_periode",
    repartition: null,
    montantInitial: null,
    etage: s.type === "charge_fixe" ? etageDepuisFutur(s.source.etagePnlManuel) : null,
    cible: null,
    origine: { type: s.type, id: s.source.id, empreinte: empreinteSource(s) },
  };
}

export type ResultatConversion = { ok: true; ligne: LigneStrategique } | { ok: false; raison: string; silencieuse: boolean; attente?: CleOrigine };

/**
 * Convertit UNE source en ligne Long terme. `ligneDeSource` donne l'identifiant de la ligne Long
 * terme qui porte déjà une source (charge calculée : sa base doit être reprise, sinon la relation
 * B = A × x ne peut pas être conservée et la charge n'est pas reprise).
 */
export function convertirSource(
  s: SourceFutur,
  options: { id: string; dateDepart: string; annees: number[]; ligneDeSource: (cle: CleOrigine) => string | null; donnees: DonneesFutur }
): ResultatConversion {
  const { dateDepart, annees } = options;
  const frequence = frequenceSource(s);
  const debut = dateDebutSource(s);
  const fin = s.source.dateFin;
  if (frequence === "ponctuel") return { ok: false, raison: "ponctuelle : couverte par Futur, non reprise.", silencieuse: true };
  if (!estDateValide(debut)) return { ok: false, raison: "date de début invalide dans Futur.", silencieuse: false };
  if (fin !== null && estDateValide(fin) && fin < dateDepart) return { ok: false, raison: "terminée avant aujourd'hui.", silencieuse: true };
  if (s.type === "charge_fixe" && s.source.aCouper) return { ok: false, raison: "« À couper » dans Futur : non reprise.", silencieuse: true };

  const ligne = ligneBase(s, options.id);
  ligne.dateDebut = ancrage(debut);
  ligne.dateFin = fin && estDateValide(fin) ? fin : null;

  // Charge calculée : B = A × x, conservée si A est reprise dans le Long terme.
  if (s.type === "charge_fixe" && s.source.modeMontant === "calcule") {
    const c = s.source;
    if (c.tauxCalcul === null || !Number.isFinite(c.tauxCalcul) || c.tauxCalcul < 0 || !c.sourceCalculId || !c.sourceCalculType) {
      return { ok: false, raison: "charge calculée sans taux ou sans source valide dans Futur.", silencieuse: false };
    }
    const cleBase: CleOrigine = { type: c.sourceCalculType, id: c.sourceCalculId };
    const base = cleBase.type === "charge_fixe" ? options.donnees.chargesFixes.find((x) => x.id === cleBase.id) : options.donnees.rentreesRegulieres.find((x) => x.id === cleBase.id);
    if (!base) return { ok: false, raison: "charge calculée : sa source n'existe plus dans Futur.", silencieuse: false };
    if (cleBase.type === "charge_fixe" && (base as ChargeFixe).aCouper) return { ok: false, raison: "charge calculée sur une charge « À couper » : non reprise.", silencieuse: true };
    // Le Long terme calcule « même période » sur toute la durée de la base : une charge calculée qui
    // démarre plus tard ou s'arrête avant sa base n'a pas d'équivalent exact — signalée, pas devinée.
    const debutBase = cleBase.type === "charge_fixe" ? (base as ChargeFixe).datePrevue : (base as RentreeReguliere).dateDebut;
    const finBase = base.dateFin;
    // Démarrage tardif : seulement s'il tombe après la fenêtre de Futur (J+180) et plus d'un mois
    // après sa source (en deçà, la première période de Futur couvre déjà un cycle complet).
    const limite = [toISODate(ajouterJours(parseDateISO(dateDepart), 180)), toISODate(ajouterJours(parseDateISO(debutBase), 31))].sort()[1];
    if (debut > limite) return { ok: false, raison: `charge calculée qui démarre le ${debut}, après sa source : à saisir dans le Long terme (base « ${base.libelle.trim()} », ${c.tauxCalcul} %).`, silencieuse: false };
    if (fin !== null && (finBase === null || fin < finBase)) return { ok: false, raison: `charge calculée qui s'arrête le ${fin}, avant sa source : à saisir dans le Long terme (base « ${base.libelle.trim()} », ${c.tauxCalcul} %).`, silencieuse: false };
    const idBase = options.ligneDeSource(cleBase);
    if (!idBase) return { ok: false, raison: `charge calculée sur « ${base.libelle.trim()} », qui n'est pas dans le Long terme.`, silencieuse: false, attente: cleBase };
    return {
      ok: true,
      ligne: {
        ...ligne,
        mode: "calcule",
        dateDebut: null,
        dateFin: null,
        montantsAnnuels: null,
        sources: { type: "lignes", ids: [idBase], perimetre: "modele", inclureScenarios: true },
        taux: c.tauxCalcul,
        decalage: "meme_periode",
        repartition: "variable",
      },
    };
  }

  // Rentrée saisonnalisée : montant annuel et coefficients mensuels de Futur.
  if (s.type === "rentree_reguliere" && s.source.modeMontant === "saisonnalise") {
    const profil = s.source.profilSaisonnalite;
    if (!profil || profil.ponderationsMensuelles.length !== 12 || !Number.isFinite(profil.montantAnnuel) || profil.montantAnnuel < 0 || !totalDansTolerance(totalPonderations(profil.ponderationsMensuelles))) {
      return { ok: false, raison: "saisonnalité incomplète dans Futur.", silencieuse: false };
    }
    const poids = normaliserPonderations(profil.ponderationsMensuelles).map((p) => Math.round(p * 100) / 100);
    const ecart = Math.round((100 - poids.reduce((a, p) => a + p, 0)) * 100) / 100;
    if (ecart !== 0) {
      const i = poids.reduce((iMax, p, j) => (p > poids[iMax] ? j : iMax), 0);
      poids[i] = Math.round((poids[i] + ecart) * 100) / 100;
    }
    const uniforme = poids.every((p) => Math.abs(p - 100 / 12) < 0.01);
    return {
      ok: true,
      ligne: { ...ligne, montantsAnnuels: Object.fromEntries(annees.map((a) => [String(a), arrondirCentimes(profil.montantAnnuel)])), ponderations: uniforme ? null : poids },
    };
  }

  const montant = s.source.montant;
  if (!Number.isFinite(montant) || montant < 0) return { ok: false, raison: "montant invalide dans Futur.", silencieuse: false };
  const f = frequence as "quotidien" | "hebdomadaire" | "mensuel";
  return {
    ok: true,
    ligne: { ...ligne, montantsAnnuels: Object.fromEntries(annees.map((a) => [String(a), arrondirCentimes(montant * occurrencesAnneePleine(debut, f, a))])) },
  };
}

export interface ResultatImport {
  lignes: LigneStrategique[];
  ecartees: SourceEcartee[];
}

/**
 * Convertit des sources (non encore reprises) en lignes : bases d'abord, puis charges calculées
 * dont la base est reprise (ici ou déjà dans le modèle). `lignesExistantes` : lignes du modèle.
 */
export function convertirSources(
  sources: SourceFutur[],
  options: { dateDepart: string; annees: number[]; donnees: DonneesFutur; lignesExistantes: LigneStrategique[]; nouvelId: () => string }
): ResultatImport {
  const lignes: LigneStrategique[] = [];
  const ecartees: SourceEcartee[] = [];
  const ligneDeSource = (cle: CleOrigine) => [...options.lignesExistantes, ...lignes].find((l) => l.origine && memeOrigine(l.origine, cle))?.id ?? null;
  const ordre = [...sources].sort((a, b) => Number(estCalculee(a)) - Number(estCalculee(b)));
  for (const s of ordre) {
    const r = convertirSource(s, { id: options.nouvelId(), dateDepart: options.dateDepart, annees: options.annees, ligneDeSource, donnees: options.donnees });
    if (r.ok) lignes.push(r.ligne);
    else ecartees.push({ origine: cleSource(s), libelle: libelleSource(s), raison: r.raison, silencieuse: r.silencieuse });
  }
  // Ordre d'affichage : celui de Futur (rentrées, puis charges).
  const rang = new Map(sources.map((s, i) => [`${s.type}:${s.source.id}`, i]));
  lignes.sort((a, b) => (rang.get(`${a.origine!.type}:${a.origine!.id}`) ?? 0) - (rang.get(`${b.origine!.type}:${b.origine!.id}`) ?? 0));
  return { lignes, ecartees };
}

function estCalculee(s: SourceFutur): boolean {
  return s.type === "charge_fixe" && s.source.modeMontant === "calcule";
}

// ------------------------------------------------------------------------------------------------
// État d'un modèle face à Futur (« Actualiser depuis Futur »)
// ------------------------------------------------------------------------------------------------

/** Un modèle est « lié » à Futur dès qu'une reprise a eu lieu (ligne reprise ou source retirée). */
export function modeleLieAFutur(modele: ModeleStrategique): boolean {
  return modele.lignes.some((l) => !!l.origine) || (modele.originesRetirees?.length ?? 0) > 0;
}

export interface EcartSource {
  ligneId: string;
  libelle: string;
  proposee: LigneStrategique | null; // reprise de la source actuelle (même identifiant de ligne) ; null = non convertible
  raison: string | null; // si non convertible
}

export interface CorrespondancePossible {
  ligneId: string; // ligne saisie à la main (sans origine)
  origine: CleOrigine;
  libelleSource: string;
}

export interface EtatFutur {
  nouvelles: LigneStrategique[]; // sources jamais reprises ni retirées, convertibles
  ecartees: SourceEcartee[]; // sources jamais reprises ni retirées, non convertibles
  ecarts: EcartSource[]; // sources reprises, modifiées depuis dans Futur
  supprimees: { ligneId: string; libelle: string }[]; // sources reprises, supprimées dans Futur
  correspondances: CorrespondancePossible[]; // modèle saisi à la main : rapprochements à valider
}

function normaliserLibelle(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Compare le modèle à Futur. N'écrit rien : la fiche propose, l'utilisateur décide.
 * Correspondances (modèle saisi à la main, lignes sans origine) : même sens ET libellé identique
 * une fois normalisé ET même montant annuel la première année — proposées, jamais appliquées.
 */
export function etatFutur(modele: ModeleStrategique, donnees: DonneesFutur, options: { dateDepart: string; annees: number[]; nouvelId: () => string }): EtatFutur {
  const sources = sourcesFutur(donnees);
  const retirees = modele.originesRetirees ?? [];
  const reprises = modele.lignes.filter((l) => l.origine);
  const connue = (cle: CleOrigine) => reprises.some((l) => memeOrigine(l.origine!, cle)) || retirees.some((r) => memeOrigine(r, cle));
  const aConvertir = sources.filter((s) => !connue(cleSource(s)));
  const { lignes: nouvelles, ecartees } = convertirSources(aConvertir, { ...options, donnees, lignesExistantes: modele.lignes });

  const ecarts: EcartSource[] = [];
  const supprimees: { ligneId: string; libelle: string }[] = [];
  for (const l of reprises) {
    const s = sources.find((x) => memeOrigine(cleSource(x), l.origine!));
    if (!s) {
      supprimees.push({ ligneId: l.id, libelle: l.libelle });
      continue;
    }
    if (empreinteSource(s) === l.origine!.empreinte) continue;
    const ligneDeSource = (cle: CleOrigine) => modele.lignes.find((x) => x.origine && memeOrigine(x.origine, cle))?.id ?? null;
    const r = convertirSource(s, { id: l.id, dateDepart: options.dateDepart, annees: options.annees, ligneDeSource, donnees });
    ecarts.push({ ligneId: l.id, libelle: l.libelle, proposee: r.ok ? r.ligne : null, raison: r.ok ? null : r.raison });
  }

  const correspondances: CorrespondancePossible[] = [];
  const premiere = String(options.annees[0]);
  for (const n of nouvelles) {
    const candidates = modele.lignes.filter(
      (l) =>
        !l.origine &&
        l.direction === n.direction &&
        normaliserLibelle(l.libelle) === normaliserLibelle(n.libelle) &&
        l.mode === "annuel" &&
        n.mode === "annuel" &&
        Math.abs((l.montantsAnnuels?.[premiere] ?? NaN) - (n.montantsAnnuels?.[premiere] ?? NaN)) < 0.01
    );
    if (candidates.length === 1) correspondances.push({ ligneId: candidates[0].id, origine: n.origine!, libelleSource: n.libelle });
  }
  return { nouvelles, ecartees, ecarts, supprimees, correspondances };
}

/** Résumé lisible d'une source (« 5 000 € / mois », « 120 000 € / an, saisonnalisé »…). */
export function resumeSource(s: SourceFutur, format: (n: number) => string): string {
  if (s.type === "charge_fixe" && s.source.modeMontant === "calcule") return `${s.source.tauxCalcul ?? "?"} % de sa source`;
  if (s.type === "rentree_reguliere" && s.source.modeMontant === "saisonnalise") return `${format(s.source.profilSaisonnalite?.montantAnnuel ?? 0)} / an, saisonnalisé`;
  const rythme = { quotidien: "jour", hebdomadaire: "semaine", mensuel: "mois", ponctuel: "fois" }[frequenceSource(s)];
  return `${format(s.source.montant)} / ${rythme}`;
}
