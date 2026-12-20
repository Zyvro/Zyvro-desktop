// Quels mots de passe importés valent pour la page affichée
// (main/browserPasswords). Pur, pour scripts/check-browser-import.mjs.
//
// La règle est celle qui protège : la même origine que la page — schéma,
// hôte et port — comme Chrome le fait pour remplir sans demander. Une seule
// tolérance : « www. » en plus ou en moins (https://amazon.fr et
// https://www.amazon.fr sont le même site, et Chrome a souvent enregistré l'un
// quand la page est sur l'autre). Jamais un sous-domaine quelconque, jamais
// http pour un mot de passe enregistré en https : une page qu'un agent a été
// poussé à ouvrir ne doit pas recevoir le mot de passe d'un autre site.

export type LoginEntry = { origin: string; username: string }

function bare(origin: string): { scheme: string; host: string; port: string } | null {
  try {
    const u = new URL(origin)
    if (u.protocol !== "https:" && u.protocol !== "http:") return null
    return { scheme: u.protocol, host: u.hostname.toLowerCase().replace(/^www\./, ""), port: u.port }
  } catch {
    return null
  }
}

/** La page (son adresse) et le mot de passe enregistré (son origine) sont le même site. */
export function sameLoginSite(pageUrl: string, origin: string): boolean {
  const a = bare(pageUrl)
  const b = bare(origin)
  return !!a && !!b && a.scheme === b.scheme && a.host === b.host && a.port === b.port
}

/** Les comptes enregistrés pour la page, un par identifiant (le dernier importé gagne). */
export function loginsFor<T extends LoginEntry>(entries: T[], pageUrl: string): T[] {
  const byUser = new Map<string, T>()
  for (const entry of entries) {
    if (sameLoginSite(pageUrl, entry.origin)) byUser.set(entry.username, entry)
  }
  return [...byUser.values()]
}

/** Ajoute des comptes importés aux anciens : même origine et même identifiant, le nouveau remplace. */
export function mergeLogins<T extends LoginEntry>(old: T[], added: T[]): T[] {
  const key = (e: LoginEntry): string => `${e.origin}\n${e.username}`
  const out = new Map(old.map((e) => [key(e), e]))
  for (const e of added) out.set(key(e), e)
  return [...out.values()]
}

/** Combien de sites distincts. */
export function siteCount(entries: LoginEntry[]): number {
  return new Set(entries.map((e) => bare(e.origin)?.host ?? e.origin)).size
}
