import type { jsPDF } from "jspdf";
import {
  decompteStatuts,
  ElementPhotographie,
  evaluationFigee,
  EvaluationHistorique,
  formatDecompte,
  formatEvolution,
  formatNombreUnite,
  formatTauxPct,
  formatValeurLecture,
  LIBELLES_CAUSE,
  libelleCritere,
  libellePortee,
  libelleStatut,
  LIBELLES_RESULTAT,
  lignesDecompte,
  OPERATEURS,
  PhotographieDecision,
  porteeDuCritere,
  SerieLecture,
  texteCause,
} from "./actionDecision";
import { formatJourLong, TYPES_PERIODE } from "./actionChantier";
import { NEUTRES, TEINTE_DEGRADATION, TEINTE_SERIE_PRINCIPALE } from "./dataviz";
import { formatKiloEuros } from "./format";
import { textePdf } from "./pastPdfModel";

/**
 * PDF de justification d'une décision du module Action (A4 portrait). Il est composé UNIQUEMENT à
 * partir de la photographie enregistrée à la validation (PhotographieDecision) : régénéré des mois
 * plus tard, il restitue les données qui ont justifié la décision, jamais les données actuelles.
 * Les graphiques sont redessinés depuis les séries photographiées.
 *
 * Module chargé à la demande : jsPDF n'alourdit pas le module Action tant qu'on n'exporte pas.
 */

const PAGE = { largeur: 595.28, hauteur: 841.89, marge: 42 };
const DROITE = PAGE.largeur - PAGE.marge;
const LARGEUR = DROITE - PAGE.marge;
const HAUT = 78;
const BAS = PAGE.hauteur - 58;
const ROSE = "#F02894";
const POLICE = "Lexend";

/** Caractères absents de Lexend remplacés, en plus de ceux que textePdf traite déjà. */
function textePolice(texte: string): string {
  return textePdf(texte).replace(/›/g, ">");
}

interface Style {
  taille: number;
  gras?: boolean;
  couleur?: string;
  aDroite?: boolean;
  capitales?: boolean;
}

function ecrire(doc: jsPDF, texte: string, x: number, y: number, style: Style): number {
  doc.setFont(POLICE, style.gras ? "bold" : "normal");
  doc.setFontSize(style.taille);
  doc.setTextColor(style.couleur ?? NEUTRES.encre);
  const espacement = style.capitales ? 0.8 : 0;
  const ligne = textePolice(style.capitales ? texte.toUpperCase() : texte);
  const largeur = doc.getTextWidth(ligne) + espacement * Math.max(0, ligne.length - 1);
  doc.text(ligne, style.aDroite ? x - largeur : x, y, { charSpace: espacement });
  return largeur;
}

function lignes(doc: jsPDF, texte: string, largeur: number, style: Style): string[] {
  doc.setFont(POLICE, style.gras ? "bold" : "normal");
  doc.setFontSize(style.taille);
  return doc.splitTextToSize(textePolice(texte), largeur) as string[];
}

function trait(doc: jsPDF, x1: number, y: number, x2: number, couleur: string = NEUTRES.bordure, epaisseur = 0.6) {
  doc.setDrawColor(couleur);
  doc.setLineWidth(epaisseur);
  doc.line(x1, y, x2, y);
}

/** Curseur vertical avec saut de page : rien n'est coupé en bas de page. */
class Mise {
  y = HAUT;
  constructor(private doc: jsPDF) {}
  assurer(hauteur: number) {
    if (this.y + hauteur > BAS) {
      this.doc.addPage("a4", "portrait");
      this.y = HAUT;
    }
  }
  paragraphe(texte: string, style: Style, x = PAGE.marge, largeur = LARGEUR) {
    const interligne = style.taille * 1.4;
    for (const l of lignes(this.doc, texte, largeur, style)) {
      this.assurer(interligne);
      ecrire(this.doc, l, x, this.y + style.taille, style);
      this.y += interligne;
    }
  }
  titreSection(texte: string) {
    this.assurer(40);
    this.y += 14;
    ecrire(this.doc, texte, PAGE.marge, this.y + 8, { taille: 8, gras: true, capitales: true });
    this.y += 14;
    trait(this.doc, PAGE.marge, this.y, DROITE, NEUTRES.encre, 0.8);
    this.y += 8;
  }
}

const formatHorodatage = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

export function horodatage(iso: string): string {
  return formatHorodatage.format(new Date(iso));
}

// --- Graphique d'un élément, redessiné depuis la série photographiée --------------------------------

function graphique(doc: jsPDF, serie: SerieLecture, x: number, y: number, l: number, h: number) {
  const valeurs = serie.points.map((p) => p.valeur).filter((v): v is number => v !== null);
  if (valeurs.length === 0) return;
  const max = Math.max(0, ...valeurs);
  const min = Math.min(0, ...valeurs);
  const etendue = max - min || 1;
  const yDe = (v: number) => y + ((max - v) / etendue) * h;
  const zero = yDe(0);
  trait(doc, x, zero, x + l, NEUTRES.secondaire, 0.4);
  const n = serie.points.length;
  if (serie.forme === "barres") {
    const pas = l / n;
    const largeurBarre = Math.min(26, Math.max(2, pas * 0.62));
    serie.points.forEach((p, i) => {
      const bx = x + i * pas + (pas - largeurBarre) / 2;
      if (p.valeur === null) {
        trait(doc, bx, zero, bx + largeurBarre, NEUTRES.autres, 0.6);
        return;
      }
      doc.setFillColor(p.valeur < 0 ? TEINTE_DEGRADATION : TEINTE_SERIE_PRINCIPALE);
      const haut = Math.min(yDe(p.valeur), zero);
      doc.rect(bx, haut, largeurBarre, Math.max(0.6, Math.abs(yDe(p.valeur) - zero)), "F");
    });
  } else {
    doc.setDrawColor(TEINTE_SERIE_PRINCIPALE);
    doc.setLineWidth(1.2);
    let precedent: [number, number] | null = null;
    serie.points.forEach((p, i) => {
      if (p.valeur === null) {
        precedent = null;
        return;
      }
      const point: [number, number] = [x + (n === 1 ? l / 2 : (i / (n - 1)) * l), yDe(p.valeur)];
      if (precedent) doc.line(precedent[0], precedent[1], point[0], point[1]);
      precedent = point;
    });
  }
  const etiquette = (v: number) => (serie.unite === "eur" ? formatKiloEuros(v, Math.abs(v) < 10_000 ? 1 : 0) : formatNombreUnite(v, serie.unite, null));
  ecrire(doc, etiquette(max), x - 4, y + 3, { taille: 6, couleur: NEUTRES.secondaire, aDroite: true });
  if (min < 0) ecrire(doc, etiquette(min), x - 4, y + h, { taille: 6, couleur: NEUTRES.secondaire, aDroite: true });
  ecrire(doc, serie.points[0].libelle, x, y + h + 10, { taille: 6, couleur: NEUTRES.secondaire });
  ecrire(doc, serie.points[n - 1].libelle, x + l, y + h + 10, { taille: 6, couleur: NEUTRES.secondaire, aDroite: true });
}

/**
 * Historique figé (lisible sans interaction) : une barre par période, colorée par SON résultat
 * (satisfait / non satisfait ; neutre sans critère), la valeur écrite au-dessus de chaque barre,
 * la période sélectionnée encadrée, le seuil en tirets et la moyenne en pointillés.
 */
function graphiqueHistorique(doc: jsPDF, serie: SerieLecture, evaluation: EvaluationHistorique | null, x: number, y: number, l: number, h: number) {
  const points = serie.points;
  const n = points.length;
  const valeurs = points.map((p) => p.valeur).filter((v): v is number => v !== null);
  const repere = [0, ...valeurs];
  if (evaluation) repere.push(evaluation.seuil);
  const moyenne = evaluation?.portee === "moyenne" && evaluation.moyenne !== null ? evaluation.moyenne : null;
  if (moyenne !== null) repere.push(moyenne);
  const max = Math.max(...repere);
  const min = Math.min(...repere);
  const etendue = max - min || 1;
  // Place réservée sous une barre négative pour son étiquette : jamais sur les libellés d'axe.
  const hTrace = min < 0 ? h - 7 : h;
  const yDe = (v: number) => y + ((max - v) / etendue) * hTrace;
  const zero = yDe(0);
  trait(doc, x, zero, x + l, NEUTRES.secondaire, 0.4);
  const etiquettes: { texte: string; x: number; y: number }[] = [];
  const pas = l / n;
  const largeurBarre = Math.min(24, Math.max(3, pas * 0.56));
  const etiquette = (v: number) => (serie.unite === "eur" ? formatKiloEuros(v, Math.abs(v) < 10_000 ? 1 : 0) : formatNombreUnite(v, serie.unite, null));
  points.forEach((p, i) => {
    const cx = x + i * pas + pas / 2;
    const bx = cx - largeurBarre / 2;
    const selection = p.selectionnee === true || (p.selectionnee === undefined && i === n - 1);
    const resultat = evaluation ? evaluation.resultats[i] : null;
    let haut = zero - 5;
    let hauteur = 5;
    if (p.valeur === null) {
      doc.setDrawColor(NEUTRES.secondaire);
      doc.setLineWidth(0.4);
      doc.setLineDashPattern([1.5, 1.5], 0);
      doc.rect(bx, haut, largeurBarre, hauteur, "S");
      doc.setLineDashPattern([], 0);
      doc.setFont(POLICE, "normal");
      doc.setFontSize(5.5);
      ecrire(doc, "n.é.", cx - doc.getTextWidth("n.é.") / 2, haut - (selection ? 5 : 3), { taille: 5.5, couleur: NEUTRES.secondaire });
    } else {
      haut = Math.min(yDe(p.valeur), zero);
      hauteur = Math.max(0.6, Math.abs(yDe(p.valeur) - zero));
      doc.setFillColor(resultat === "satisfait" ? TEINTE_SERIE_PRINCIPALE : resultat === "non_satisfait" ? TEINTE_DEGRADATION : NEUTRES.autres);
      doc.rect(bx, haut, largeurBarre, hauteur, "F");
      const texte = etiquette(p.valeur);
      doc.setFont(POLICE, "normal");
      doc.setFontSize(5.5);
      const lt = doc.getTextWidth(textePolice(texte));
      const ecart = selection ? 2 : 0;
      const yTexte = p.valeur < 0 ? haut + hauteur + 6 + ecart : haut - 2.5 - ecart;
      etiquettes.push({ texte, x: cx - lt / 2, y: yTexte });
    }
    if (selection) {
      doc.setDrawColor(NEUTRES.encre);
      doc.setLineWidth(0.8);
      doc.rect(bx - 2, haut - 2, largeurBarre + 4, hauteur + 4, "S");
    }
    const libelle = p.court ?? p.libelle;
    doc.setFont(POLICE, selection ? "bold" : "normal");
    doc.setFontSize(5.5);
    const ll = doc.getTextWidth(textePolice(libelle));
    ecrire(doc, libelle, cx - ll / 2, y + h + 9, { taille: 5.5, gras: selection, couleur: selection ? NEUTRES.encre : NEUTRES.secondaire });
  });
  const ligneHorizontale = (v: number, motif: number[], texte: string, yTexte: number) => {
    doc.setDrawColor(NEUTRES.encre);
    doc.setLineWidth(0.5);
    doc.setLineDashPattern(motif, 0);
    doc.line(x, yDe(v), x + l, yDe(v));
    doc.setLineDashPattern([], 0);
    ecrire(doc, texte, x - 4, yTexte + 2, { taille: 5.5, couleur: NEUTRES.encre, aDroite: true });
  };
  const ySeuil = evaluation ? yDe(evaluation.seuil) : null;
  if (evaluation) {
    const op = OPERATEURS.find((o) => o.cle === evaluation.operateur)!.libelle;
    ligneHorizontale(evaluation.seuil, [3, 2], `Seuil ${op} ${etiquette(evaluation.seuil)}`, ySeuil!);
  }
  if (moyenne !== null) {
    // Étiquettes jamais superposées : la moyenne s'écarte du seuil quand les deux lignes sont proches.
    let yMoyenne = yDe(moyenne);
    if (ySeuil !== null && Math.abs(yMoyenne - ySeuil) < 8) yMoyenne = yMoyenne <= ySeuil ? ySeuil - 8 : ySeuil + 8;
    ligneHorizontale(moyenne, [0.6, 1.6], `Moy. ${etiquette(moyenne)}`, yMoyenne);
  }
  // Valeurs en dernier, sur un fond blanc : seuil et moyenne passent dessous, jamais à travers.
  doc.setFont(POLICE, "normal");
  doc.setFontSize(5.5);
  for (const e of etiquettes) {
    const lt = doc.getTextWidth(textePolice(e.texte));
    doc.setFillColor("#ffffff");
    doc.rect(e.x - 0.8, e.y - 4.4, lt + 1.6, 5.6, "F");
    ecrire(doc, e.texte, e.x, e.y, { taille: 5.5 });
  }
}

// --- Blocs ---------------------------------------------------------------------------------------

const COULEUR_STATUT: Record<string, string> = {
  valide: TEINTE_SERIE_PRINCIPALE,
  valide_reserve: TEINTE_SERIE_PRINCIPALE,
  non_valide: NEUTRES.encre,
  non_concluant: NEUTRES.secondaire,
  non_evalue: NEUTRES.secondaire,
};

function synthese(doc: jsPDF, mise: Mise, photo: PhotographieDecision) {
  const col = { n: PAGE.marge, element: PAGE.marge + 18, valeur: PAGE.marge + 270, critere: PAGE.marge + 280, statut: DROITE };
  mise.assurer(24);
  const entete = { taille: 6.5, gras: true, capitales: true, couleur: NEUTRES.secondaire };
  ecrire(doc, "Élément", col.element, mise.y + 8, entete);
  ecrire(doc, "Valeur", col.valeur, mise.y + 8, { ...entete, aDroite: true });
  ecrire(doc, "Critère · résultat", col.critere, mise.y + 8, entete);
  ecrire(doc, "Statut", col.statut, mise.y + 8, { ...entete, aDroite: true });
  mise.y += 13;
  trait(doc, PAGE.marge, mise.y, DROITE, NEUTRES.secondaire, 0.5);
  photo.elements.forEach((e, i) => {
    const libelle = lignes(doc, e.lecture.libelle, col.valeur - col.element - 92, { taille: 7.5, gras: true }).slice(0, 2);
    const ev = evaluationFigee(e);
    const h = ev.historique;
    const decompte = h && e.critere?.type === "seuil" ? ` · ${h.satisfaits}/${h.evaluables} évaluables${h.nonEvaluables > 0 ? `, ${h.nonEvaluables} n.é.` : ""}` : "";
    const critere = lignes(
      doc,
      ev.resultat === "sans_critere" ? LIBELLES_RESULTAT.sans_critere : `${libelleCritere(e.critere, e.lecture)} · ${LIBELLES_RESULTAT[ev.resultat]}${decompte}`,
      col.statut - col.critere - 78,
      { taille: 7 }
    ).slice(0, 3);
    // Valeur bornée à sa colonne : un texte libre long passe à la ligne au lieu de recouvrir l'intitulé
    // (le texte entier figure dans le détail de l'élément).
    const valeurComplete = lignes(doc, formatValeurLecture(e.lecture), 86, { taille: 7.5 });
    const valeur = valeurComplete.length > 3 ? [...valeurComplete.slice(0, 2), `${valeurComplete[2].replace(/\s*\S*$/, "")}…`] : valeurComplete;
    const hauteur = Math.max(libelle.length, critere.length, valeur.length) * 10 + 14;
    mise.assurer(hauteur);
    const base = mise.y + 11;
    ecrire(doc, String(i + 1), col.n, base, { taille: 7.5, couleur: NEUTRES.secondaire });
    libelle.forEach((l, k) => ecrire(doc, l, col.element, base + k * 10, { taille: 7.5, gras: true }));
    ecrire(doc, e.lecture.origine, col.element, base + libelle.length * 10, { taille: 6, couleur: NEUTRES.secondaire });
    valeur.forEach((l, k) => ecrire(doc, l, col.valeur, base + k * 10, { taille: 7.5, aDroite: true }));
    critere.forEach((l, k) => ecrire(doc, l, col.critere, base + k * 10, { taille: 7, couleur: NEUTRES.secondaire }));
    ecrire(doc, libelleStatut(e.statut), col.statut, base, { taille: 7.5, gras: true, couleur: COULEUR_STATUT[e.statut], aDroite: true });
    mise.y += hauteur;
    trait(doc, PAGE.marge, mise.y, DROITE);
  });
  const decompte = decompteStatuts(photo.elements.map((e) => e.statut));
  mise.y += 4;
  mise.paragraphe(`${photo.elements.length} élément${photo.elements.length > 1 ? "s" : ""} — ${decompte.map((d) => `${d.libelle} : ${d.nombre}`).join(" · ")}. Décompte indicatif, sans score : la décision appartient au décideur.`, {
    taille: 7,
    couleur: NEUTRES.secondaire,
  });
}

function detailElement(doc: jsPDF, mise: Mise, e: ElementPhotographie, rang: number) {
  const l = e.lecture;
  // L'en-tête, la valeur et le graphique d'un élément restent sur la même page.
  mise.assurer(l.serie?.historique ? 250 : l.serie ? 215 : 110);
  mise.y += 10;
  ecrire(doc, `${rang}. ${l.libelle}`, PAGE.marge, mise.y + 10, { taille: 10.5, gras: true });
  ecrire(doc, libelleStatut(e.statut), DROITE, mise.y + 10, { taille: 8, gras: true, couleur: COULEUR_STATUT[e.statut], aDroite: true });
  mise.y += 15;
  ecrire(doc, [l.origine, l.mention, l.periode?.libelle].filter(Boolean).join(" · "), PAGE.marge, mise.y + 8, { taille: 7, couleur: NEUTRES.secondaire });
  mise.y += 14;

  // Valeur et comparaison
  const absente = l.valeur === null && l.valeurTexte === null;
  ecrire(doc, absente ? "Indisponible" : formatValeurLecture(l), PAGE.marge, mise.y + 16, { taille: absente ? 13 : 17, gras: true, couleur: absente ? NEUTRES.secondaire : NEUTRES.encre });
  mise.y += 22;
  if (l.raison) mise.paragraphe(`Valeur indisponible${l.cause ? ` (${LIBELLES_CAUSE[l.cause].toLowerCase()})` : ""} : ${l.raison}`, { taille: 7.5, couleur: NEUTRES.secondaire });
  if (l.provisoire) mise.paragraphe("Valeur provisoire (période en cours au moment de la décision).", { taille: 7.5, couleur: NEUTRES.secondaire });
  if (l.periode && l.periode.debut) mise.paragraphe(`Période de référence : du ${formatJourLong(l.periode.debut)} au ${formatJourLong(l.periode.fin)}`, { taille: 7.5 });
  if (l.comparaison) {
    const c = l.comparaison;
    const evo = c.evolution !== null ? formatEvolution(c.evolution, c.uniteEvolution) : "évolution non calculable";
    const valeur = c.valeur !== null ? formatNombreUnite(c.valeur, l.unite, l.uniteLibre) : "—";
    mise.paragraphe(`Comparaison — ${c.libelle} : ${valeur} · ${evo}${c.raison ? ` (${c.raison})` : ""}`, { taille: 7.5 });
  }

  const evaluation = evaluationFigee(e);
  if (l.serie?.historique) {
    const hs = l.serie.historique;
    mise.assurer(128);
    mise.y += 6;
    const granularite = TYPES_PERIODE.find((t) => t.cle === hs.granularite)?.libelle ?? "";
    ecrire(doc, `${granularite} · ${hs.profondeur}`, PAGE.marge, mise.y + 7, { taille: 6.5, gras: true, capitales: true, couleur: NEUTRES.secondaire });
    mise.y += 10;
    mise.paragraphe(`${hs.couverture}. Période sélectionnée : ${hs.selection} (encadrée).`, { taille: 6.5, couleur: NEUTRES.secondaire });
    graphiqueHistorique(doc, l.serie, evaluation.historique, PAGE.marge + 70, mise.y + 14, LARGEUR - 70, 58);
    mise.y += 90;
    const absentes = l.serie.points.filter((p) => p.valeur === null);
    if (absentes.length > 0) {
      mise.paragraphe(
        `Non évaluable (n.é.) : ${absentes.map((p) => `${p.libelle} — ${p.raison ? p.raison.replace(/\.$/, "") : p.cause ? LIBELLES_CAUSE[p.cause].toLowerCase() : "cause non précisée"}`).join(" ; ")}.`,
        { taille: 6.5, couleur: NEUTRES.secondaire }
      );
    }
  } else if (l.serie) {
    mise.assurer(92);
    mise.y += 6;
    ecrire(doc, l.serie.titre, PAGE.marge, mise.y + 7, { taille: 6.5, gras: true, capitales: true, couleur: NEUTRES.secondaire });
    graphique(doc, l.serie, PAGE.marge + 44, mise.y + 16, LARGEUR - 44, 52);
    mise.y += 84;
  }

  if (l.parametres.length > 0) {
    mise.y += 2;
    for (const p of l.parametres) mise.paragraphe(`${p.libelle} : ${p.valeur}`, { taille: 7, couleur: NEUTRES.secondaire });
  }
  for (const a of l.avertissements) mise.paragraphe(`! ${a}`, { taille: 7, couleur: NEUTRES.secondaire });

  // Évaluation
  mise.assurer(40);
  mise.y += 6;
  trait(doc, PAGE.marge, mise.y, DROITE);
  mise.y += 4;
  const portee = e.critere?.type === "seuil" ? porteeDuCritere(e.critere) : null;
  mise.paragraphe(
    `Critère : ${libelleCritere(e.critere, l)}${portee ? ` (type d'objectif : ${libellePortee(portee).toLowerCase()})` : ""} — ${portee && portee !== "periode" ? "résultat global : " : ""}${LIBELLES_RESULTAT[evaluation.resultat]}`,
    { taille: 8 }
  );
  if (evaluation.raison && evaluation.resultat !== "satisfait" && evaluation.resultat !== "non_satisfait") {
    mise.paragraphe(texteCause(evaluation.raison, evaluation.cause, portee !== null && portee !== "periode"), { taille: 7.5, couleur: NEUTRES.secondaire });
  }
  const h = evaluation.historique;
  if (h && e.critere?.type === "seuil") {
    mise.paragraphe(lignesDecompte(h).map((d) => `${d.libelle} : ${d.texte}`).join(" · "), { taille: 7.5 });
    if (portee === "periode") mise.paragraphe("Résultat sur la seule période sélectionnée ; décompte de l'historique donné pour information.", { taille: 7, couleur: NEUTRES.secondaire });
    if (portee === "moyenne") {
      mise.paragraphe(
        `Moyenne utilisée : ${h.moyenne === null ? "aucune (aucune période évaluable)" : `${formatNombreUnite(h.moyenne, l.unite, l.uniteLibre)} — moyenne simple de ${formatDecompte(h.evaluables, h.total, h.granularite, " évaluables")}`}.`,
        { taille: 7.5 }
      );
      if (l.unite === "pct" || l.unite === "jours") {
        const agrege = l.historiqueAgrege;
        mise.paragraphe(
          `Limite : moyenne ${l.unite === "pct" ? "des taux" : "des délais"} de chaque période, non pondérée.${
            agrege ? ` ${agrege.libelle} : ${agrege.valeur === null ? "non calculable" : formatNombreUnite(agrege.valeur, l.unite, null)} (pour information, hors critère).` : ""
          }`,
          { taille: 7, couleur: NEUTRES.secondaire }
        );
      }
    }
    if (portee === "frequence" && h.frequence !== null) {
      mise.paragraphe(
        `Fréquence minimale : ${formatTauxPct(h.frequence)} des périodes évaluées — taux atteint : ${h.tauxSatisfaction === null ? "aucun" : formatTauxPct(h.tauxSatisfaction)} (comparé sans arrondi).`,
        { taille: 7.5 }
      );
    }
  }
  if (e.critere?.type === "qualitatif") mise.paragraphe(`Réponse du décideur : ${e.reponse === "oui" ? "satisfait" : e.reponse === "non" ? "non satisfait" : "indéterminé"}`, { taille: 8 });
  mise.paragraphe(`Statut du décideur : ${libelleStatut(e.statut)}`, { taille: 8, gras: true });
  if (e.reevaluationNecessaire) mise.paragraphe("Ce statut avait été posé sur un calcul antérieur de Novanta (réévaluation signalée à la validation).", { taille: 7, couleur: NEUTRES.secondaire });
  mise.paragraphe(e.commentaire ? `Commentaire : ${e.commentaire}` : "Aucun commentaire.", { taille: 8, couleur: e.commentaire ? NEUTRES.encre : NEUTRES.secondaire });
  mise.y += 4;
  trait(doc, PAGE.marge, mise.y, DROITE, NEUTRES.bordure, 0.4);
}

// --- Document ------------------------------------------------------------------------------------

export interface MetaPdfDecision {
  // Heure de validation enregistrée par la base.
  valideeLe: string;
}

/** Charge les deux graisses de Lexend (le navigateur les lit dans /public/fonts). */
export type ChargeurPolice = (fichier: string) => Promise<Uint8Array>;

const chargeurNavigateur: ChargeurPolice = async (fichier) => {
  const reponse = await fetch(`/fonts/${fichier}`);
  if (!reponse.ok) throw new Error(`Police ${fichier} indisponible (${reponse.status})`);
  return new Uint8Array(await reponse.arrayBuffer());
};

function enBase64(octets: Uint8Array): string {
  let binaire = "";
  for (let i = 0; i < octets.length; i += 0x8000) binaire += String.fromCharCode(...octets.subarray(i, i + 0x8000));
  return btoa(binaire);
}

/** Compose le PDF depuis la photographie seule ; le téléchargement est l'affaire de l'appelant. */
export async function genererPdfDecision(photo: PhotographieDecision, meta: MetaPdfDecision, chargeur: ChargeurPolice = chargeurNavigateur): Promise<Blob | ArrayBuffer> {
  const { jsPDF: JsPdf } = await import("jspdf");
  const doc = new JsPdf({ orientation: "portrait", unit: "pt", format: "a4", compress: true });
  for (const [fichier, style] of [
    ["Lexend-Regular.ttf", "normal"],
    ["Lexend-SemiBold.ttf", "bold"],
  ] as const) {
    doc.addFileToVFS(fichier, enBase64(await chargeur(fichier)));
    doc.addFont(fichier, POLICE, style);
  }
  const titreDoc = photo.chantier?.titre ?? photo.decision.retenue;
  doc.setProperties({ title: `Novanta — Justification de décision — ${titreDoc}`, creator: "Novanta" });

  const mise = new Mise(doc);
  // En-tête de la première page.
  ecrire(doc, "Justification de la décision", PAGE.marge, 96, { taille: 21, gras: true });
  doc.setFillColor(ROSE);
  doc.rect(PAGE.marge, 104, 30, 2.4, "F");
  mise.y = 118;
  const meta1: [string, string][] = [
    ["Décision prise le", horodatage(meta.valideeLe)],
    ["Décideur", photo.decideur.email ?? "non renseigné"],
    ["Chantier", photo.chantier ? `${photo.chantier.titre} · ${photo.chantier.libellePeriode} (du ${formatJourLong(photo.chantier.periode.debut)} au ${formatJourLong(photo.chantier.periode.fin)})` : "pas encore lancé au moment de la décision"],
    ["Version", photo.revision.numero > 1 ? `${photo.revision.numero} (révision d'une décision antérieure)` : "1"],
    ["Données lues le", `${horodatage(photo.donneesLuesLe)} — figées à la validation, jamais recalculées`],
  ];
  for (const [libelle, valeur] of meta1) {
    const l = lignes(doc, valeur, LARGEUR - 110, { taille: 8.5 });
    mise.assurer(l.length * 12 + 2);
    ecrire(doc, libelle, PAGE.marge, mise.y + 9, { taille: 6.5, gras: true, capitales: true, couleur: NEUTRES.secondaire });
    l.forEach((ligne, k) => ecrire(doc, ligne, PAGE.marge + 110, mise.y + 9 + k * 12, { taille: 8.5 }));
    mise.y += l.length * 12 + 4;
  }

  mise.titreSection("Décision retenue");
  mise.paragraphe(photo.decision.retenue || "—", { taille: 12.5, gras: true });
  if (photo.decision.changement) {
    mise.y += 2;
    mise.paragraphe(`Ce qui change concrètement : ${photo.decision.changement}`, { taille: 8.5 });
  }
  mise.titreSection("Justification globale");
  mise.paragraphe(photo.decision.justification || "—", { taille: 8.5 });
  mise.titreSection("Réserves ou conditions");
  mise.paragraphe(photo.decision.reserves || "Aucune.", { taille: 8.5, couleur: photo.decision.reserves ? NEUTRES.encre : NEUTRES.secondaire });

  mise.titreSection("Synthèse des éléments justificatifs");
  synthese(doc, mise, photo);

  // Le titre de section ne reste pas seul en bas de page : il suit le premier élément.
  mise.assurer(photo.elements[0]?.lecture.serie?.historique ? 300 : photo.elements[0]?.lecture.serie ? 255 : 150);
  mise.titreSection("Éléments justificatifs");
  photo.elements.forEach((e, i) => detailElement(doc, mise, e, i + 1));

  // Cadre de chaque page : organisation, rappel du gel des données, pagination.
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    ecrire(doc, photo.organisation, PAGE.marge, 44, { taille: 7.5, gras: true, capitales: true, couleur: NEUTRES.secondaire });
    ecrire(doc, "Novanta · Action · Décision", DROITE, 44, { taille: 7.5, gras: true, capitales: true, couleur: NEUTRES.secondaire, aDroite: true });
    trait(doc, PAGE.marge, 54, DROITE);
    trait(doc, PAGE.marge, PAGE.hauteur - 42, DROITE);
    ecrire(doc, `Données figées à la décision du ${horodatage(meta.valideeLe)} : ce document ne reflète pas les données actuelles.`, PAGE.marge, PAGE.hauteur - 28, {
      taille: 6.5,
      couleur: NEUTRES.secondaire,
    });
    ecrire(doc, `${p} / ${total}`, DROITE, PAGE.hauteur - 28, { taille: 7, couleur: NEUTRES.secondaire, aDroite: true });
  }
  return typeof window === "undefined" ? (doc.output("arraybuffer") as ArrayBuffer) : (doc.output("blob") as Blob);
}

/** Nom du fichier : « Novanta - Décision - Restaurer la rentabilité - 2026-12-07.pdf ». */
export function nomFichierDecision(photo: PhotographieDecision, valideeLe: string): string {
  const titre = (photo.chantier?.titre ?? photo.decision.retenue).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Décision";
  return `Novanta - Décision - ${titre} - ${valideeLe.slice(0, 10)}.pdf`;
}
