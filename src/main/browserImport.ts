import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { app, session } from "electron"
import { BROWSER_PARTITION } from "./browser"
import {
  CHROMIUM_BROWSERS,
  chromiumKey,
  cookiesFile,
  listChromiumProfiles,
  parseSites,
  profileDir,
  readProfileCookies,
} from "./chromiumCookies"
import type { BrowserImportResult, BrowserImportStatus } from "../shared/browserImport"

// Settings › Browser : recopier dans le navigateur de Studio les connexions
// d'un profil Chrome, Brave, Arc… (main/chromiumCookies pour le format).
//
// Les cookies vont dans `BROWSER_PARTITION`, la session des onglets Browser
// ET des vues sans tête : ce qu'un agent ouvre, depuis Studio ou depuis Home
// Assistant, est connecté comme l'est la personne.
//
// Seule la personne lance un import, depuis les réglages : ni un agent ni Home
// Assistant ne peuvent le demander. Lire le Trousseau fait d'ailleurs poser la
// question par macOS (« Zyvro Studio veut utiliser … Chrome Safe Storage »).

const RECORD = "browser-import.json"

function recordPath(): string {
  return path.join(app.getPath("userData"), RECORD)
}

async function lastImport(): Promise<BrowserImportResult | null> {
  try {
    return JSON.parse(await readFile(recordPath(), "utf8")) as BrowserImportResult
  } catch {
    return null
  }
}

export async function browserImportStatus(): Promise<BrowserImportStatus> {
  if (process.platform !== "darwin") {
    return {
      supported: false,
      reason:
        process.platform === "win32"
          ? "Chrome on Windows locks its cookies to itself (app-bound encryption), so no other program can read them."
          : "Importing is available on macOS only for now.",
      profiles: [],
      last: null,
    }
  }
  return { supported: true, reason: "", profiles: listChromiumProfiles(), last: await lastImport() }
}

/** Le mot de passe des cookies, demandé au Trousseau : macOS demande d'abord la permission. */
function keychainPassword(service: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-w", "-s", service],
      // Le temps que la personne lise la fenêtre de macOS et clique.
      { timeout: 120_000 },
      (err, stdout) => {
        const password = stdout.trim()
        if (!err && password) return resolve(password)
        reject(
          new Error(
            `macOS did not give access to "${service}" in the Keychain. Import again and click Allow (or Always Allow) when macOS asks.`
          )
        )
      }
    )
  })
}

export async function importBrowserProfile(browserId: unknown, profile: unknown, sitesInput: unknown): Promise<BrowserImportResult> {
  if (process.platform !== "darwin") throw new Error("Importing is available on macOS only.")
  const browser = CHROMIUM_BROWSERS.find((b) => b.id === browserId)
  // Le profil vient du renderer : seulement un de ceux qu'on a listés, jamais
  // un chemin fabriqué.
  const known = listChromiumProfiles().find((p) => p.browser === browserId && p.profile === profile)
  if (!browser || !known) throw new Error("This browser profile is no longer there.")
  const file = cookiesFile(profileDir(browser, known.profile))
  if (!file) throw new Error(`${browser.name} has no cookies for ${known.name}.`)
  const sites = parseSites(typeof sitesInput === "string" ? sitesInput : "")

  const key = chromiumKey(await keychainPassword(browser.keychain))
  const { cookies, skipped } = readProfileCookies(file, key, sites)

  const jar = session.fromPartition(BROWSER_PARTITION).cookies
  let imported = 0
  let refused = 0
  const domains = new Set<string>()
  for (const cookie of cookies) {
    try {
      await jar.set(cookie)
      imported++
      domains.add(cookie.url.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, ""))
    } catch {
      // Chromium refuse ce qu'il n'aurait pas accepté d'un site non plus (un
      // préfixe __Secure- sans secure, un domaine public) : on compte.
      refused++
    }
  }
  await jar.flushStore()

  if (cookies.length > 0 && imported === 0) {
    throw new Error(`None of the ${cookies.length} cookies could be added to the Studio browser.`)
  }
  if (cookies.length === 0 && skipped.undecryptable > 0) {
    throw new Error(`${browser.name}'s cookies could not be decrypted with the Keychain password.`)
  }

  const result: BrowserImportResult = {
    browser: browser.id,
    browserName: browser.name,
    profile: known.profile,
    profileName: known.name,
    sites,
    at: Date.now(),
    imported,
    sitesCount: domains.size,
    skipped: { expired: skipped.expired, partitioned: skipped.partitioned, undecryptable: skipped.undecryptable, refused },
  }
  await writeFile(recordPath(), JSON.stringify(result, null, 2)).catch(() => undefined)
  return result
}

/** Déconnecte le navigateur de Studio de partout : cookies et données des sites. */
export async function clearBrowserData(): Promise<void> {
  const browsing = session.fromPartition(BROWSER_PARTITION)
  await browsing.clearStorageData()
  await browsing.clearCache()
  await writeFile(recordPath(), "null").catch(() => undefined)
}
