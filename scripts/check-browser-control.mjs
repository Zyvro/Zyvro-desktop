// Piloter le navigateur (shared/browserControl) : ce qui casse en silence.
//
// 1. **La forme d'un clic.** Sans `mouseMove` d'abord, le survol n'a pas lieu ;
//    un double clic dont le second appui n'a pas `clickCount: 2` n'est que deux
//    clics ; une glissade sans mouvements portant le bouton tenu n'est pas un
//    glissement pour la page.
// 2. **Le sens de la molette.** « dy > 0 descend » pour tout le monde, Chromium
//    compte l'inverse : le signe est inversé une fois, ici.
// 3. **Une image trop grosse.** Une capture Retina réduite à la largeur demandée,
//    jamais agrandie.
// 4. **Une page qui mange le contexte.** Le texte est borné, et dit qu'il l'est.
//
//     node scripts/check-browser-control.mjs
import { build } from "esbuild"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

const ROOT = path.resolve(import.meta.dirname, "..")
const dir = path.join(ROOT, "node_modules", ".zyvro-browser-control-check")
mkdirSync(dir, { recursive: true })
await build({
  entryPoints: [path.join(ROOT, "src/shared/browserControl.ts")],
  outfile: path.join(dir, "c.cjs"),
  bundle: true,
  format: "cjs",
  platform: "node",
  logLevel: "silent",
})
const c = createRequire(import.meta.url)(path.join(dir, "c.cjs"))

let failures = 0
const eq = (name, got, want) => {
  const a = JSON.stringify(got)
  const b = JSON.stringify(want)
  if (a !== b) {
    failures++
    console.error(`✗ ${name}\n    got  ${a}\n    want ${b}`)
  } else console.log(`✓ ${name}`)
}
const types = (events) => events.map((e) => e.type + (e.clickCount ? `:${e.clickCount}` : "") + (e.button ? `:${e.button}` : ""))

eq("move : un seul mouvement", types(c.mouseEvents("move", { x: 5, y: 6 })), ["mouseMove"])
eq("click : survol, appui, relâche", types(c.mouseEvents("click", { x: 5, y: 6 })), ["mouseMove", "mouseDown:1:left", "mouseUp:1:left"])
eq("right_click : bouton droit", types(c.mouseEvents("right_click", { x: 5, y: 6 })), ["mouseMove", "mouseDown:1:right", "mouseUp:1:right"])
eq(
  "double_click : le second appui compte deux",
  types(c.mouseEvents("double_click", { x: 5, y: 6 })),
  ["mouseMove", "mouseDown:1:left", "mouseUp:1:left", "mouseDown:2:left", "mouseUp:2:left"]
)
eq("down : survol puis appui, sans relâcher", types(c.mouseEvents("down", { x: 1, y: 1 })), ["mouseMove", "mouseDown:1:left"])
eq("up : seulement le relâchement", types(c.mouseEvents("up", { x: 1, y: 1 })), ["mouseUp:1:left"])
eq("coordonnées arrondies", c.mouseEvents("move", { x: 10.6, y: 3.4 }), [{ type: "mouseMove", x: 11, y: 3 }])

const drag = c.mouseEvents("drag", { x: 0, y: 0, toX: 80, toY: 40 })
eq("drag : survol, appui, mouvements, relâche", [drag[0].type, drag[1].type, drag.at(-1).type], ["mouseMove", "mouseDown", "mouseUp"])
eq("drag : plusieurs mouvements intermédiaires", drag.filter((e) => e.modifiers).length, c.DRAG_STEPS)
eq("drag : le bouton est tenu pendant les mouvements", drag.filter((e) => e.modifiers).every((e) => e.modifiers[0] === "leftButtonDown"), true)
eq("drag : finit au point d'arrivée", [drag.at(-1).x, drag.at(-1).y], [80, 40])
eq("drag : le dernier mouvement est à l'arrivée", [drag.at(-2).x, drag.at(-2).y], [80, 40])
eq("drag : mouvements croissants", drag.filter((e) => e.modifiers).map((e) => e.x).every((x, i, a) => i === 0 || x >= a[i - 1]), true)

eq(
  "wheel : dy > 0 descend (signe inversé pour Chromium)",
  c.mouseEvents("wheel", { x: 3, y: 4, dx: 0, dy: 300 }).at(-1),
  { type: "mouseWheel", x: 3, y: 4, deltaX: 0, deltaY: -300 }
)
eq("wheel : deltaX suit dx", c.mouseEvents("wheel", { x: 3, y: 4, dx: 50 }).at(-1).deltaX, -50)

eq("op connues", c.MOUSE_OPS.every(c.isMouseOp), true)
eq("op inconnue refusée", [c.isMouseOp("teleport"), c.isMouseOp(5), c.isMouseOp(undefined)], [false, false, false])
eq("clic : la page a pu changer", [c.changesPage("click"), c.changesPage("move"), c.changesPage("wheel")], [true, false, false])

eq("clampNumber : dans les bornes", c.clampNumber(5, 0, 10), 5)
eq("clampNumber : trop grand", c.clampNumber(500, 0, 10), 10)
eq("clampNumber : trop petit", c.clampNumber(-3, 0, 10), 0)
eq("clampNumber : NaN, Infinity, chaîne refusés", [c.clampNumber(NaN, 0, 1), c.clampNumber(Infinity, 0, 1), c.clampNumber("3", 0, 10)], [null, null, null])

eq("image Retina réduite", c.fitWidth(2560, 1600, 1024), { width: 1024, height: 640 })
eq("image jamais agrandie", c.fitWidth(800, 600, 1024), { width: 800, height: 600 })
eq("image vide : pas de division par zéro", c.fitWidth(0, 0, 1024), { width: 1, height: 1 })

// L'échelle des captures : 1 pixel d'image = 1 pixel de souris quand ça tient.
eq("page étroite : capture à sa taille CSS, échelle 1", c.shotGeometry({ width: 675, height: 940 }, 1600), { width: 675, height: 940, viewport: { width: 675, height: 940 }, scale: 1 })
eq("page large réduite : l'échelle le dit", c.shotGeometry({ width: 1280, height: 800 }, 640), { width: 640, height: 400, viewport: { width: 1280, height: 800 }, scale: 0.5 })
eq("**une position lue sur l'image Retina 1350 revient dans la page de 675**", c.toPage(646, 1350, 675), 323)
eq("sans image_width, rien ne change", c.toPage(646, undefined, 675), 646)
eq("la note à l'échelle 1 dit de lire tel quel", /use it as is/.test(c.shotNote(c.shotGeometry({ width: 675, height: 940 }, 1600))), true)
eq("la note réduite donne image_width", /image_width=640/.test(c.shotNote(c.shotGeometry({ width: 1280, height: 800 }, 640))), true)
eq("le script de grille se retire", c.GRID_REMOVE.includes(c.GRID_ID) && c.gridScript().includes("pointer-events:none"), true)

// Une page qui ne se dessine pas (onglet caché, fenêtre réduite) ne rappelle
// jamais requestAnimationFrame : la grille attendait pour toujours et `look`
// restait muet jusqu'au délai de Home Assistant. Un minuteur rend la main.
eq("la grille n'attend pas une image qui ne vient pas", /setTimeout\(done, \d+\)/.test(c.gridScript()), true)

// Aucune capture de page sans délai : `capturePage` d'une <webview> hors écran
// ne se résout jamais (mesuré sur Electron 44). Tout passe par capturePageOf.
{
  const { readFileSync } = await import("node:fs")
  for (const file of ["src/main/browserOps.ts", "src/main/browser.ts"]) {
    const src = readFileSync(path.join(process.cwd(), file), "utf8")
    const bare = src.split("\n").filter((line) => /guest\.contents\.capturePage\(/.test(line) && !/Promise\.race/.test(line))
    eq(`${file} : pas de capturePage nu`, bare, [])
  }
}

const page = {
  url: "http://localhost:3000/",
  title: "Boutique",
  text: "Bienvenue",
  more_below: true,
  elements: [
    { ref: "e1", tag: "button", text: "Acheter" },
    { ref: "e2", tag: "input", type: "text", text: "Nom", value: "Jo" },
    { ref: "e3", tag: "input", type: "checkbox", text: "CGV", checked: false },
    { ref: "e4", tag: "a", text: "Panier", href: "/cart", offscreen: true },
  ],
}
const text = c.snapshotText(page)
eq("snapshot : titre et adresse", text.split("\n")[0], "Boutique — http://localhost:3000/")
eq("snapshot : une ligne par élément, avec sa référence", text.includes('[e1] button "Acheter"'), true)
eq("snapshot : valeur d'un champ", text.includes('[e2] input[text] "Nom" value="Jo"'), true)
eq("snapshot : case décochée", text.includes("[e3] input[checkbox] \"CGV\" unchecked"), true)
eq("snapshot : lien hors écran", text.includes('[e4] a "Panier" offscreen -> /cart'), true)
eq("snapshot : dit qu'il y a plus bas", text.includes("more below"), true)

const huge = c.snapshotText({ ...page, text: "x".repeat(50_000) })
eq("snapshot borné à 12000", huge.length <= 12_000, true)
eq("snapshot tronqué le dit", huge.includes("[truncated:"), true)
eq("texte court intact", c.capText("abc", 10), "abc")
eq("page sans élément", c.snapshotText({ ...page, elements: [], more_below: false }).includes("No element to click or type into."), true)

if (failures) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log("\nbrowser control: all checks passed")
