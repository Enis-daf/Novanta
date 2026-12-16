// Espace client · Documents : règles pures, partagées par l'écran et le serveur (aucun accès réseau
// ni base ici). Formats acceptés, contrôles des requêtes, contrôle du contenu réel d'un fichier
// (signature binaire, archive Office sans macro) et petits formats d'affichage.

export const FORMATS = {
  pdf: { mime: "application/pdf", libelle: "PDF", apercu: true },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", libelle: "Excel", apercu: false },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", libelle: "Word", apercu: false },
  pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", libelle: "PowerPoint", apercu: false },
  csv: { mime: "text/csv", libelle: "CSV", apercu: false },
  png: { mime: "image/png", libelle: "PNG", apercu: true },
  jpg: { mime: "image/jpeg", libelle: "JPG", apercu: true },
} as const;

export type Extension = keyof typeof FORMATS;
export const EXTENSIONS = Object.keys(FORMATS) as Extension[];

/** Valeur de l'attribut accept des champs fichier. */
export const ACCEPT_FICHIERS = ".pdf,.xlsx,.docx,.pptx,.csv,.png,.jpg,.jpeg";

export const TAILLE_MAX = 25 * 1024 * 1024;
export const LIMITES_DOCUMENTS = { nomDossier: 120, nomDocument: 200, liste: 500, recents: 8, recherche: 100, longueurRecherche: 100 } as const;

export type Auteur = "client" | "novanta";

export interface Dossier {
  id: string;
  parentId: string | null;
  nom: string;
  position: number;
  // Documents disponibles rangés directement dans ce dossier (hors sous-dossiers).
  documents: number;
}

export interface DocumentBibliotheque {
  id: string;
  dossierId: string | null;
  nom: string;
  extension: Extension;
  taille: number;
  deposePar: Auteur;
  deposeLe: string;
  modifieLe: string;
  // Le client ne supprime que ce qu'il a déposé ; Novanta, tout.
  supprimable: boolean;
}

export interface TacheAssociee {
  id: string;
  titre: string;
  statut: string;
  archivee: boolean;
}

export interface Bibliotheque {
  dossiers: Dossier[];
  recents: DocumentBibliotheque[];
  // Faux pour l'opérateur Novanta sur une société sortie de Pilotage : lecture seule.
  ecriture: boolean;
}

// ---------------------------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------------------------

/** Extension acceptée d'un nom de fichier (.jpeg compté comme .jpg), ou null. */
export function extensionDe(nom: string): Extension | null {
  const m = /\.([a-z0-9]+)$/i.exec(nom.trim());
  if (!m) return null;
  const ext = m[1].toLowerCase();
  if (ext === "jpeg") return "jpg";
  return (EXTENSIONS as string[]).includes(ext) ? (ext as Extension) : null;
}

/** Raison du refus d'un nom de fichier, ou null s'il est accepté. */
export function motifRefusFormat(nom: string): string | null {
  if (extensionDe(nom)) return null;
  const ext = /\.([a-z0-9]+)$/i.exec(nom.trim())?.[1]?.toLowerCase() ?? "";
  if (["xlsm", "docm", "pptm", "xltm", "dotm", "potm", "xlsb"].includes(ext)) return "Les fichiers contenant des macros ne sont pas acceptés.";
  if (["xls", "doc", "ppt"].includes(ext)) return `Ancien format : enregistrez-le en .${ext}x puis réessayez.`;
  return "Format non accepté : PDF, Excel, Word, PowerPoint, CSV, PNG ou JPG.";
}

/** Contrôle avant envoi (navigateur) et à l'ouverture du dépôt (serveur). */
export function controlerFichierDeclare(nom: string, taille: number): string | null {
  const motif = motifRefusFormat(nom);
  if (motif) return motif;
  if (!Number.isFinite(taille) || taille < 1) return "Le fichier est vide.";
  if (taille > TAILLE_MAX) return "Le fichier dépasse 25 Mo.";
  return null;
}

export function apercuPossible(extension: Extension): boolean {
  return FORMATS[extension].apercu;
}

// ---------------------------------------------------------------------------------------------
// Contenu réel (serveur, à la confirmation du dépôt)
// ---------------------------------------------------------------------------------------------

const commencePar = (o: Uint8Array, signature: number[], decalage = 0) => signature.every((b, i) => o[decalage + i] === b);

/**
 * Noms des entrées d'une archive ZIP, lus dans son répertoire central (sans décompresser). null si
 * l'archive est illisible, chiffrée au format ZIP64 ou tronquée.
 */
export function entreesZip(o: Uint8Array): string[] | null {
  if (o.length < 22 || !commencePar(o, [0x50, 0x4b, 0x03, 0x04])) return null;
  const vue = new DataView(o.buffer, o.byteOffset, o.byteLength);
  // Fin du répertoire central : 22 octets + commentaire (≤ 65 535), cherchée depuis la fin.
  let fin = -1;
  for (let i = o.length - 22; i >= Math.max(0, o.length - 22 - 65535); i--) {
    if (vue.getUint32(i, true) === 0x06054b50) {
      fin = i;
      break;
    }
  }
  if (fin < 0) return null;
  const nombre = vue.getUint16(fin + 10, true);
  const taille = vue.getUint32(fin + 12, true);
  const debut = vue.getUint32(fin + 16, true);
  if (nombre === 0xffff || taille === 0xffffffff || debut === 0xffffffff) return null;
  if (debut + taille > fin) return null;
  const decodeur = new TextDecoder("utf-8", { fatal: false });
  const noms: string[] = [];
  let p = debut;
  for (let n = 0; n < nombre; n++) {
    if (p + 46 > fin || vue.getUint32(p, true) !== 0x02014b50) return null;
    const longueurNom = vue.getUint16(p + 28, true);
    const extra = vue.getUint16(p + 30, true);
    const commentaire = vue.getUint16(p + 32, true);
    if (p + 46 + longueurNom > fin) return null;
    noms.push(decodeur.decode(o.subarray(p + 46, p + 46 + longueurNom)));
    p += 46 + longueurNom + extra + commentaire;
  }
  return noms;
}

const DOSSIER_OFFICE: Partial<Record<Extension, string>> = { docx: "word/", xlsx: "xl/", pptx: "ppt/" };

/**
 * Le contenu correspond-il à l'extension ? Signature binaire pour PDF, PNG et JPG ; archive Office
 * moderne avec le bon contenu et sans projet VBA pour DOCX, XLSX et PPTX ; texte sans caractère de
 * contrôle binaire pour CSV. Renvoie la raison du refus, ou null.
 */
export function controlerContenu(o: Uint8Array, extension: Extension): string | null {
  if (o.length === 0) return "Le fichier est vide.";
  if (o.length > TAILLE_MAX) return "Le fichier dépasse 25 Mo.";
  switch (extension) {
    case "pdf": {
      const tete = new TextDecoder("latin1").decode(o.subarray(0, 1024));
      return tete.includes("%PDF-") ? null : "Ce fichier n'est pas un PDF valide.";
    }
    case "png":
      return commencePar(o, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? null : "Ce fichier n'est pas une image PNG valide.";
    case "jpg":
      return commencePar(o, [0xff, 0xd8, 0xff]) ? null : "Ce fichier n'est pas une image JPG valide.";
    case "docx":
    case "xlsx":
    case "pptx": {
      if (commencePar(o, [0xd0, 0xcf, 0x11, 0xe0])) return "Fichier protégé par mot de passe ou ancien format : enregistrez-le sans protection, au format moderne.";
      const noms = entreesZip(o);
      if (!noms) return `Ce fichier n'est pas un document ${FORMATS[extension].libelle} valide.`;
      const bas = noms.map((n) => n.toLowerCase());
      if (bas.some((n) => n.endsWith("vbaproject.bin") || n.endsWith("vbadata.xml"))) return "Les fichiers contenant des macros ne sont pas acceptés.";
      const dossier = DOSSIER_OFFICE[extension]!;
      if (!bas.includes("[content_types].xml") || !bas.some((n) => n.startsWith(dossier))) return `Ce fichier n'est pas un document ${FORMATS[extension].libelle} valide.`;
      return null;
    }
    case "csv": {
      let controles = 0;
      for (const b of o) {
        if (b === 0) return "Ce fichier n'est pas un CSV (contenu binaire).";
        if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1a)) controles++;
      }
      return controles > o.length / 100 ? "Ce fichier n'est pas un CSV (contenu binaire)." : null;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Requêtes
// ---------------------------------------------------------------------------------------------

type Validation<T> = { ok: true; valeur: T } | { ok: false; erreur: string };
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const estUuidDocument = (v: unknown): v is string => typeof v === "string" && RE_UUID.test(v);
const objet = (corps: unknown): corps is Record<string, unknown> => typeof corps === "object" && corps !== null && !Array.isArray(corps);

function clesAutorisees(corps: Record<string, unknown>, cles: string[]): string | null {
  const inconnue = Object.keys(corps).find((c) => !cles.includes(c));
  return inconnue ? `Champ non accepté : ${inconnue}.` : null;
}

/** Dossier cible : un identifiant, ou null pour la racine de la bibliothèque. */
function dossierCible(valeur: unknown): Validation<string | null> {
  if (valeur === null || valeur === undefined) return { ok: true, valeur: null };
  return estUuidDocument(valeur) ? { ok: true, valeur } : { ok: false, erreur: "Dossier invalide." };
}

function nomDossier(valeur: unknown): Validation<string> {
  if (typeof valeur !== "string") return { ok: false, erreur: "Nom du dossier manquant." };
  const nom = valeur.trim();
  if (nom.length < 1 || nom.length > LIMITES_DOCUMENTS.nomDossier) return { ok: false, erreur: "Le nom du dossier doit compter de 1 à 120 caractères." };
  return { ok: true, valeur: nom };
}

export function validerCreationDossier(corps: unknown): Validation<{ nom: string; parent: string | null }> {
  if (!objet(corps)) return { ok: false, erreur: "Requête invalide." };
  const cles = clesAutorisees(corps, ["nom", "parent"]);
  if (cles) return { ok: false, erreur: cles };
  const nom = nomDossier(corps.nom);
  if (!nom.ok) return nom;
  const parent = dossierCible(corps.parent);
  if (!parent.ok) return parent;
  return { ok: true, valeur: { nom: nom.valeur, parent: parent.valeur } };
}

export function validerRenommageDossier(corps: unknown): Validation<string> {
  if (!objet(corps)) return { ok: false, erreur: "Requête invalide." };
  const cles = clesAutorisees(corps, ["nom"]);
  if (cles) return { ok: false, erreur: cles };
  return nomDossier(corps.nom);
}

export function validerDepot(corps: unknown): Validation<{ nom: string; taille: number; dossier: string | null; extension: Extension }> {
  if (!objet(corps)) return { ok: false, erreur: "Requête invalide." };
  const cles = clesAutorisees(corps, ["nom", "taille", "dossier"]);
  if (cles) return { ok: false, erreur: cles };
  if (typeof corps.nom !== "string" || !corps.nom.trim()) return { ok: false, erreur: "Nom du fichier manquant." };
  // Seul le dernier segment d'un éventuel chemin est gardé ; jamais utilisé dans le chemin de stockage.
  const nom = corps.nom.split(/[\\/]/).pop()!.trim();
  if (nom.length > LIMITES_DOCUMENTS.nomDocument) return { ok: false, erreur: "Le nom du fichier ne doit pas dépasser 200 caractères." };
  if (typeof corps.taille !== "number" || !Number.isInteger(corps.taille)) return { ok: false, erreur: "Taille invalide." };
  const motif = controlerFichierDeclare(nom, corps.taille);
  if (motif) return { ok: false, erreur: motif };
  const dossier = dossierCible(corps.dossier);
  if (!dossier.ok) return dossier;
  return { ok: true, valeur: { nom, taille: corps.taille, dossier: dossier.valeur, extension: extensionDe(nom)! } };
}

/** Modification d'un document : { nom } (renommage) ou { dossier } (déplacement, null = racine). */
export function validerModificationDocument(corps: unknown): Validation<{ nom: string } | { dossier: string | null }> {
  if (!objet(corps)) return { ok: false, erreur: "Requête invalide." };
  const cles = clesAutorisees(corps, ["nom", "dossier"]);
  if (cles) return { ok: false, erreur: cles };
  const aNom = "nom" in corps;
  const aDossier = "dossier" in corps;
  if (aNom === aDossier) return { ok: false, erreur: "Indiquez un nouveau nom ou un dossier." };
  if (aNom) {
    if (typeof corps.nom !== "string" || !corps.nom.trim()) return { ok: false, erreur: "Le nom du document est vide." };
    const nom = corps.nom.trim();
    if (nom.length > LIMITES_DOCUMENTS.nomDocument) return { ok: false, erreur: "Le nom du document ne doit pas dépasser 200 caractères." };
    return { ok: true, valeur: { nom } };
  }
  const dossier = dossierCible(corps.dossier);
  return dossier.ok ? { ok: true, valeur: { dossier: dossier.valeur } } : dossier;
}

export function validerLienDocument(corps: unknown): Validation<string> {
  if (!objet(corps)) return { ok: false, erreur: "Requête invalide." };
  const cles = clesAutorisees(corps, ["document"]);
  if (cles) return { ok: false, erreur: cles };
  return estUuidDocument(corps.document) ? { ok: true, valeur: corps.document } : { ok: false, erreur: "Document invalide." };
}

/** Filtre de la liste : dossier (identifiant ou « racine ») ou recherche par nom, toute la bibliothèque. */
export function lireFiltreDocuments(params: URLSearchParams): Validation<{ dossier: string | null } | { recherche: string }> {
  const recherche = params.get("q")?.trim() ?? "";
  if (recherche) {
    if (recherche.length > LIMITES_DOCUMENTS.longueurRecherche) return { ok: false, erreur: "Recherche trop longue." };
    return { ok: true, valeur: { recherche } };
  }
  const dossier = params.get("dossier") ?? "racine";
  if (dossier === "racine") return { ok: true, valeur: { dossier: null } };
  return estUuidDocument(dossier) ? { ok: true, valeur: { dossier } } : { ok: false, erreur: "Dossier invalide." };
}

/** Motif ilike sûr : % et _ cherchés littéralement. */
export function motifRecherche(texte: string): string {
  return `%${texte.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// ---------------------------------------------------------------------------------------------
// Affichage
// ---------------------------------------------------------------------------------------------

export function tailleLisible(octets: number): string {
  if (octets < 1024) return `${octets} o`;
  if (octets < 1024 * 1024) return `${Math.round(octets / 1024)} Ko`;
  return `${(octets / (1024 * 1024)).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`;
}

export type TriDocuments = "nom" | "date";
export type SensTri = "asc" | "desc";

export function trierDocuments(documents: DocumentBibliotheque[], tri: TriDocuments, sens: SensTri): DocumentBibliotheque[] {
  const facteur = sens === "asc" ? 1 : -1;
  return [...documents].sort((a, b) => {
    const r = tri === "nom" ? a.nom.localeCompare(b.nom, "fr", { sensitivity: "base", numeric: true }) : a.deposeLe.localeCompare(b.deposeLe);
    return r !== 0 ? r * facteur : a.id.localeCompare(b.id);
  });
}

/** Dossiers enfants d'un parent (null = racine), dans l'ordre de la bibliothèque. */
export function sousDossiers(dossiers: Dossier[], parent: string | null): Dossier[] {
  return dossiers.filter((d) => d.parentId === parent).sort((a, b) => a.position - b.position || a.nom.localeCompare(b.nom, "fr"));
}

/** Chemin d'un dossier depuis la racine (fil d'Ariane), lui compris. */
export function cheminDossier(dossiers: Dossier[], id: string | null): Dossier[] {
  const parId = new Map(dossiers.map((d) => [d.id, d]));
  const chemin: Dossier[] = [];
  let courant = id ? parId.get(id) : undefined;
  while (courant && chemin.length < 50) {
    chemin.unshift(courant);
    courant = courant.parentId ? parId.get(courant.parentId) : undefined;
  }
  return chemin;
}
