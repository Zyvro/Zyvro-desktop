/// <reference path="./node-sqlite.d.ts" />
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"

// Les connexions d'un navigateur Chromium (Chrome, Brave, Arc, Edge…) lues
// pour le navigateur de Studio. Pourquoi : un agent qui ouvre « mon tableau de
// bord » tombait sur la page de connexion, et la personne devait se
// reconnecter à la main, site par site, dans l'onglet Browser. Ses sessions
// existent déjà dans son navigateur de tous les jours : on les recopie.
//
// Seulement les cookies. Ni mots de passe, ni historique, ni extensions : un
// cookie de session suffit à être connecté, et c'est le moins qu'on puisse
// prendre. C'est une copie, pas une synchronisation : un site qui fait
// expirer sa session redemande la connexion, on réimporte.
//
// Aucun import d'electron ici : scripts/check-browser-import.mjs charge ce
// fichier tel quel dans Node.
//
// macOS seulement. Sous macOS, Chromium chiffre chaque valeur avec une clé
// tirée d'un mot de passe rangé dans le Trousseau (« Chrome Safe Storage ») :
// PBKDF2-SHA1, sel « saltysalt », 1003 tours, 16 octets ; AES-128-CBC, vecteur
// de seize espaces ; préfixe « v10 ». Depuis la version 24 de la base
// (Chrome 130), le clair commence par le SHA-256 du domaine du cookie, 32
// octets qu'on retire. Sous Windows, Chrome 127+ chiffre avec une clé liée à
// l'application (« v20 ») qu'aucun autre programme ne peut ouvrir : on ne le
// propose pas.

export type ChromiumBrowser = {
  id: string
  name: string
  /** Sous ~/Library/Application Support. */
  dir: string
  /** Le nom de l'entrée du Trousseau qui garde le mot de passe des cookies. */
  keychain: string
  /** Opera range son unique profil à la racine du dossier. */
  flat?: boolean
}

export const CHROMIUM_BROWSERS: ChromiumBrowser[] = [
  { id: "chrome", name: "Google Chrome", dir: "Google/Chrome", keychain: "Chrome Safe Storage" },
  { id: "chrome-beta", name: "Chrome Beta", dir: "Google/Chrome Beta", keychain: "Chrome Safe Storage" },
  { id: "brave", name: "Brave", dir: "BraveSoftware/Brave-Browser", keychain: "Brave Safe Storage" },
  { id: "arc", name: "Arc", dir: "Arc/User Data", keychain: "Arc Safe Storage" },
  { id: "edge", name: "Microsoft Edge", dir: "Microsoft Edge", keychain: "Microsoft Edge Safe Storage" },
  { id: "vivaldi", name: "Vivaldi", dir: "Vivaldi", keychain: "Vivaldi Safe Storage" },
  { id: "chromium", name: "Chromium", dir: "Chromium", keychain: "Chromium Safe Storage" },
  { id: "opera", name: "Opera", dir: "com.operasoftware.Opera", keychain: "Opera Safe Storage", flat: true },
]

export type ChromiumProfile = {
  browser: string
  browserName: string
  /** Le dossier du profil (« Default », « Profile 1 »), ce qui le désigne. */
  profile: string
  /** Le nom que la personne lui a donné dans le navigateur. */
  name: string
  /** Le compte Google (ou autre) du profil, s'il y en a un. */
  account: string
}

/** Le fichier de cookies d'un profil : `Network/Cookies` depuis Chrome 96, `Cookies` avant. */
export function cookiesFile(profileDir: string): string | null {
  for (const candidate of [path.join(profileDir, "Network", "Cookies"), path.join(profileDir, "Cookies")]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function browserRoot(browser: ChromiumBrowser, home: string): string {
  return path.join(home, "Library", "Application Support", browser.dir)
}

export function profileDir(browser: ChromiumBrowser, profile: string, home = os.homedir()): string {
  const root = browserRoot(browser, home)
  return browser.flat ? root : path.join(root, profile)
}

/**
 * Les profils de chaque navigateur installé qui ont des cookies. Les noms
 * viennent de « Local State » (`profile.info_cache`) ; sans lui, on prend les
 * dossiers qui ressemblent à des profils.
 */
export function listChromiumProfiles(home = os.homedir()): ChromiumProfile[] {
  const out: ChromiumProfile[] = []
  for (const browser of CHROMIUM_BROWSERS) {
    const root = browserRoot(browser, home)
    if (!existsSync(root)) continue
    let cache: Record<string, { name?: unknown; user_name?: unknown }> = {}
    try {
      const state = JSON.parse(readFileSync(path.join(root, "Local State"), "utf8")) as {
        profile?: { info_cache?: typeof cache }
      }
      cache = state.profile?.info_cache ?? {}
    } catch {
      // Pas de Local State lisible : on cherche les dossiers ci-dessous.
    }
    const dirs = browser.flat ? ["Default"] : Object.keys(cache).length ? Object.keys(cache) : ["Default"]
    for (const dir of dirs) {
      if (!cookiesFile(profileDir(browser, dir, home))) continue
      const info = cache[dir] ?? {}
      out.push({
        browser: browser.id,
        browserName: browser.name,
        profile: dir,
        name: typeof info.name === "string" && info.name ? info.name : dir,
        account: typeof info.user_name === "string" ? info.user_name : "",
      })
    }
  }
  return out
}

/** La clé AES tirée du mot de passe du Trousseau. */
export function chromiumKey(password: string): Buffer {
  return pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1")
}

const IV = Buffer.alloc(16, " ")

/**
 * La valeur en clair d'un cookie, ou null si elle ne se déchiffre pas (une
 * autre clé, un autre format). Le préfixe SHA-256 du domaine est retiré quand
 * il est là : on le compare plutôt que de croire le numéro de version, qu'un
 * navigateur dérivé peut ne pas suivre.
 */
export function decryptCookie(key: Buffer, encrypted: Uint8Array, hostKey: string): string | null {
  const data = Buffer.from(encrypted)
  if (data.length < 3 || data.subarray(0, 3).toString("latin1") !== "v10") return null
  let plain: Buffer
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, IV)
    plain = Buffer.concat([decipher.update(data.subarray(3)), decipher.final()])
  } catch {
    return null
  }
  if (plain.length >= 32 && plain.subarray(0, 32).equals(createHash("sha256").update(hostKey).digest())) {
    plain = plain.subarray(32)
  }
  const text = plain.toString("utf8")
  // Une mauvaise clé passe parfois le bourrage et rend du bruit : une valeur
  // de cookie n'a ni caractère de contrôle ni caractère de remplacement.
  if (/[\u0000-\u001f\u007f�]/.test(text)) return null
  return text
}

export type CookieRow = {
  host_key: string
  top_frame_site_key: string
  name: string
  value: string
  encrypted_value: Uint8Array
  path: string
  /** En secondes Unix : la base compte en microsecondes depuis 1601, voir COOKIE_QUERY. */
  expires_unix: number
  is_secure: number
  is_httponly: number
  has_expires: number
  samesite: number
}

/** Le cookie au format de `session.cookies.set` d'Electron. */
export type ElectronCookie = {
  url: string
  name: string
  value: string
  domain?: string
  path: string
  secure: boolean
  httpOnly: boolean
  expirationDate?: number
  sameSite: "unspecified" | "no_restriction" | "lax" | "strict"
}

// Chromium compte le temps en microsecondes depuis le 1er janvier 1601 : une
// date de 2026 vaut 1,34 × 10¹⁶, au-delà des entiers exacts de JavaScript
// (9 × 10¹⁵), et node:sqlite refuse alors de rendre la ligne
// (ERR_OUT_OF_RANGE). La conversion en secondes Unix se fait donc dans SQLite,
// en entiers 64 bits.
export const COOKIE_QUERY =
  "SELECT host_key, top_frame_site_key, name, value, encrypted_value, path, " +
  "(expires_utc / 1000000) - 11644473600 AS expires_unix, is_secure, is_httponly, has_expires, samesite FROM cookies"

/** Le site de la liste « seulement ces sites » qu'un cookie concerne, s'il y en a un. */
export function matchesSites(hostKey: string, sites: string[]): boolean {
  if (sites.length === 0) return true
  const host = hostKey.replace(/^\./, "").toLowerCase()
  return sites.some((site) => host === site || host.endsWith(`.${site}`) || site.endsWith(`.${host}`))
}

/** « https://github.com/x, google.com » → ["github.com", "google.com"]. */
export function parseSites(input: string): string[] {
  const out = new Set<string>()
  for (const raw of input.split(/[\s,;]+/)) {
    const bare = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/^\*?\./, "")
    if (bare) out.add(bare)
  }
  return [...out]
}

export type SkipReason = "expired" | "partitioned" | "undecryptable" | "other-site"

/**
 * Une ligne de la base en cookie Electron, ou la raison de la laisser.
 * `value` est la valeur déjà en clair (déchiffrée ou la colonne `value`).
 */
export function toElectronCookie(row: CookieRow, value: string | null, sites: string[], nowSeconds: number): ElectronCookie | SkipReason {
  if (!matchesSites(row.host_key, sites)) return "other-site"
  // Un cookie partitionné (CHIPS) n'existe que sous un site parent donné ;
  // Electron ne sait pas le poser avec sa partition.
  if (row.top_frame_site_key) return "partitioned"
  const expires = row.has_expires ? row.expires_unix : undefined
  if (expires !== undefined && expires <= nowSeconds) return "expired"
  if (value === null) return "undecryptable"
  const secure = row.is_secure === 1
  const host = row.host_key.replace(/^\./, "")
  const cookiePath = row.path || "/"
  const sameSite =
    row.samesite === 2 ? "strict" : row.samesite === 1 ? "lax" : row.samesite === 0 && secure ? "no_restriction" : "unspecified"
  const cookie: ElectronCookie = {
    url: `${secure ? "https" : "http"}://${host}${cookiePath}`,
    name: row.name,
    value,
    path: cookiePath,
    secure,
    httpOnly: row.is_httponly === 1,
    sameSite,
  }
  // Un domaine qui commence par un point vaut pour les sous-domaines ; sans
  // point, le cookie est lié à l'hôte, et le lui donner l'élargirait (un
  // `__Host-` serait même refusé).
  if (row.host_key.startsWith(".")) cookie.domain = row.host_key
  if (expires !== undefined) cookie.expirationDate = expires
  return cookie
}

export type ReadResult = {
  cookies: ElectronCookie[]
  skipped: Record<SkipReason, number>
}

/**
 * Lit les cookies d'un profil. Le navigateur ouvert verrouille sa base : on
 * en lit une copie (avec son journal, qui peut garder les dernières
 * écritures), dans un dossier temporaire effacé aussitôt.
 */
export function readProfileCookies(file: string, key: Buffer, sites: string[], nowSeconds = Date.now() / 1000): ReadResult {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "zyvro-cookies-"))
  try {
    const copy = path.join(tmp, "Cookies")
    copyFileSync(file, copy)
    for (const suffix of ["-journal", "-wal"]) {
      if (existsSync(file + suffix)) copyFileSync(file + suffix, copy + suffix)
    }
    const db = new DatabaseSync(copy)
    try {
      const rows = db.prepare(COOKIE_QUERY).all() as unknown as CookieRow[]
      const skipped: Record<SkipReason, number> = { expired: 0, partitioned: 0, undecryptable: 0, "other-site": 0 }
      const cookies: ElectronCookie[] = []
      for (const row of rows) {
        const encrypted = row.encrypted_value ?? new Uint8Array()
        const value = encrypted.length > 0 ? decryptCookie(key, encrypted, row.host_key) : row.value
        const result = toElectronCookie(row, value, sites, nowSeconds)
        if (typeof result === "string") skipped[result]++
        else cookies.push(result)
      }
      return { cookies, skipped }
    } finally {
      db.close()
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// ---- les mots de passe ---------------------------------------------------
//
// Même clé, même chiffrement que les cookies (v10, AES-128-CBC), sans le
// préfixe SHA-256 du domaine. Deux bases : « Login Data » (ceux du profil) et
// « Login Data For Account » (ceux du compte Google, quand Chrome les garde
// aussi sur le Mac). Seulement les formulaires web (scheme 0) en http(s) :
// ni les « jamais pour ce site » (blacklisted_by_user), ni les identifiants
// d'applications Android, ni les mots de passe vides.

export type SavedLogin = {
  /** L'origine du formulaire : https://accounts.google.com */
  origin: string
  username: string
  password: string
  /** Le `name` des champs tels que Chrome les a vus, pour les retrouver. */
  usernameElement: string
  passwordElement: string
}

export const LOGIN_QUERY =
  "SELECT origin_url, signon_realm, username_value, username_element, password_element, password_value " +
  "FROM logins WHERE blacklisted_by_user = 0 AND scheme = 0"

type LoginRow = {
  origin_url: string
  signon_realm: string
  username_value: string
  username_element: string
  password_element: string
  password_value: Uint8Array
}

/** L'origine (schéma, hôte, port) d'une adresse http(s), ou null. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null
  } catch {
    return null
  }
}

export function loginFromRow(row: LoginRow, key: Buffer): SavedLogin | null {
  const origin = originOf(row.signon_realm) ?? originOf(row.origin_url)
  if (!origin) return null
  const password = row.password_value && row.password_value.length > 0 ? decryptCookie(key, row.password_value, "") : null
  if (!password) return null
  return {
    origin,
    username: row.username_value ?? "",
    password,
    usernameElement: row.username_element ?? "",
    passwordElement: row.password_element ?? "",
  }
}

/** Les mots de passe d'un profil, lus sur des copies des bases (le navigateur ouvert les verrouille). */
export function readProfileLogins(dir: string, key: Buffer): { logins: SavedLogin[]; unreadable: number } {
  const logins: SavedLogin[] = []
  let unreadable = 0
  for (const name of ["Login Data", "Login Data For Account"]) {
    const file = path.join(dir, name)
    if (!existsSync(file)) continue
    const tmp = mkdtempSync(path.join(os.tmpdir(), "zyvro-logins-"))
    try {
      const copy = path.join(tmp, "Login Data")
      copyFileSync(file, copy)
      for (const suffix of ["-journal", "-wal"]) {
        if (existsSync(file + suffix)) copyFileSync(file + suffix, copy + suffix)
      }
      const db = new DatabaseSync(copy)
      try {
        for (const row of db.prepare(LOGIN_QUERY).all() as unknown as LoginRow[]) {
          const login = loginFromRow(row, key)
          if (login) logins.push(login)
          else if (row.password_value && row.password_value.length > 0) unreadable++
        }
      } finally {
        db.close()
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  return { logins, unreadable }
}
