import { BrowserWindow, type NativeImage } from "electron"
import { changesPage, gridScript, GRID_REMOVE, shotGeometry, shotNote, snapshotText, toPage, type MouseOp, type ShotGeometry } from "../shared/browserControl"
import { BROWSER_SCREENSHOT_WIDTH, type HaBrowserArgs } from "../shared/homeassistant"
import type { BrowserHost } from "./shots"
import {
  allowed,
  canGo,
  capturePageOf,
  clickRef,
  closeHeadless,
  createHeadless,
  describeViews,
  listViews,
  navigate,
  openViews,
  pickGuest,
  pressKey,
  readPage,
  revealRef,
  scrollByPixels,
  sendMouse,
  serveGuest,
  typeInto,
  waitForLoad,
  TOOL_BROWSER_OPEN,
  type Go,
  type Guest,
  type Policy,
} from "./browser"
import { fillLogin } from "./browserPasswords"

// Les gestes du navigateur, en fonctions que plusieurs portes appellent.
//
// Les outils MCP des agents (shots.ts) et les commandes de Home Assistant
// (ipc.ts → homeassistant.ts) demandent les mêmes choses : ouvrir une page —
// visible ou non —, la lire, cliquer, photographier, lister et fermer les
// vues. Écrites deux fois, elles divergeraient (la politique d'adresses
// appliquée d'un côté seulement est le défaut qu'on ne voit qu'une fois qu'il
// a servi). Elles vivent donc ici, une seule fois, et chaque porte ne fait que
// traduire ses arguments.

export type OpenRequest = {
  url?: string
  go?: Go
  view?: string
  headless?: boolean
  /** Secondes à attendre la fin du chargement. */
  wait?: number
  /** Ouvrir sans adresse est permis : une vue vide, à remplir ensuite. */
  blank?: boolean
}

export function missingView(view: string): string {
  const open = describeViews()
  if (view) {
    return open.length === 0
      ? `there is no browser view open — call ${TOOL_BROWSER_OPEN} with a url`
      : `no browser view called ${view}. Open: ${open.map((v) => v.view).join(", ")}`
  }
  return `no page open in the test browser — call ${TOOL_BROWSER_OPEN} with a url first`
}

function policyFor(host: BrowserHost, win: BrowserWindow, guest: Guest | undefined): Policy {
  return { visited: guest?.visited ?? new Set(), projectDir: host.projectDir(win) }
}

// openPage : la porte d'entrée de « ouvre une page ». Visible (un onglet que la
// personne voit) ou sans tête (rien à l'écran, mais listée dans la barre
// latérale), et la politique d'adresses s'applique de la même façon aux deux.
export async function openPage(all: BrowserWindow[], host: BrowserHost, win: BrowserWindow, req: OpenRequest): Promise<Guest> {
  const view = (req.view ?? "").trim()
  const patience = req.wait ?? 15

  if (req.go) {
    const guest = pickGuest(all, view)
    if (!guest) throw new Error(missingView(view))
    if (!canGo(guest, req.go)) throw new Error(`nothing to go ${req.go} to in ${guest.view || "this view"}`)
    navigate(guest, req.go)
    await waitForLoad(guest.contents, patience)
    return serveGuest(guest)
  }

  const url = String(req.url ?? "")
  const named = pickGuest(all, view)
  let target: string | null = null
  if (url || !req.blank) {
    const verdict = allowed(url, policyFor(host, win, named))
    if (!verdict.ok) throw new Error(verdict.why)
    target = verdict.url
  }

  // Sans tête demandé : on réutilise la vue sans tête nommée, sinon on en crée
  // une. Une vue visible nommée n'est pas convertie — on ne retire pas un
  // onglet à quelqu'un qui le regarde.
  const guest = req.headless
    ? named?.headless && view !== "new"
      ? named
      : createHeadless(win.id)
    : await host.open(win, view)
  if (target) {
    await guest.contents.loadURL(target)
    await waitForLoad(guest.contents, patience)
  }
  return serveGuest(guest)
}

// navigateView : aller quelque part dans une vue qui existe déjà (jamais en
// créer une : c'est `openPage`).
export async function navigateView(all: BrowserWindow[], host: BrowserHost, win: BrowserWindow, req: OpenRequest): Promise<Guest> {
  const view = (req.view ?? "").trim()
  if (req.go) return await openPage(all, host, win, req)
  const guest = pickGuest(all, view)
  if (!guest) throw new Error(missingView(view))
  const verdict = allowed(String(req.url ?? ""), policyFor(host, win, guest))
  if (!verdict.ok) throw new Error(verdict.why)
  await guest.contents.loadURL(verdict.url)
  await waitForLoad(guest.contents, req.wait ?? 15)
  return serveGuest(guest)
}

// ---- les vues -----------------------------------------------------------

function visibleWindow(guest: Guest): BrowserWindow {
  const win = BrowserWindow.fromId(guest.windowId)
  if (!win || win.isDestroyed()) throw new Error(`the window of ${guest.view} is gone`)
  return win
}

// focusView : rendre un onglet visible à la personne. Une vue sans tête n'a pas
// d'onglet à rendre actif, et le dire vaut mieux que de ne rien faire — l'appelant
// croirait avoir montré la page.
export function focusView(view: string): string {
  const guest = openViews().find((g) => g.view === view)
  if (!guest) throw new Error(missingView(view))
  if (guest.headless) throw new Error("headless views have no tab")
  visibleWindow(guest).webContents.send("browser:open", { view })
  return view
}

// closeView : fermer l'onglet (le rendu le ferme, et la vue disparaît avec lui)
// ou détruire la vue sans tête. On attend que la vue ait vraiment disparu :
// répondre « fermé » à un onglet qui existe encore fait lister un fantôme à
// l'appel suivant.
export async function closeView(view: string): Promise<string> {
  const guest = openViews().find((g) => g.view === view)
  if (!guest) throw new Error(missingView(view))
  if (guest.headless) {
    closeHeadless(view)
    return view
  }
  visibleWindow(guest).webContents.send("browser:close", { view })
  const until = Date.now() + 3000
  while (Date.now() < until) {
    if (!openViews().some((g) => g.view === view)) return view
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`${view} did not close — is its window still there?`)
}

// ---- la souris, les images ----------------------------------------------

export async function mouseOn(
  guest: Guest,
  op: MouseOp,
  args: { x: number; y: number; toX?: number; toY?: number; dx?: number; dy?: number }
): Promise<void> {
  await sendMouse(guest, op, args)
  // Un clic peut lancer une navigation : on laisse la page arriver avant qu'on
  // la relise, sinon la lecture suivante est celle de la page d'avant.
  if (changesPage(op)) await waitForLoad(guest.contents, 5)
}

// viewportOf : la page visible en pixels CSS — l'espace où vise la souris.
export async function viewportOf(guest: Guest): Promise<{ width: number; height: number }> {
  const [width, height] = (await guest.contents.executeJavaScript("[innerWidth, innerHeight]", true)) as [number, number]
  return { width, height }
}

// shotJpeg : la page en JPEG, à sa taille CSS (1 pixel d'image = 1 pixel de
// souris, voir shotGeometry), réduite seulement au-delà de `maxWidth`. Une
// capture Retina brute fait deux fois la taille de la page et trompait l'agent
// sur l'échelle ; elle pesait aussi plusieurs Mo pour rien.
//
// `grid` dessine sur la page, le temps de la capture, une grille graduée en
// pixels de page : c'est ce que lit un modèle de vision pour donner une
// position que la souris comprend.
export async function shotJpeg(
  guest: Guest,
  maxWidth: number = BROWSER_SCREENSHOT_WIDTH.default,
  grid = false
): Promise<{ mime: "image/jpeg"; data: string; note: string } & ShotGeometry> {
  let image: NativeImage
  if (grid) {
    await guest.contents.executeJavaScript(gridScript(), true)
    try {
      image = await capturePageOf(guest)
    } finally {
      await guest.contents.executeJavaScript(GRID_REMOVE, true).catch(() => {})
    }
  } else {
    image = await capturePageOf(guest)
  }
  const geometry = shotGeometry(await viewportOf(guest), maxWidth)
  const raw = image.getSize()
  const out = raw.width === geometry.width && raw.height === geometry.height ? image : image.resize({ width: geometry.width, height: geometry.height, quality: "good" })
  return { mime: "image/jpeg", ...geometry, data: out.toJPEG(80).toString("base64"), note: shotNote(geometry) }
}

/** Les coordonnées d'un geste, lues sur une image de `imageWidth`, en pixels de page. */
export async function mouseCoords(
  guest: Guest,
  args: { x: number; y: number; toX?: number; toY?: number },
  imageWidth?: number
): Promise<{ x: number; y: number; toX?: number; toY?: number }> {
  if (!imageWidth) return args
  const { width } = await viewportOf(guest)
  const conv = (v: number | undefined): number | undefined => (v === undefined ? undefined : toPage(v, imageWidth, width))
  return { x: conv(args.x) as number, y: conv(args.y) as number, toX: conv(args.toX), toY: conv(args.toY) }
}

// ---- Home Assistant ------------------------------------------------------

export type HaBrowserContext = {
  all: BrowserWindow[]
  host: BrowserHost
  win: BrowserWindow
  /** Le nom du projet ouvert dans une fenêtre, pour `list`. */
  projectOf: (windowId: number) => string
}

async function pageResult(guest: Guest, match = ""): Promise<Record<string, unknown>> {
  const page = await readPage(guest, match)
  return {
    view: guest.view,
    title: page.title,
    url: page.url,
    headless: guest.headless === true,
    snapshot: snapshotText(page),
  }
}

// haBrowser exécute une commande `browser` de Home Assistant (arguments déjà
// validés par parseBrowserArgs) et rend ce qu'on lui répond.
export async function haBrowser(args: HaBrowserArgs, ctx: HaBrowserContext): Promise<Record<string, unknown>> {
  const { all, host, win } = ctx
  const view = args.view ?? ""

  const served = (): Guest => {
    const guest = pickGuest(all, view)
    if (!guest) throw new Error(missingView(view))
    return serveGuest(guest)
  }

  switch (args.action) {
    case "list":
      return {
        views: listViews().map((v) => ({
          view: v.view,
          title: v.title,
          url: v.url,
          headless: v.headless,
          active: v.active,
          project: ctx.projectOf(v.windowId),
        })),
      }
    case "open":
      return await pageResult(await openPage(all, host, win, { url: args.url, view, headless: args.headless === true, blank: true }))
    case "navigate":
      return await pageResult(await navigateView(all, host, win, { url: args.url, go: args.go, view }))
    case "focus":
      return { focused: focusView(view) }
    case "close":
      return { closed: await closeView(view) }
    case "snapshot":
      return await pageResult(served(), args.match ?? "")
    case "click": {
      const guest = served()
      await clickRef(guest, args.ref ?? "")
      await waitForLoad(guest.contents, 10)
      return await pageResult(guest)
    }
    case "type": {
      const guest = served()
      await typeInto(guest, args.ref ?? "", args.text ?? "", args.submit === true)
      if (args.submit === true) await waitForLoad(guest.contents, 10)
      return await pageResult(guest)
    }
    case "key": {
      const guest = served()
      pressKey(guest, args.key ?? "", args.modifiers ?? [])
      await waitForLoad(guest.contents, 5)
      return await pageResult(guest)
    }
    case "scroll": {
      const guest = served()
      if (args.ref && args.dx === undefined && args.dy === undefined) await revealRef(guest, args.ref)
      else await scrollByPixels(guest, { ref: args.ref, dx: args.dx, dy: args.dy })
      return await pageResult(guest)
    }
    case "mouse": {
      const guest = served()
      const op = args.op as MouseOp
      const at = await mouseCoords(guest, { x: args.x ?? 0, y: args.y ?? 0, toX: args.to_x, toY: args.to_y }, args.image_width)
      await mouseOn(guest, op, { ...at, dx: args.dx, dy: args.dy })
      // Où le geste est vraiment parti, en pixels de page : l'agent voit la
      // conversion au lieu de la supposer.
      const base = { view: guest.view, ok: true, at: { x: at.x, y: at.y, ...(at.toX !== undefined ? { to_x: at.toX, to_y: at.toY } : {}) }, viewport: await viewportOf(guest) }
      return changesPage(op) ? { ...base, ...(await pageResult(guest)) } : base
    }
    case "screenshot": {
      const guest = served()
      return { view: guest.view, ...(await shotJpeg(guest, args.max_width ?? BROWSER_SCREENSHOT_WIDTH.page, args.grid === true)) }
    }
    case "login": {
      // Studio remplit le formulaire avec un mot de passe importé ; l'agent ne
      // reçoit que ce qui a été rempli (main/browserPasswords).
      const guest = served()
      const done = await fillLogin(guest, args.username ?? "", args.submit !== false)
      return { view: guest.view, ...done, ...(await pageResult(guest)) }
    }
    case "logs": {
      const guest = served()
      return {
        view: guest.view,
        console: guest.console.slice(-50),
        requests: guest.requests.filter((r) => r.error || r.status >= 400).slice(-50),
      }
    }
  }
}
