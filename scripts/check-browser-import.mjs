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

if (failures) {
  console.error(`\n${failures} échec(s)`)
  process.exit(1)
}
console.log("\nimport des connexions : tout passe")
