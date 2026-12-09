"use client";

interface BarreRechercheProps {
  valeur: string;
  onChange: (valeur: string) => void;
  placeholder?: string;
  icone?: boolean; // loupe à gauche du champ (compact)
}

export default function BarreRecherche({ valeur, onChange, placeholder = "Rechercher une facture, un tiers, une dépense…", icone = false }: BarreRechercheProps) {
  return (
    <div className={`barre-recherche${icone ? " barre-recherche--icone" : ""}`}>
      {icone && (
        <svg className="barre-recherche__loupe" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
      )}
      <input
        type="text"
        className="barre-recherche__input"
        placeholder={placeholder}
        aria-label={placeholder.replace(/(…|\.\.\.)$/, "")}
        value={valeur}
        onChange={(e) => onChange(e.target.value)}
      />
      {valeur && (
        <button
          type="button"
          className="barre-recherche__effacer"
          onClick={() => onChange("")}
          aria-label="Effacer la recherche"
        >
          ×
        </button>
      )}
    </div>
  );
}
