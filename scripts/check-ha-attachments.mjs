// Les fichiers joints envoyés par Home Assistant (29/12/2026) : relus
// strictement, rangés dans le projet sans jamais en sortir, et annoncés à
// l'agent dans la consigne. Voir src/shared/homeassistant.ts, « les fichiers
// joints », et src/main/haAttachments.ts.
//
// 1. **Les noms.** Un nom venu d'un téléphone ou d'un modèle ne doit ni sortir
//    du dossier (`../../.ssh/x`), ni créer un fichier caché, ni porter un
//    caractère de contrôle.
// 2. **Les bornes.** 10 fichiers, 20 Mo chacun, 40 Mo en tout ; un fichier de
//    trop refuse la commande entière.
// 3. **Le rangement.** Sur un vrai dossier : `.zyvro/attachments/<envoi>/`,
//    un `.gitignore` qui ignore tout, deux noms identiques ne s'écrasent pas,
//    et un `.zyvro/attachments` qui pointe hors du projet est refusé.

import { build } from "esbuild"
import { mkdirSync, mkdtempSync, readFileSync, existsSync, symlinkSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"

const ROOT = path.resolve(import.meta.dirname, "..")
const dir = path.join(ROOT, "node_modules", ".zyvro-ha-attachments-check")
mkdirSync(dir, { recursive: true })
for (const [entry, out] of [["src/shared/homeassistant.ts", "h.cjs"], ["src/main/haAttachments.ts", "a.cjs"]]) {
  await build({ entryPoints: [path.join(ROOT, entry)], outfile: path.join(dir, out), bundle: true, format: "cjs", platform: "node", logLevel: "silent" })
}
const req = createRequire(import.meta.url)
const h = req(path.join(dir, "h.cjs"))
const a = req(path.join(dir, "a.cjs"))

let failures = 0
const eq = (name, got, want) => {
  const x = JSON.stringify(got)
  const y = JSON.stringify(want)
  if (x !== y) {
    failures++
    console.error(`✗ ${name}\n    got  ${x}\n    want ${y}`)
  } else console.log(`✓ ${name}`)
}
const b64 = (s) => Buffer.from(s).toString("base64")

// ---- 1. les noms ----
eq("nom simple gardé", h.attachmentName("photo.jpg"), "photo.jpg")
eq("chemin : le dernier segment seulement", h.attachmentName("../../.ssh/id_rsa"), "id_rsa")
eq("chemin Windows", h.attachmentName("C:\\Users\\me\\plan.pdf"), "plan.pdf")
eq("pas de fichier caché", h.attachmentName(".env"), "env")
eq("'..' refusé", h.attachmentName(".."), "")
eq("vide refusé", h.attachmentName("   "), "")
eq("contrôles retirés", h.attachmentName("a\u0000b\nc.txt"), "abc.txt")
eq("nom long coupé, extension gardée", h.attachmentName("x".repeat(200) + ".png").length, 120)
eq("nom long : finit par .png", h.attachmentName("x".repeat(200) + ".png").endsWith(".png"), true)

// ---- 2. les bornes ----
eq("pas de fichiers : liste vide", h.parseAttachments(undefined), [])
eq("un fichier", h.parseAttachments([{ name: "a.txt", mime: "text/plain", data: b64("hello") }]), [{ name: "a.txt", mime: "text/plain", data: b64("hello") }])
eq("mime inconnu → octet-stream", h.parseAttachments([{ name: "a", mime: "pas un mime", data: b64("x") }])[0].mime, "application/octet-stream")
eq("base64 invalide refusé", h.parseAttachments([{ name: "a", data: "@@@@" }]), null)
eq("nom vide refusé", h.parseAttachments([{ name: "..", data: b64("x") }]), null)
eq("pas une liste refusé", h.parseAttachments("a.txt"), null)
eq("11 fichiers refusés", h.parseAttachments(Array.from({ length: 11 }, (_, i) => ({ name: `f${i}`, data: b64("x") }))), null)
const big = "A".repeat(Math.ceil((h.MAX_ATTACHMENT_BYTES + 3) / 3) * 4)
eq("plus de 20 Mo refusé", h.parseAttachments([{ name: "big", data: big }]), null)
const fifteen = "A".repeat(Math.ceil((15 * 1024 * 1024) / 3) * 4)
eq("plus de 40 Mo en tout refusé", h.parseAttachments([1, 2, 3].map((i) => ({ name: `f${i}`, data: fifteen }))), null)
eq("taille décodée", h.base64Bytes(b64("hello")), 5)
eq(
  "deux noms identiques renommés",
  h.parseAttachments([{ name: "image.jpg", data: b64("1") }, { name: "image.jpg", data: b64("2") }, { name: "IMAGE.jpg", data: b64("3") }]).map((f) => f.name),
  ["image.jpg", "image (2).jpg", "IMAGE (3).jpg"],
)

// ---- la commande ----
const sid = "abc-123"
eq("prompt avec fichiers", h.parseCommand({ command: "prompt", cmd_id: "c1", args: { session_id: sid, text: "vois", files: [{ name: "a.txt", data: b64("x") }] } })?.args.files.length, 1)
eq("prompt : fichiers sans texte acceptés", h.parseCommand({ command: "prompt", cmd_id: "c1", args: { session_id: sid, files: [{ name: "a.txt", data: b64("x") }] } })?.args.text, "")
eq("prompt : ni texte ni fichier refusé", h.parseCommand({ command: "prompt", cmd_id: "c1", args: { session_id: sid } }), null)
eq("prompt : un mauvais fichier refuse tout", h.parseCommand({ command: "prompt", cmd_id: "c1", args: { session_id: sid, text: "x", files: [{ name: "", data: "x" }] } }), null)
eq("prompt sans fichiers : liste vide", h.parseCommand({ command: "prompt", cmd_id: "c1", args: { session_id: sid, text: "x" } })?.args.files, [])
eq("start_session avec fichiers", h.parseCommand({ command: "start_session", cmd_id: "c1", args: { project: "Zyvro", files: [{ name: "a.txt", data: b64("x") }] } })?.args.files.length, 1)

// ---- la consigne ----
eq("sans fichier : texte inchangé", h.promptWithAttachments("fais ça", []), "fais ça")
eq(
  "avec fichiers : chemins à la fin",
  h.promptWithAttachments("regarde", [".zyvro/attachments/x/a.png", ".zyvro/attachments/x/b.pdf"]),
  "regarde\n\nAttached files (sent from Home Assistant, saved in this project):\n- .zyvro/attachments/x/a.png\n- .zyvro/attachments/x/b.pdf",
)
eq("sans texte : consigne par défaut", h.promptWithAttachments("", ["p/a.png"]).startsWith("Look at the attached file."), true)
eq("dossier horodaté", h.attachmentsFolder(new Date(2026, 11, 29, 9, 5, 7), "a1b2c3d4-…"), ".zyvro/attachments/20261229-090507-a1b2c3")

// ---- 3. le rangement, sur disque ----
const tmp = mkdtempSync(path.join(os.tmpdir(), "zyvro-ha-att-"))
try {
  const project = path.join(tmp, "proj")
  mkdirSync(project)
  const files = h.parseAttachments([{ name: "note.txt", data: b64("bonjour") }, { name: "note.txt", data: b64("encore") }])
  const saved = await a.saveAttachments(project, files, new Date(2026, 11, 29, 10, 0, 0))
  eq("deux fichiers rangés", saved.length, 2)
  eq("sous .zyvro/attachments", saved.every((p) => p.startsWith(".zyvro/attachments/20261229-100000-")), true)
  eq("contenu écrit", readFileSync(path.join(project, saved[0]), "utf8"), "bonjour")
  eq("le second ne l'écrase pas", readFileSync(path.join(project, saved[1]), "utf8"), "encore")
  eq(".gitignore qui ignore tout", readFileSync(path.join(project, ".zyvro/attachments/.gitignore"), "utf8"), "*\n")
  eq("rien sans fichier", await a.saveAttachments(project, []), [])

  // Un `.zyvro/attachments` lien symbolique vers l'extérieur : refusé.
  const evil = path.join(tmp, "evil")
  const outside = path.join(tmp, "outside")
  mkdirSync(path.join(evil, ".zyvro"), { recursive: true })
  mkdirSync(outside)
  symlinkSync(outside, path.join(evil, ".zyvro", "attachments"))
  let refused = false
  try {
    await a.saveAttachments(evil, files)
  } catch {
    refused = true
  }
  eq("lien vers l'extérieur refusé", refused, true)
  eq("rien écrit dehors", existsSync(path.join(outside, ".gitignore")), false)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

if (failures) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log("\nHome Assistant attachments: all checks passed")
