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
