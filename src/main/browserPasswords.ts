import { chmod, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { app, dialog, safeStorage, shell, type BrowserWindow } from "electron"
import { REF_ATTR, SECRET_ATTR, typeInto, waitForLoad, type Guest } from "./browser"
import type { SavedLogin } from "./chromiumCookies"
import { loginsFor, loginsFromCsv, mergeLogins, siteCount } from "../shared/browserPasswords"

// Les mots de passe importés de Chrome (Settings › Browser), et la connexion
// qu'un agent demande sans jamais les voir.
//
// Ce que l'agent a : « connecte-moi sur cette page » (zyvro_browser_login, ou
// l'action `login` depuis Home Assistant), éventuellement avec l'identifiant
// à utiliser. Ce qu'il reçoit en retour : quels champs ont été remplis, et
// avec quel identifiant. Jamais le mot de passe :
//
//   · il est rangé chiffré par safeStorage (le Trousseau de macOS), dans
//     `browser-passwords.bin`, et ne passe jamais dans une réponse d'outil ;
//   · seulement pour la même origine que la page affichée, vérifiée ici sur
//     l'adresse réelle de la vue (shared/browserPasswords) — une page où
//     l'agent aurait été entraîné ne reçoit rien ;
//   · le champ rempli porte SECRET_ATTR : la lecture de la page masque sa
//     valeur, zyvro_browser_eval est refusé dans ce document et une capture
//     est refusée s'il est rendu lisible (main/browser) ;
//   · rien n'est rempli dans un document où zyvro_browser_eval a tourné : un
//     script de l'agent pourrait écouter le champ et envoyer ce qu'on y tape.
//
// Le remplissage tape vraiment (typeInto : clics et touches de confiance),
// comme la personne le ferait : un site qui n'accepte que des événements
// `isTrusted`, ou qui valide à chaque touche, se comporte normalement.

const FILE = "browser-passwords.bin"

function filePath(): string {
  return path.join(app.getPath("userData"), FILE)
}

let cache: SavedLogin[] | null = null

async function load(): Promise<SavedLogin[]> {
  if (cache) return cache
  try {
    const sealed = await readFile(filePath())
    cache = JSON.parse(safeStorage.decryptString(sealed)) as SavedLogin[]
  } catch {
    cache = []
  }
  return cache
}

async function save(entries: SavedLogin[]): Promise<void> {
  // safeStorage : le Trousseau sous macOS, DPAPI (la session Windows) sous
  // Windows. Sans lui, on ne range rien plutôt que d'écrire en clair.
  if (!safeStorage.isEncryptionAvailable()) throw new Error("The system's secure storage is not available, so passwords cannot be kept.")
  await writeFile(filePath(), safeStorage.encryptString(JSON.stringify(entries)), { mode: 0o600 })
  await chmod(filePath(), 0o600).catch(() => undefined)
  cache = entries
}

export async function storeLogins(added: SavedLogin[]): Promise<number> {
  const merged = mergeLogins(await load(), added)
  await save(merged)
  return merged.length
}

export async function passwordsStatus(): Promise<{ count: number; sites: number }> {
  const entries = await load()
  return { count: entries.length, sites: siteCount(entries) }
}

export async function forgetPasswords(): Promise<void> {
  cache = []
  await rm(filePath(), { force: true })
}

// Le script qui trouve les champs de connexion visibles de la page et leur
// pose une référence. Il ne reçoit aucun mot de passe : seulement le nom des
// champs tels que Chrome les a enregistrés, qui aide à choisir.
function locateScript(usernameElement: string, passwordElement: string): string {
  return `(() => {
  const UE = ${JSON.stringify(usernameElement)}, PE = ${JSON.stringify(passwordElement)}
  const visible = (el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && !el.disabled && !el.readOnly
  }
  const inputs = Array.from(document.querySelectorAll("input")).filter(visible)
  const textLike = (i) => ["text", "email", "tel", ""].includes((i.getAttribute("type") || "").toLowerCase()) || i.type === "email"
  const named = (i, n) => n && (i.name === n || i.id === n)
  const pw = inputs.find((i) => i.type === "password" && named(i, PE)) ||
    inputs.find((i) => i.type === "password" && !/new-password/.test(i.autocomplete || ""))
  let user = inputs.find((i) => i.type !== "password" && named(i, UE)) ||
    inputs.find((i) => /username|email/.test(i.autocomplete || "") && textLike(i))
  if (!user && pw) {
    const before = inputs.slice(0, inputs.indexOf(pw)).filter(textLike)
    user = before[before.length - 1]
  }
  if (!user && !pw) user = inputs.find((i) => textLike(i) && (i.type === "email" || /user|login|mail|ident|account/i.test((i.name || "") + " " + (i.id || ""))))
  if (user) user.setAttribute(${JSON.stringify(REF_ATTR)}, "zyvro-login-user")
  if (pw) {
    pw.setAttribute(${JSON.stringify(REF_ATTR)}, "zyvro-login-password")
    pw.setAttribute(${JSON.stringify(SECRET_ATTR)}, "")
  }
  return { user: !!user, userValue: user ? user.value : "", password: !!pw }
})()`
}

export type LoginResult = {
  origin: string
  username: string
  filled: Array<"username" | "password">
  submitted: boolean
  next: string
}

export async function fillLogin(guest: Guest, wanted: string, submit: boolean): Promise<LoginResult> {
  const url = guest.contents.getURL()
  let origin = ""
  try {
    origin = new URL(url).origin
  } catch {
    // traité ci-dessous
  }
  if (!/^https?:/.test(url)) throw new Error("open the site's sign-in page first")
  if (guest.scripted) {
    throw new Error("zyvro_browser_eval ran in this page, so Studio will not type a password into it: reload the page, then sign in")
  }
  const accounts = loginsFor(await load(), url)
  if (accounts.length === 0) {
    throw new Error(
      `no saved password for ${origin}. Ask the user to import their passwords in Zyvro Studio, Settings › Browser (from Chrome, or from a password CSV export), or to sign in themselves.`
    )
  }
  const names = accounts.map((a) => a.username || "(no username)")
  const chosen = wanted ? accounts.find((a) => a.username.toLowerCase() === wanted.toLowerCase()) : accounts.length === 1 ? accounts[0] : undefined
  if (!chosen) {
    throw new Error(
      wanted
        ? `no saved account "${wanted}" for ${origin}: ${names.join(", ")}`
        : `${accounts.length} saved accounts for ${origin}: ${names.join(", ")} — say which with username`
    )
  }

  const found = (await guest.contents.executeJavaScript(locateScript(chosen.usernameElement, chosen.passwordElement))) as {
    user: boolean
    userValue: string
    password: boolean
  }
  if (!found.user && !found.password) throw new Error("no sign-in field on this page: open the sign-in form first")
  // Deux images avant de taper : juste après un chargement, la page n'a pas
  // encore été dessinée et Chromium jette les touches envoyées (vu en test :
  // champs vides, formulaire parti sans rien). 300 ms au plus, une vue cachée
  // ne dessinant pas.
  await guest.contents
    .executeJavaScript("new Promise((r) => { setTimeout(r, 300); requestAnimationFrame(() => requestAnimationFrame(r)) })")
    .catch(() => undefined)

  const filled: LoginResult["filled"] = []
  if (found.user && chosen.username) {
    if (found.userValue !== chosen.username) await typeInto(guest, "zyvro-login-user", chosen.username, false)
    filled.push("username")
  }
  if (found.password) {
    await typeInto(guest, "zyvro-login-password", chosen.password, false)
    filled.push("password")
  }
  if (filled.length === 0) throw new Error("the account has no username and this page asks only for one")
  if (submit) {
    const last = found.password ? "zyvro-login-password" : "zyvro-login-user"
    // Entrée dans le dernier champ rempli : la touche qu'on presse, sans retaper.
    await typeInto(guest, last, "", true).catch(() => undefined)
    await waitForLoad(guest.contents, 10)
  }
  return {
    origin,
    username: chosen.username,
    filled,
    submitted: submit,
    next: found.password
      ? "read the page to see whether the sign-in worked (a code or a confirmation may be asked: ask the user for it)"
      : "this step asked only for the username: continue to the next step, then call login again for the password",
  }
}

// ---- l'import d'un fichier CSV -----------------------------------------
//
// Le fichier est choisi ici, dans une fenêtre du système : le rendu ne donne
// jamais un chemin à lire. On garde le dernier choisi pour proposer de le
// mettre à la corbeille — et seulement lui : un export contient tous les mots
// de passe en clair.

let lastCsv: string | null = null

export type CsvImport = { imported: number; skipped: number; file: string } | null

export async function importPasswordsCsv(win: BrowserWindow | null): Promise<CsvImport> {
  const options = {
    title: "Import passwords",
    buttonLabel: "Import",
    properties: ["openFile" as const],
    filters: [{ name: "Password export (CSV)", extensions: ["csv"] }],
  }
  const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const file = picked.filePaths[0]
  if (picked.canceled || !file) return null
  const text = await readFile(file, "utf8")
  const { logins, skipped } = loginsFromCsv(text)
  if (logins.length === 0) throw new Error(`No website password in this file (${skipped} line${skipped === 1 ? "" : "s"} without a web address or a password).`)
  await storeLogins(logins)
  lastCsv = file
  return { imported: logins.length, skipped, file: path.basename(file) }
}

/** Met à la corbeille le dernier CSV importé (il contient les mots de passe en clair). */
export async function trashPasswordsCsv(): Promise<void> {
  if (!lastCsv) throw new Error("No imported file to delete.")
  await shell.trashItem(lastCsv)
  lastCsv = null
}

