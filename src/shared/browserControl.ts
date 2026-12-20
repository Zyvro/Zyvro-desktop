// Piloter le navigateur de Studio : les gestes de souris, la taille des images
// et le texte d'une page, calculés sans Electron ni écran. Vérifié par
// `scripts/check-browser-control.mjs`.
//
// Pourquoi à part de main/browser.ts : ce que Home Assistant, un agent MCP ou
// la barre latérale demandent est le même geste, et ce qui casse en silence
// est sa *forme* — un clic sans `mouseMove` d'abord n'active pas le survol, un
// double clic dont le second appui porte `clickCount: 1` n'est qu'un deuxième
// clic, une glissade sans mouvements intermédiaires n'est pas vue comme un
// glissement par la page. La forme se vérifie sans navigateur ; l'envoi, lui,
// se vérifie dans Electron.

export const MOUSE_OPS = ["move", "click", "double_click", "right_click", "down", "up", "drag", "wheel"] as const
export type MouseOp = (typeof MOUSE_OPS)[number]

export function isMouseOp(value: unknown): value is MouseOp {
  return typeof value === "string" && (MOUSE_OPS as readonly string[]).includes(value)
}

/** Un événement tel que `webContents.sendInputEvent` le reçoit. */
export type MouseInput = {
  type: "mouseMove" | "mouseDown" | "mouseUp" | "mouseWheel"
  x: number
  y: number
  button?: "left" | "right"
  clickCount?: number
  deltaX?: number
  deltaY?: number
  /** Le bouton tenu : sans lui, un mouvement après un appui est un survol, pas un glissement. */
  modifiers?: string[]
  /** Pause à observer *avant* d'envoyer celui-ci (ms) : un glissement trop rapide est ignoré par les pages à animation. */
  waitMs?: number
}

export type MouseArgs = { x: number; y: number; toX?: number; toY?: number; dx?: number; dy?: number }

// Les bornes : une coordonnée est un pixel de la page, et une page ne mesure pas
// cent mille pixels. Les clamper ici évite qu'un nombre aberrant venu du
// dehors (Home Assistant, un modèle) parte tel quel vers Chromium.
export const COORD_MAX = 20_000
export const WHEEL_MAX = 20_000
export const DRAG_STEPS = 8

export function clampNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null
  return Math.min(max, Math.max(min, value))
}

const round = (n: number): number => Math.round(n)
// -0 n'est pas 0 pour Object.is, et Chromium n'a rien à faire d'un zéro négatif.
const flip = (n: number): number => (n === 0 ? 0 : -n)

/**
 * La suite d'événements d'un geste de souris.
 *
 * Toujours précédée d'un `mouseMove` vers le point : c'est ce qui fait entrer
 * le pointeur dans l'élément (survol, `:hover`, infobulles) avant l'appui,
 * comme une vraie souris. `wheel` rend `dy > 0` pour *descendre* dans la page
 * (le sens que tout le monde dit), alors que Chromium compte la molette dans
 * l'autre sens : le signe est inversé ici, une fois, plutôt que dans chaque
 * appelant.
 */
export function mouseEvents(op: MouseOp, a: MouseArgs): MouseInput[] {
  const x = round(a.x)
  const y = round(a.y)
  const move: MouseInput = { type: "mouseMove", x, y }
  switch (op) {
    case "move":
      return [move]
    case "click":
      return [move, { type: "mouseDown", x, y, button: "left", clickCount: 1 }, { type: "mouseUp", x, y, button: "left", clickCount: 1 }]
    case "right_click":
      return [move, { type: "mouseDown", x, y, button: "right", clickCount: 1 }, { type: "mouseUp", x, y, button: "right", clickCount: 1 }]
    case "double_click":
      // Deux appuis, le second à clickCount 2 : c'est ce compteur, pas le
      // délai, que la page lit pour distinguer `dblclick` de deux clics.
      return [
        move,
        { type: "mouseDown", x, y, button: "left", clickCount: 1 },
        { type: "mouseUp", x, y, button: "left", clickCount: 1 },
        { type: "mouseDown", x, y, button: "left", clickCount: 2 },
        { type: "mouseUp", x, y, button: "left", clickCount: 2 },
      ]
    case "down":
      return [move, { type: "mouseDown", x, y, button: "left", clickCount: 1 }]
    case "up":
      return [{ type: "mouseUp", x, y, button: "left", clickCount: 1 }]
    case "drag": {
      const toX = round(a.toX ?? a.x)
      const toY = round(a.toY ?? a.y)
      const out: MouseInput[] = [move, { type: "mouseDown", x, y, button: "left", clickCount: 1 }]
      for (let i = 1; i <= DRAG_STEPS; i++) {
        out.push({
          type: "mouseMove",
          x: round(x + ((toX - x) * i) / DRAG_STEPS),
          y: round(y + ((toY - y) * i) / DRAG_STEPS),
          modifiers: ["leftButtonDown"],
          waitMs: 12,
        })
      }
      out.push({ type: "mouseUp", x: toX, y: toY, button: "left", clickCount: 1 })
      return out
    }
    case "wheel":
      return [move, { type: "mouseWheel", x, y, deltaX: flip(round(a.dx ?? 0)), deltaY: flip(round(a.dy ?? 0)) }]
  }
}

/** Les gestes après lesquels la page a pu changer : on y relit la page. */
export function changesPage(op: MouseOp): boolean {
  return op === "click" || op === "double_click" || op === "right_click" || op === "drag" || op === "up"
}

/** La taille d'une image réduite à `maxWidth` de large, jamais agrandie. */
export function fitWidth(width: number, height: number, maxWidth: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 1, height: 1 }
  const w = Math.max(1, Math.min(Math.floor(maxWidth) || width, width))
  return { width: w, height: Math.max(1, Math.round((height * w) / width)) }
}

// ---- l'échelle des captures ----------------------------------------------
//
// La souris parle en pixels CSS de la page (ce que `sendInputEvent` attend).
// Une capture, elle, sort en pixels de l'écran — deux fois plus sur un Retina —
// puis on la réduit pour l'envoyer. Un agent qui lisait la position d'une balle
// sur une image de 1350 de large et tirait à ces coordonnées dans une page de
// 675 visait hors de la page : il a joué une partie entière sans un tir valide.
//
// D'où la règle : une capture se fait à la taille CSS de la page (1 pixel
// d'image = 1 pixel de souris), et seulement réduite si la page dépasse la
// largeur demandée — auquel cas `scale` le dit, et `mouse` accepte
// `image_width` pour faire la conversion lui-même.

export type ShotGeometry = {
  /** La taille de l'image rendue. */
  width: number
  height: number
  /** La page visible, en pixels CSS : l'espace des coordonnées de la souris. */
  viewport: { width: number; height: number }
  /** Pixels d'image par pixel de page : 1 veut dire « lisez et cliquez ». */
  scale: number
}

/** La taille d'une capture d'une page de `viewport`, bornée à `maxWidth`. */
export function shotGeometry(viewport: { width: number; height: number }, maxWidth: number): ShotGeometry {
  const vw = Math.max(1, Math.round(viewport.width))
  const vh = Math.max(1, Math.round(viewport.height))
  const fit = fitWidth(vw, vh, maxWidth)
  return { width: fit.width, height: fit.height, viewport: { width: vw, height: vh }, scale: Math.round((fit.width / vw) * 1000) / 1000 }
}

/** Des coordonnées lues sur une image de `imageWidth` de large, ramenées en pixels de page. */
export function toPage(value: number, imageWidth: number | undefined, viewportWidth: number): number {
  if (!imageWidth || !(imageWidth > 0) || !(viewportWidth > 0)) return value
  return Math.round((value * viewportWidth) / imageWidth)
}

/** Ce qu'on dit à un modèle avec chaque capture, pour qu'il vise juste. */
export function shotNote(g: ShotGeometry): string {
  const base = `The page is ${g.viewport.width}x${g.viewport.height} CSS pixels; mouse x,y are in those pixels, from the top-left of the visible page.`
  return g.scale === 1
    ? `${base} This image is at the same scale: read a position on it and use it as is.`
    : `${base} This image is ${g.width}x${g.height} (scale ${g.scale}): divide positions read on it by ${g.scale}, or pass image_width=${g.width} to mouse and it converts.`
}

// La grille qu'on dessine sur la page avant une capture qu'un modèle de vision
// va lire : graduée en pixels de page, elle lui donne des coordonnées qu'il n'a
// pas à deviner. Un script injecté plutôt qu'un dessin sur l'image : Electron ne
// dessine pas sur une NativeImage, et la page sait mieux que nous où sont ses
// pixels. `pointer-events: none`, retirée juste après la capture.
export const GRID_ID = "__zyvro_grid__"
export function gridScript(step = 100): string {
  return `(() => {
  const old = document.getElementById(${JSON.stringify(GRID_ID)}); if (old) old.remove();
  const w = innerWidth, h = innerHeight, s = ${step};
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.id = ${JSON.stringify(GRID_ID)};
  svg.setAttribute("width", w); svg.setAttribute("height", h);
  svg.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none";
  const add = (tag, attrs, text) => { const e = document.createElementNS(ns, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text) e.textContent = text; svg.appendChild(e); };
  for (let x = s / 2; x < w; x += s / 2) add("line", { x1: x, y1: 0, x2: x, y2: h, stroke: x % s ? "rgba(255,0,255,.25)" : "rgba(255,0,255,.7)", "stroke-width": 1 });
  for (let y = s / 2; y < h; y += s / 2) add("line", { x1: 0, y1: y, x2: w, y2: y, stroke: y % s ? "rgba(255,0,255,.25)" : "rgba(255,0,255,.7)", "stroke-width": 1 });
  const label = (x, y, t) => { add("rect", { x: x + 1, y: y + 1, width: t.length * 7 + 4, height: 13, fill: "rgba(0,0,0,.75)" }); add("text", { x: x + 3, y: y + 11, fill: "#fff", "font-size": 11, "font-family": "monospace" }, t); };
  for (let x = s; x < w; x += s) label(x, 0, String(x));
  for (let y = s; y < h; y += s) label(0, y, String(y));
  for (let x = s; x < w; x += s) for (let y = s; y < h; y += s) if ((x / s + y / s) % 2 === 0) label(x, y, x + "," + y);
  document.documentElement.appendChild(svg);
  // Deux images pour que la grille soit dessinée avant la photo — mais une page
  // qui ne se dessine pas (onglet caché, fenêtre réduite) ne rappelle jamais
  // requestAnimationFrame, et le script attendait pour toujours : c'est le
  // « look » resté muet 60 s. Le minuteur rend la main de toute façon.
  return new Promise((r) => { const done = () => r([w, h]); setTimeout(done, 300); requestAnimationFrame(() => requestAnimationFrame(done)); });
})()`
}
export const GRID_REMOVE = `document.getElementById(${JSON.stringify(GRID_ID)})?.remove()`

// ---- la page en texte ---------------------------------------------------

export const SNAPSHOT_MAX = 12_000

type PageLike = {
  url: string
  title: string
  text: string
  elements: Array<{ ref: string; tag: string; type?: string; text: string; value?: string; checked?: boolean; disabled?: boolean; offscreen?: boolean; options?: string[]; href?: string }>
  more_below: boolean
}

/**
 * La page lue, en texte compact pour qui n'a pas de contexte à perdre (un
 * assistant vocal) : le titre, le texte visible, puis une ligne par élément
 * visible avec sa référence. Borné à `max` caractères, avec une note quand on
 * coupe — couper sans le dire ferait croire que la page s'arrête là.
 */
export function snapshotText(page: PageLike, max = SNAPSHOT_MAX): string {
  const lines: string[] = [`${page.title || "(no title)"} — ${page.url}`]
  if (page.text.trim()) lines.push("", page.text.trim())
  lines.push("", page.elements.length === 0 ? "No element to click or type into." : "Elements:")
  for (const el of page.elements) {
    const kind = el.type ? `${el.tag}[${el.type}]` : el.tag
    const bits = [`[${el.ref}] ${kind}`]
    if (el.text) bits.push(JSON.stringify(el.text))
    if (el.value) bits.push(`value=${JSON.stringify(el.value)}`)
    if (el.checked !== undefined) bits.push(el.checked ? "checked" : "unchecked")
    if (el.disabled) bits.push("disabled")
    if (el.offscreen) bits.push("offscreen")
    if (el.options?.length) bits.push(`options=${JSON.stringify(el.options)}`)
    if (el.href) bits.push(`-> ${el.href}`)
    lines.push(bits.join(" "))
  }
  if (page.more_below) lines.push("", "(more below the fold: scroll to see it)")
  return capText(lines.join("\n"), max)
}

export function capText(text: string, max = SNAPSHOT_MAX): string {
  if (text.length <= max) return text
  const note = `\n… [truncated: ${text.length - max} more characters]`
  return text.slice(0, Math.max(0, max - note.length)) + note
}
