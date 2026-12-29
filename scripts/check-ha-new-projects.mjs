// Home Assistant crée des projets (`create_project`) : ce qui casserait en
// silence.
//
// 1. **Un dossier hors de celui qui a été choisi.** Le nom vient d'une phrase
//    passée par un modèle : « ../.. », une barre oblique, un point en tête ne
//    doivent jamais désigner autre chose qu'un dossier neuf, un niveau sous le
//    dossier choisi sur le Mac.
// 2. **Un dossier existant repris pour neuf.** Un nom pris est refusé, lien
//    symbolique compris, et rien n'y est écrit.
// 3. **La fonction allumée sans qu'on l'ait demandée.** Sans dossier choisi,
//    rien ne se crée.
//
// La création se vérifie sur de vrais dossiers temporaires, avec le vrai git.
//
//     node scripts/check-ha-new-projects.mjs
import { build } from "esbuild"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"

const ROOT = path.resolve(import.meta.dirname, "..")
const dir = path.join(ROOT, "node_modules", ".zyvro-ha-new-projects-check")
mkdirSync(dir, { recursive: true })
const load = async (source, out) => {
  await build({
    entryPoints: [path.join(ROOT, source)],
    outfile: path.join(dir, out),
    bundle: true,
    format: "cjs",
    platform: "node",
    external: ["electron"],
    logLevel: "silent",
  })
  return createRequire(import.meta.url)(path.join(dir, out))
}
const h = await load("src/shared/homeassistant.ts", "h.cjs")
const n = await load("src/main/newProject.ts", "n.cjs")

let failures = 0
const eq = (name, got, want) => {
  const a = JSON.stringify(got)
  const b = JSON.stringify(want)
  if (a !== b) {
    failures++
    console.error(`✗ ${name}\n    got  ${a}\n    want ${b}`)
  } else console.log(`✓ ${name}`)
}

// ---- le nom ----
const f = h.projectFolderName
eq("un nom simple", f("  Mon été à Zürich  "), "Mon été à Zürich")
eq("**remontée** : un seul dossier", f("../../etc/passwd"), "etc passwd")
eq("antislash aussi", f("..\\..\\Windows"), "Windows")
eq("chemin absolu", f("/Users/j/.ssh"), "Users j .ssh")
eq("points seuls : rien", [f("."), f(".."), f("..."), f("../.."), f(". . .")], [null, null, null, null, null])
eq("vide ou barres seules : rien", [f(""), f("   "), f("///"), f("\x00\x1b"), f(42), f(undefined)], [null, null, null, null, null, null])
eq("pas de dossier caché", [f(".git"), f(" ..hidden")], ["git", "hidden"])
eq("caractères de contrôle et de sens", f("a\nb\tc\u202ed"), "a b cd")
eq("caractères refusés par Windows", f('a<b>:c"d|e?f*g'), "a b c d e f g")
eq("périphérique Windows refusé", [f("CON"), f("nul.txt"), f("console")], [null, null, "console"])
eq("point final retiré", f("projet."), "projet")
eq("80 caractères au plus", f("a".repeat(300)).length, 80)
eq("**octets bornés, emojis entiers**", [Buffer.byteLength(f("🎮".repeat(100))), [...f("🎮".repeat(100))].every((c) => c === "🎮")], [240, true])

// ---- la commande ----
const cmd = (args) => h.parseCommand({ command: "create_project", cmd_id: "c1", args })
eq("git vrai par défaut", cmd({ name: "golf" })?.args, { name: "golf", git: true })
eq("git refusé par la demande", cmd({ name: "golf", git: false })?.args, { name: "golf", git: false })
eq("git mal typé : commande refusée", cmd({ name: "golf", git: "false" }), null)
eq("sans nom : commande refusée", [cmd({}), cmd({ name: 3 })], [null, null])
eq("un chemin passé en plus est ignoré", cmd({ name: "x", path: "/etc" })?.args, { name: "x", git: true })

// ---- la création ----
// `.native` : sous Windows, le dossier temporaire a un nom court 8.3
// (RUNNER~1) que seul le realpath du système déplie, comme le fait le code.
const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "zyvro-new-")))
const root = path.join(tmp, "projects")
const outside = path.join(tmp, "outside")
mkdirSync(root)
mkdirSync(outside)
const create = (over) => n.createProjectFolder({ folder: root, name: "golf", git: true, known: [], ...over })
const refusal = (over) => create(over).then(() => "created", (err) => err.message)

eq(
  "**sans dossier choisi : rien**",
  await refusal({ folder: null }),
  "No folder for new projects is set in Zyvro Studio (Settings › Home Assistant). Ask the user to choose one."
)
eq("dossier disparu : refusé", (await refusal({ folder: path.join(tmp, "gone") })).includes("no longer exists"), true)
eq("dossier disparu : annoncé null", [await n.usableFolder(path.join(tmp, "gone")), await n.usableFolder(null), await n.usableFolder(root)], [null, null, root])
eq("nom vide : refusé", (await refusal({ name: "../.." })).includes("no usable folder name"), true)

const made = await create({})
eq("créé dans le dossier, avec git", made, { path: path.join(root, "golf"), name: "golf", git: true })
eq("**rien d'autre que le dépôt**", readdirSync(made.path), [".git"])
const bare = await create({ name: "sans git", git: false })
eq("git: false", [bare.git, readdirSync(bare.path)], [false, []])

writeFileSync(path.join(bare.path, "keep.txt"), "x")
eq("nom pris : refusé", (await refusal({ name: "sans git" })).includes("Pick another name"), true)
eq("**rien d'écrit dans l'existant**", [readdirSync(bare.path), readFileSync(path.join(bare.path, "keep.txt"), "utf8")], [["keep.txt"], "x"])
eq("nom pris et connu : open_project", (await refusal({ known: [made.path] })).includes(`use open_project with "${made.path}"`), true)

// Les liens symboliques demandent un droit particulier sous Windows.
if (process.platform !== "win32") {
  symlinkSync(outside, path.join(root, "evasion"))
  eq("**un lien vers dehors n'est pas suivi**", (await refusal({ name: "evasion" })).includes("already exists"), true)
  symlinkSync(path.join(tmp, "nowhere"), path.join(root, "casse"))
  eq("un lien cassé occupe le nom", (await refusal({ name: "casse" })).includes("already exists"), true)
  eq("rien créé dehors", [readdirSync(outside), existsSync(path.join(tmp, "nowhere"))], [[], false])
  const alias = path.join(tmp, "alias")
  symlinkSync(root, alias)
  eq("dossier choisi par un lien : chemin réel rendu", (await create({ folder: alias, name: "par lien" })).path, path.join(root, "par lien"))
}
rmSync(tmp, { recursive: true, force: true })

// ---- le branchement ----
const read = (p) => readFileSync(path.join(ROOT, p), "utf8")
const main = read("src/main/homeassistant.ts")
eq("`projects` dit où l'on peut créer", /new_projects_folder: await usableFolder\(/.test(main), true)
eq("créé puis ouvert comme open_project", /case "create_project":[\s\S]*?this\.host\.open\(\{ what: "project", project \}\)/.test(main), true)
eq("éteint par défaut", /const DEFAULTS[^\n]*newProjectsFolder: null/.test(main), true)
eq(
  "**le rendu ne fournit jamais le chemin**",
  [/patch\.newProjectsFolder/.test(main), /chooseProjectsFolder: \(\): Promise<HaStatus>/.test(read("src/preload/index.ts"))],
  [false, true]
)

if (failures) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log("\nHome Assistant new projects: all checks passed")
