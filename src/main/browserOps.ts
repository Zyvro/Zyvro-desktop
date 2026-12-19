import { BrowserWindow, type NativeImage } from "electron"
import { fitWidth, changesPage, snapshotText, type MouseOp } from "../shared/browserControl"
import { BROWSER_SCREENSHOT_WIDTH, type HaBrowserArgs } from "../shared/homeassistant"
import type { BrowserHost } from "./shots"
import {
  allowed,
  canGo,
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

// shotJpeg : la page en JPEG, ramenée à `maxWidth` de large. Une capture
// d'écran Retina fait 2560 points de large et plusieurs Mo : pour un assistant
// qui regarde, 1024 suffit et tient dans ce qu'un message de Home Assistant peut porter.
export async function shotJpeg(
  guest: Guest,
  maxWidth: number = BROWSER_SCREENSHOT_WIDTH.default
): Promise<{ mime: "image/jpeg"; width: number; height: number; data: string }> {
  const image: NativeImage = await guest.contents.capturePage()
  const size = image.getSize()
  const fit = fitWidth(size.width, size.height, maxWidth)
  const small = fit.width < size.width ? image.resize({ width: fit.width, height: fit.height, quality: "good" }) : image
  const out = small.getSize()
  return { mime: "image/jpeg", width: out.width, height: out.height, data: small.toJPEG(80).toString("base64") }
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
      await mouseOn(guest, op, { x: args.x ?? 0, y: args.y ?? 0, toX: args.to_x, toY: args.to_y, dx: args.dx, dy: args.dy })
      const base = { view: guest.view, ok: true }
      return changesPage(op) ? { ...base, ...(await pageResult(guest)) } : base
    }
    case "screenshot": {
      const guest = served()
      return { view: guest.view, ...(await shotJpeg(guest, args.max_width)) }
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
