"use client";

import type { LigneStrategique, SelectionSources } from "@/lib/strategieMoteur";

// Sélecteur de base de calcul, commun aux lignes calculées, au BFR et aux hypothèses de scénarios :
// une ligne, plusieurs lignes, ou le CA total. Pas d'éditeur de formules.

export type FormeSelection = "une" | "plusieurs" | "ca_total";

interface Props {
  id: string; // préfixe des identifiants de champs
  selection: SelectionSources | null;
  forme: FormeSelection;
  onForme: (forme: FormeSelection) => void;
  onChange: (selection: SelectionSources) => void;
  lignesModele: LigneStrategique[]; // lignes candidates du modèle (la ligne elle-même exclue)
  lignesActivite: LigneStrategique[] | null; // scénario seulement : lignes de l'Activité actuelle
  estActivite: boolean; // Activité actuelle : option d'inclusion des scénarios
  // Lignes d'autres modèles de la société (id → libellé avec sa provenance). Une base déjà choisie
  // dans un autre modèle (après un déplacement) reste affichée et décochable, jamais perdue.
  externes?: Map<string, string>;
}

function libelle(l: LigneStrategique): string {
  const nom = l.libelle.trim() || "(sans libellé)";
  if (l.direction === "sortie") return `${nom} (sortie)`;
  return l.nature === "autre" ? `${nom} (autre entrée)` : nom;
}

export function formeDe(selection: SelectionSources | null): FormeSelection {
  if (!selection) return "une";
  if (selection.type === "ca_total") return "ca_total";
  return selection.ids.length > 1 ? "plusieurs" : "une";
}

/** Candidates regroupées par sens (Entrées puis Sorties), ordre de saisie conservé dans chaque groupe. */
function groupes(lignes: LigneStrategique[]): { cle: string; titre: string; lignes: LigneStrategique[] }[] {
  return [
    { cle: "entree", titre: "Entrées", lignes: lignes.filter((l) => l.direction === "entree") },
    { cle: "sortie", titre: "Sorties", lignes: lignes.filter((l) => l.direction === "sortie") },
  ].filter((g) => g.lignes.length > 0);
}

export default function StrategieSources({ id, selection, forme, onForme, onChange, lignesModele, lignesActivite, estActivite, externes }: Props) {
  const perimetre = selection?.perimetre ?? "modele";
  const candidates = perimetre === "activite" ? lignesActivite ?? [] : lignesModele;
  const ids = selection?.type === "lignes" ? selection.ids : [];
  const ailleurs = ids.filter((x) => !candidates.some((l) => l.id === x)).map((x) => ({ id: x, libelle: externes?.get(x) ?? "Ligne introuvable" }));
  const courante = (maj: Partial<SelectionSources>): SelectionSources => ({
    type: selection?.type ?? "lignes",
    ids,
    perimetre,
    // Activité actuelle : une nouvelle base suit les modifications de CA des scénarios (règle de
    // propagation). Une base déjà enregistrée garde son choix, y compris une exclusion explicite.
    inclureScenarios: selection?.inclureScenarios ?? estActivite,
    ...maj,
  });

  const changerForme = (nouvelle: FormeSelection) => {
    onForme(nouvelle);
    if (nouvelle === "ca_total") onChange(courante({ type: "ca_total", ids: [], inclureScenarios: estActivite }));
    else onChange(courante({ type: "lignes", ids: nouvelle === "une" ? ids.slice(0, 1) : ids }));
  };

  return (
    <div className="strategie-sources">
      {lignesActivite && (
        <label className="strategie-champ">
          <span>Périmètre</span>
          <select
            value={perimetre}
            onChange={(e) => {
              // La forme choisie (une / plusieurs / CA total) est conservée ; seules les lignes, propres
              // à chaque périmètre, sont vidées.
              onChange({ type: forme === "ca_total" ? "ca_total" : "lignes", ids: [], perimetre: e.target.value as SelectionSources["perimetre"], inclureScenarios: false });
            }}
          >
            <option value="activite">Situation de base</option>
            <option value="modele">Scénario actuel</option>
          </select>
        </label>
      )}
      <div className="selecteur" role="radiogroup" aria-label="Base de calcul">
        {(
          [
            ["une", "Une ligne"],
            ["plusieurs", "Plusieurs lignes"],
            ["ca_total", perimetre === "activite" ? "CA total de référence" : "CA total"],
          ] as const
        ).map(([cle, texte]) => (
          <button key={cle} type="button" role="radio" aria-checked={forme === cle} className={`btn-secondaire${forme === cle ? " btn-module--actif" : ""}`} onClick={() => changerForme(cle)}>
            {texte}
          </button>
        ))}
      </div>

      {forme === "une" && (
        <label className="strategie-champ">
          <span>Ligne de base</span>
          <select value={ids[0] ?? ""} onChange={(e) => onChange(courante({ type: "lignes", ids: e.target.value ? [e.target.value] : [] }))}>
            <option value="">Choisir une ligne</option>
            {groupes(candidates).map((g) => (
              <optgroup key={g.cle} label={g.titre}>
                {g.lignes.map((l) => (
                  <option key={l.id} value={l.id}>
                    {libelle(l)}
                  </option>
                ))}
              </optgroup>
            ))}
            {ailleurs.map((l) => (
              <option key={l.id} value={l.id}>
                {l.libelle}
              </option>
            ))}
          </select>
        </label>
      )}

      {forme === "plusieurs" && (
        <fieldset className="strategie-sources__liste">
          <legend className="visuellement-masque">Lignes de base</legend>
          {candidates.length === 0 && ailleurs.length === 0 && <p className="fiabilite-note">Aucune ligne disponible.</p>}
          {groupes(candidates).map((g) => (
            <div key={g.cle} className="strategie-sources__groupe">
              <p className="strategie-sources__titre">{g.titre}</p>
              {g.lignes.map((l) => (
                <label key={l.id} className="strategie-sources__case">
                  <input
                    type="checkbox"
                    checked={ids.includes(l.id)}
                    onChange={(e) => onChange(courante({ type: "lignes", ids: e.target.checked ? [...ids, l.id] : ids.filter((x) => x !== l.id) }))}
                  />
                  {libelle(l)}
                </label>
              ))}
            </div>
          ))}
          {ailleurs.map((l) => (
            <label key={l.id} className="strategie-sources__case">
              <input type="checkbox" checked onChange={() => onChange(courante({ type: "lignes", ids: ids.filter((x) => x !== l.id) }))} />
              {l.libelle}
            </label>
          ))}
        </fieldset>
      )}

      {forme === "ca_total" && (
        <p className="fiabilite-note">
          {perimetre === "activite"
            ? "CA de l'Activité actuelle hors scénarios : un pourcentage exprime une hausse (ou une baisse) de ce CA."
            : estActivite
              ? "Lignes de chiffre d'affaires seulement (ni emprunts, ni autres entrées). Inclut l'impact des scénarios actifs."
              : "Lignes de chiffre d'affaires du scénario seulement (ni emprunts, ni autres entrées)."}
        </p>
      )}

      {ailleurs.length > 0 && forme !== "ca_total" && <p className="fiabilite-note">Une base située dans un autre modèle compte seulement quand ce modèle est actif.</p>}

      {estActivite && forme !== "ca_total" && (
        <label className="strategie-sources__case" htmlFor={`${id}-inclure`}>
          <input id={`${id}-inclure`} type="checkbox" checked={selection?.inclureScenarios ?? false} onChange={(e) => onChange(courante({ inclureScenarios: e.target.checked }))} />
          Suivre les modifications de CA des scénarios
          {!(selection?.inclureScenarios ?? estActivite) && <span className="strategie-sources__avertissement"> — décoché : cette ligne ne bouge pas quand un scénario modifie ce CA</span>}
        </label>
      )}
    </div>
  );
}
