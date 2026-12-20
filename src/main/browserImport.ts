import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { app, session } from "electron"
import { BROWSER_PARTITION, openViews } from "./browser"
import {
  CHROMIUM_BROWSERS,
  chromiumKey,
  cookiesFile,
  listChromiumProfiles,
  matchesSites,
  parseSites,
  readProfileLogins,
  profileDir,
  readProfileCookies,
} from "./chromiumCookies"
import type { BrowserImportResult, BrowserImportStatus } from "../shared/browserImport"
import { forgetPasswords, passwordsStatus, storeLogins } from "./browserPasswords"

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
      // L'import d'un CSV, lui, marche partout.
      passwords: await passwordsStatus(),
    }
  }
  return { supported: true, reason: "", profiles: listChromiumProfiles(), last: await lastImport(), passwords: await passwordsStatus() }
}

// Les pages déjà ouvertes (onglets Browser, vues sans tête) gardent ce que le
// site a rendu avant l'import : Amazon ouvert au démarrage, ou restauré avec
// l'onglet, affiche « Identifiez-vous » tant qu'on ne recharge pas, alors que
// les cookies sont là. Vu chez l'utilisateur juste après l'alpha.106 : on
// recharge donc tout ce qui est une page web, après un import comme après
// « Sign out ».
function reloadOpenPages(): number {
  let reloaded = 0
  for (const guest of openViews()) {
    if (!/^https?:/i.test(guest.contents.getURL())) continue
    guest.contents.reload()
    reloaded++
  }
  return reloaded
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

export async function importBrowserProfile(
  browserId: unknown,
  profile: unknown,
  sitesInput: unknown,
  withPasswords: unknown = false
): Promise<BrowserImportResult> {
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

  // Les mots de passe, seulement quand la personne a coché la case : rangés
  // chiffrés par main/browserPasswords, jamais montrés à un agent.
  let passwords: BrowserImportResult["passwords"]
  if (withPasswords === true) {
    const { logins, unreadable } = readProfileLogins(profileDir(browser, known.profile), key)
    const kept = logins.filter((l) => matchesSites(new URL(l.origin).hostname, sites))
    await storeLogins(kept)
    passwords = { imported: kept.length, unreadable }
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
    reloaded: reloadOpenPages(),
    ...(passwords ? { passwords } : {}),
  }
  await writeFile(recordPath(), JSON.stringify(result, null, 2)).catch(() => undefined)
  return result
}

const MOVED = "browser-signins-moved"

// Jusqu'à l'alpha.106, l'onglet Browser tournait par erreur dans la session
// par défaut de l'app (voir `will-attach-webview` dans main/index) : les
// connexions faites à la main dans l'onglet y sont restées. Au premier
// démarrage qui corrige ça, on les déplace dans BROWSER_PARTITION — sans
// écraser ce qui y est déjà (un import récent est plus frais) — puis on les
// retire de la session de l'app, où une page n'a rien à faire. Une seule fois :
// un fichier marque que c'est fait. L'interface de Studio n'a pas de cookies
// à elle ; on laisse quand même tout ce qui est local ou zyv.ro.
export async function moveTabSignIns(): Promise<void> {
  const marker = path.join(app.getPath("userData"), MOVED)
  try {
    await readFile(marker)
    return
  } catch {
    // Pas encore fait.
  }
  const from = session.defaultSession.cookies
  const to = session.fromPartition(BROWSER_PARTITION).cookies
  let moved = 0
  for (const c of await from.get({})) {
    const host = (c.domain ?? "").replace(/^\./, "")
    if (!host || host === "localhost" || /^[\d.]+$/.test(host) || host === "zyv.ro" || host.endsWith(".zyv.ro")) continue
    const url = `${c.secure ? "https" : "http"}://${host}${c.path ?? "/"}`
    try {
      const already = await to.get({ url, name: c.name })
      if (already.length === 0) {
        await to.set({
          url,
          name: c.name,
          value: c.value,
          ...(c.hostOnly ? {} : { domain: c.domain }),
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          ...(c.session ? {} : { expirationDate: c.expirationDate }),
          sameSite: c.sameSite,
        })
        moved++
      }
      await from.remove(url, c.name)
    } catch {
      // Un cookie que Chromium refuse de reposer : on le laisse où il est.
    }
  }
  await to.flushStore()
  await from.flushStore()
  await writeFile(marker, `${new Date().toISOString()} ${moved}\n`).catch(() => undefined)
  if (moved) console.log(`[browser] ${moved} connexions de l'onglet Browser déplacées dans sa session`)
}

/** Déconnecte le navigateur de Studio de partout : cookies et données des sites. */
export async function clearBrowserData(): Promise<number> {
  const browsing = session.fromPartition(BROWSER_PARTITION)
  await browsing.clearStorageData()
  await browsing.clearCache()
  await writeFile(recordPath(), "null").catch(() => undefined)
  return reloadOpenPages()
}

/** Oublie les mots de passe importés. Les connexions (cookies) restent. */
export async function forgetBrowserPasswords(): Promise<void> {
  await forgetPasswords()
}
