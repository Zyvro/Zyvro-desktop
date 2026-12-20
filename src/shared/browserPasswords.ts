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

// ---- l'import d'un fichier CSV -------------------------------------------
//
// Le seul moyen sous Windows (Chrome y verrouille ses bases avec une clé liée
// à lui-même), et une option sur Mac : le fichier que le gestionnaire de mots
// de passe exporte lui-même. On lit les colonnes par leur nom, pas leur place,
// pour accepter les formats courants :
//   Chrome, Edge, Brave, Opera, Vivaldi : name,url,username,password,note
//   Firefox : "url","username","password",…
//   Safari : Title,URL,Username,Password,Notes,OTPAuth
//   Bitwarden : …,login_uri,login_username,login_password,…

/** Un CSV (RFC 4180 : guillemets, guillemets doublés, sauts de ligne dans un champ) en lignes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  const input = text.replace(/^﻿/, "")
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ",") {
      row.push(field)
      field = ""
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else field += ch
  }
  if (field !== "" || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""))
}

export type CsvLogin = { origin: string; username: string; password: string; usernameElement: string; passwordElement: string }

function webOrigin(url: string): string | null {
  const raw = url.trim()
  if (!raw) return null
  try {
    // Un export donne parfois l'hôte sans schéma : https par défaut.
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`)
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null
  } catch {
    return null
  }
}

/**
 * Les comptes d'un export CSV, ou une erreur qui dit ce qui manque. Les lignes
 * sans adresse web (applications Android, notes) ou sans mot de passe sont
 * comptées, pas importées.
 */
export function loginsFromCsv(text: string): { logins: CsvLogin[]; skipped: number } {
  const rows = parseCsv(text)
  if (rows.length === 0) throw new Error("The file is empty.")
  const header = rows[0].map((h) => h.trim().toLowerCase())
  const col = (...names: string[]): number => header.findIndex((h) => names.includes(h))
  const url = col("url", "login_uri", "website", "web site", "origin")
  const user = col("username", "login_username", "login", "user", "email")
  const pass = col("password", "login_password")
  if (url < 0 || pass < 0) {
    throw new Error("This is not a password export: it needs url and password columns (Chrome: Password Manager › Settings › Export passwords).")
  }
  const logins: CsvLogin[] = []
  let skipped = 0
  for (const row of rows.slice(1)) {
    const origin = webOrigin(row[url] ?? "")
    const password = row[pass] ?? ""
    if (!origin || !password) {
      skipped++
      continue
    }
    logins.push({ origin, username: user >= 0 ? (row[user] ?? "").trim() : "", password, usernameElement: "", passwordElement: "" })
  }
  return { logins, skipped }
}
