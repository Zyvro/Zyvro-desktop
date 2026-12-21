// Import des connexions d'un navigateur Chromium (main/chromiumCookies) : ce
// qui casse en silence.
//
// 1. **Le déchiffrement.** Une clé mal tirée, le préfixe SHA-256 du domaine
//    (base version 24, Chrome 130+) oublié : la valeur part avec 32 octets de
//    bruit devant, le site ne reconnaît pas sa session et redemande la
//    connexion, sans une erreur nulle part.
// 2. **La portée d'un cookie.** Un cookie lié à l'hôte qu'on pose avec un
//    domaine vaut soudain pour tous les sous-domaines (et un `__Host-` est
//    refusé) ; SameSite=None sans Secure est refusé.
// 3. **Le filtre « seulement ces sites ».** Il doit garder les sous-domaines
//    et les cookies du domaine parent (la connexion Google de
//    accounts.google.com est sur .google.com), et rien d'autre.
// 4. **Les profils.** Les noms viennent de Local State ; un profil sans
//    cookies n'est pas proposé.
//
//     node scripts/check-browser-import.mjs
import { build } from "esbuild"
import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { DatabaseSync } from "node:sqlite"

const ROOT = path.resolve(import.meta.dirname, "..")
const dir = path.join(ROOT, "node_modules", ".zyvro-browser-import-check")
mkdirSync(dir, { recursive: true })
await build({
  entryPoints: [path.join(ROOT, "src/main/chromiumCookies.ts")],
  outfile: path.join(dir, "c.cjs"),
  bundle: true,
  format: "cjs",
  platform: "node",
  external: ["node:sqlite"],
  logLevel: "silent",
})
const c = createRequire(import.meta.url)(path.join(dir, "c.cjs"))

let failures = 0
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : ` — ${detail}`}`)
  if (!ok) failures++
}

// Chiffre comme Chromium sous macOS.
const PASSWORD = "s3cr3t-from-keychain"
const key = pbkdf2Sync(PASSWORD, "saltysalt", 1003, 16, "sha1")
function encrypt(value, hostKey, withHash) {
  const plain = Buffer.concat([withHash ? createHash("sha256").update(hostKey).digest() : Buffer.alloc(0), Buffer.from(value)])
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "))
  return Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()])
}

check("la clé est celle de Chromium", c.chromiumKey(PASSWORD).equals(key))
check("déchiffre une valeur sans préfixe (base < 24)", c.decryptCookie(key, encrypt("abc123", ".github.com", false), ".github.com") === "abc123")
check("retire le SHA-256 du domaine (base 24)", c.decryptCookie(key, encrypt("tok=xyz", ".github.com", true), ".github.com") === "tok=xyz")
check("une autre clé ne rend pas de bruit", c.decryptCookie(c.chromiumKey("wrong"), encrypt("abc123", "x.com", false), "x.com") === null)
check("un format inconnu (v20) est laissé", c.decryptCookie(key, Buffer.from("v20aaaaaaaaaaaaaaaaaaa"), "x.com") === null)

// Le temps de Chromium : microsecondes depuis 1601, au-delà de 2⁵³.
const unix = 1_800_000_000
const chrome = BigInt(unix + 11644473600) * 1_000_000n

check("parseSites nettoie les adresses", JSON.stringify(c.parseSites("https://GitHub.com/x, notion.so; *.google.com:443 ")) === JSON.stringify(["github.com", "notion.so", "google.com"]))
check("filtre : sous-domaine gardé", c.matchesSites("api.github.com", ["github.com"]))
check("filtre : domaine parent gardé", c.matchesSites(".google.com", ["accounts.google.com"]))
check("filtre : autre site laissé", !c.matchesSites(".notgithub.com", ["github.com"]))
check("filtre vide : tout", c.matchesSites("x.org", []))

const now = unix - 1000
const row = (o) => ({ host_key: ".github.com", top_frame_site_key: "", name: "n", value: "", encrypted_value: new Uint8Array(), path: "/", expires_unix: unix, is_secure: 1, is_httponly: 1, has_expires: 1, samesite: 1, ...o })
const dom = c.toElectronCookie(row({}), "v", [], now)
check("cookie de domaine : domain posé, https", dom.domain === ".github.com" && dom.url === "https://github.com/" && dom.sameSite === "lax" && dom.httpOnly && dom.expirationDate === unix)
const hostOnly = c.toElectronCookie(row({ host_key: "github.com", name: "__Host-x" }), "v", [], now)
check("cookie d'hôte : pas de domain", hostOnly.domain === undefined && hostOnly.url === "https://github.com/")
check("SameSite=None sans Secure → unspecified", c.toElectronCookie(row({ samesite: 0, is_secure: 0 }), "v", [], now).sameSite === "unspecified")
check("SameSite=None avec Secure → no_restriction", c.toElectronCookie(row({ samesite: 0 }), "v", [], now).sameSite === "no_restriction")
check("cookie de session : sans expiration", c.toElectronCookie(row({ has_expires: 0, expires_unix: 0 }), "v", [], now).expirationDate === undefined)
check("expiré : laissé", c.toElectronCookie(row({}), "v", [], unix + 1) === "expired")
check("partitionné : laissé", c.toElectronCookie(row({ top_frame_site_key: "https://a.com" }), "v", [], now) === "partitioned")
check("indéchiffrable : laissé", c.toElectronCookie(row({}), null, [], now) === "undecryptable")
check("autre site : laissé", c.toElectronCookie(row({}), "v", ["notion.so"], now) === "other-site")

// Un faux Chrome entier : Local State, deux profils (un sans cookies), une base.
const home = mkdtempSync(path.join(os.tmpdir(), "zyvro-chrome-check-"))
try {
  const root = path.join(home, "Library", "Application Support", "Google", "Chrome")
  mkdirSync(path.join(root, "Default", "Network"), { recursive: true })
  mkdirSync(path.join(root, "Profile 1"), { recursive: true })
  writeFileSync(
    path.join(root, "Local State"),
    JSON.stringify({ profile: { info_cache: { Default: { name: "Perso", user_name: "me@example.com" }, "Profile 1": { name: "Vide" } } } })
  )
  const file = path.join(root, "Default", "Network", "Cookies")
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE meta(key TEXT, value TEXT); INSERT INTO meta VALUES('version','24');")
  db.exec(
    "CREATE TABLE cookies(creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, last_access_utc INTEGER, has_expires INTEGER, is_persistent INTEGER, priority INTEGER, samesite INTEGER, source_scheme INTEGER, source_port INTEGER)"
  )
  const ins = db.prepare("INSERT INTO cookies VALUES(0, ?, ?, ?, '', ?, '/', ?, 1, 1, 0, 1, 1, 1, 1, 2, 443)")
  ins.run(".github.com", "", "user_session", encrypt("GH-SESSION", ".github.com", true), chrome)
  ins.run("notion.so", "", "token_v2", encrypt("NOTION", "notion.so", true), chrome)
  ins.run(".old.com", "", "gone", encrypt("x", ".old.com", true), 13000000000000000n)
  db.close()

  const profiles = c.listChromiumProfiles(home)
  check("profils : seulement ceux qui ont des cookies, avec leur nom", profiles.length === 1 && profiles[0].name === "Perso" && profiles[0].account === "me@example.com" && profiles[0].browser === "chrome", JSON.stringify(profiles))
  check("le fichier Network/Cookies est trouvé", c.cookiesFile(path.join(root, "Default")) === file)

  const all = c.readProfileCookies(file, key, [], unix - 10)
  const values = Object.fromEntries(all.cookies.map((k) => [k.name, k.value]))
  check("base réelle : les dates au-delà de 2⁵³ se lisent", all.cookies.every((k) => k.expirationDate === unix))
  check("base réelle : valeurs en clair", values.user_session === "GH-SESSION" && values.token_v2 === "NOTION", JSON.stringify(values))
  check("base réelle : l'expiré compté", all.skipped.expired === 1 && all.cookies.length === 2)
  const only = c.readProfileCookies(file, key, ["github.com"], unix - 10)
  check("base réelle : filtre par site", only.cookies.length === 1 && only.cookies[0].name === "user_session" && only.skipped["other-site"] === 2)
} finally {
  rmSync(home, { recursive: true, force: true })
}

// 6. **Les mots de passe.** Seulement pour la même origine que la page (www.
//    en plus ou en moins), jamais http pour https ni un sous-domaine ; lus
//    depuis « Login Data » sans le préfixe SHA-256 des cookies.
await build({
  entryPoints: [path.join(ROOT, "src/shared/browserPasswords.ts")],
  outfile: path.join(dir, "p.cjs"),
  bundle: true,
  format: "cjs",
  platform: "node",
  logLevel: "silent",
})
const pw = createRequire(import.meta.url)(path.join(dir, "p.cjs"))
check("même origine", pw.sameLoginSite("https://www.amazon.fr/ap/signin?x=1", "https://www.amazon.fr"))
check("www. en plus ou en moins", pw.sameLoginSite("https://amazon.fr/ap/signin", "https://www.amazon.fr/") && pw.sameLoginSite("https://www.github.com/login", "https://github.com"))
check("pas un sous-domaine", !pw.sameLoginSite("https://evil.amazon.fr/", "https://www.amazon.fr"))
check("pas un autre site qui finit pareil", !pw.sameLoginSite("https://notamazon.fr/", "https://amazon.fr"))
check("pas http pour https", !pw.sameLoginSite("http://www.amazon.fr/", "https://www.amazon.fr"))
check("pas un autre port", !pw.sameLoginSite("https://amazon.fr:8443/", "https://amazon.fr"))
check("pas une page non web", !pw.sameLoginSite("file:///etc/passwd", "https://amazon.fr"))
const entries = [
  { origin: "https://github.com", username: "a" },
  { origin: "https://github.com", username: "b" },
  { origin: "https://gitlab.com", username: "a" },
]
check("comptes de la page", pw.loginsFor(entries, "https://github.com/login").map((e) => e.username).join() === "a,b")
check("fusion : même origine et identifiant remplacés", pw.mergeLogins(entries, [{ origin: "https://github.com", username: "a", v: 2 }]).filter((e) => e.v === 2).length === 1 && pw.mergeLogins(entries, []).length === 3)
check("nombre de sites", pw.siteCount([...entries, { origin: "https://www.github.com", username: "c" }]) === 2)

const encryptPlain = (value) => {
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "))
  return Buffer.concat([Buffer.from("v10"), cipher.update(Buffer.from(value)), cipher.final()])
}
const loginRow = (o) => ({ origin_url: "https://github.com/login", signon_realm: "https://github.com/", username_value: "me", username_element: "login", password_element: "password", password_value: encryptPlain("hunter2"), ...o })
const login = c.loginFromRow(loginRow({}), key)
check("mot de passe déchiffré, origine du realm", login?.password === "hunter2" && login.origin === "https://github.com" && login.usernameElement === "login")
check("identifiant d'app Android laissé", c.loginFromRow(loginRow({ signon_realm: "android://abc@com.app/", origin_url: "" }), key) === null)
check("mot de passe vide laissé", c.loginFromRow(loginRow({ password_value: new Uint8Array() }), key) === null)
{
  const profile = mkdtempSync(path.join(os.tmpdir(), "zyvro-logins-check-"))
  try {
    const db = new DatabaseSync(path.join(profile, "Login Data"))
    db.exec("CREATE TABLE logins(origin_url TEXT, signon_realm TEXT, username_value TEXT, username_element TEXT, password_element TEXT, password_value BLOB, blacklisted_by_user INTEGER, scheme INTEGER)")
    const ins = db.prepare("INSERT INTO logins VALUES(?, ?, ?, 'u', 'p', ?, ?, ?)")
    ins.run("https://github.com/login", "https://github.com/", "me", encryptPlain("hunter2"), 0, 0)
    ins.run("https://never.com/", "https://never.com/", "x", encryptPlain("y"), 1, 0)
    ins.run("https://basic.com/", "https://basic.com/realm", "x", encryptPlain("y"), 0, 1)
    db.close()
    const read = c.readProfileLogins(profile, key)
    check("Login Data : ni « jamais », ni HTTP basic", read.logins.length === 1 && read.logins[0].password === "hunter2", JSON.stringify(read))
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
}

// 8. **Les exports CSV** (le seul moyen sous Windows) : colonnes lues par leur
//    nom, guillemets et virgules dans un mot de passe, BOM, lignes Android.
{
  const chrome = '\uFEFFname,url,username,password,note\r\n' +
    'github.com,https://github.com/login,me,"p,a""ss",\r\n' +
    'app,android://abc@com.app/,x,y,\r\n' +
    'amazon,https://www.amazon.fr/ap/signin,me@x.fr,"multi\nline",\r\n' +
    'nopass,https://nopass.com/,me,,\r\n'
  const r = pw.loginsFromCsv(chrome)
  check("CSV Chrome : guillemets doublés, virgule et saut de ligne dans un mot de passe", r.logins.length === 2 && r.logins[0].password === 'p,a"ss' && r.logins[1].password === "multi\nline", JSON.stringify(r))
  check("CSV Chrome : origine, identifiant ; Android et vide comptés", r.logins[0].origin === "https://github.com" && r.logins[1].username === "me@x.fr" && r.skipped === 2)
  const firefox = '"url","username","password","httpRealm","formActionOrigin"\n"https://news.ycombinator.com","pg","hn1","",""\n'
  check("CSV Firefox", pw.loginsFromCsv(firefox).logins[0]?.origin === "https://news.ycombinator.com")
  const safari = "Title,URL,Username,Password,Notes,OTPAuth\nX,https://x.com/,me,s,,\n"
  check("CSV Safari (colonnes en majuscules)", pw.loginsFromCsv(safari).logins[0]?.password === "s")
  const bitwarden = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,GH,,,0,github.com,me,bw,\n"
  check("CSV Bitwarden, adresse sans schéma → https", pw.loginsFromCsv(bitwarden).logins[0]?.origin === "https://github.com")
  let refused = null
  try { pw.loginsFromCsv("a,b\n1,2\n") } catch (e) { refused = e.message }
  check("un CSV qui n'est pas un export est refusé en le disant", /url and password columns/.test(refused ?? ""), String(refused))
}

// 7. **Le masquage.** La lecture de page ne rend jamais la valeur d'un champ
//    mot de passe ni d'un champ rempli par Studio.
{
  const { readFileSync: read } = await import("node:fs")
  const browserSrc = read(path.join(ROOT, "src/main/browser.ts"), "utf8")
  check("lecture : valeur des mots de passe masquée", /secret \? \(el\.value \? "\(password, hidden\)"/.test(browserSrc))
  check("eval refusé quand un mot de passe est rempli", /evalInPage[\s\S]{0,600}holdsSecret\(guest\)/.test(browserSrc))
  check("capture refusée quand il est lisible", /capturePageOf[\s\S]{0,600}secretShown\(guest\)/.test(browserSrc))
}

// 5. **La session de l'onglet Browser.** Sous Electron 44, réécrire
//    `params.partition` dans `will-attach-webview` ne change rien : l'onglet
//    tournait dans la session de l'app et ne voyait aucune connexion importée
//    (alpha.106). L'attribut doit être posé sur la <webview>, et le principal
//    refuser une autre partition plutôt que croire la corriger.
const { readFileSync } = await import("node:fs")
const tab = readFileSync(path.join(ROOT, "src/renderer/panels/BrowserTab.tsx"), "utf8")
const main = readFileSync(path.join(ROOT, "src/main/index.ts"), "utf8")
check("la <webview> porte partition={BROWSER_PARTITION}", /<webview[\s\S]*?partition=\{BROWSER_PARTITION\}/.test(tab))
check("le principal ne réécrit pas params.partition", !/params\.partition\s*=[^=]/.test(main))
check("le principal refuse une autre partition", /params\.partition !== BROWSER_PARTITION[\s\S]{0,200}preventDefault\(\)/.test(main))

// 9. Le départ des pages (22/12/2026). Chromium ne joue ni `beforeunload` ni
//    `pagehide` quand une vue est détruite ; Discord n'écrit son jeton qu'à ce
//    moment-là et redemandait de se connecter après chaque fermeture d'onglet.
//    Toute disparition d'une page passe donc d'abord par BROWSER_RELEASE_URL.
const browserMain = readFileSync(path.join(ROOT, "src/main/browser.ts"), "utf8")
const store = readFileSync(path.join(ROOT, "src/renderer/state/workspace.ts"), "utf8")
const closingSrc = readFileSync(path.join(ROOT, "src/renderer/lib/closing.ts"), "utf8")
const projectSrc = readFileSync(path.join(ROOT, "src/renderer/lib/project.ts"), "utf8")
check("l'onglet Browser s'inscrit pour partir avant d'être retiré", /trackPage\(tabId, node\)/.test(tab) && /untrackPage\(tabId, node\)/.test(tab))
check("l'onglet garde son adresse quand sa page part", /=== BROWSER_RELEASE_URL\) return/.test(tab))
check("closeTab attend le départ de la page", /closeTab: \(id\) => \{[\s\S]{0,400}releasePage\(id\)/.test(store))
check("fermer plusieurs onglets les fait partir d'abord", /requestCloseTabs[\s\S]{0,300}await releasePages\(tabIds\)/.test(closingSrc))
check("changer de projet fait partir les pages", (projectSrc.match(/await releasePages\(\)/g) ?? []).length >= 3)
check("fermer la fenêtre fait partir ses pages", /win\.on\("close", \(event\)[\s\S]{0,300}releasePages\(win\.id\)/.test(main))
check("quitter fait partir toutes les pages", /before-quit[\s\S]{0,300}releasePages\(\)/.test(browserMain))
check("une vue sans tête part avant d'être détruite", /closeHeadless[\s\S]{0,800}releasePage\(win\.webContents\)/.test(browserMain))
check("beforeunload ne retient pas une page", /will-prevent-unload", \(event\) => event\.preventDefault\(\)/.test(browserMain))

if (failures) {
  console.error(`\n${failures} échec(s)`)
  process.exit(1)
}
console.log("\nimport des connexions : tout passe")
