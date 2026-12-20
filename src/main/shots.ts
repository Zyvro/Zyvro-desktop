// Un serveur MCP qui photographie l'application.
//
// Pourquoi ici et pas dans le moteur : le moteur sert déjà des outils MCP —
// lister les workflows, en lancer un, lire un résultat — mais c'est un
// processus Go séparé, et il ne peut pas photographier une fenêtre Electron.
// Seul le processus principal peut le faire, donc l'outil vit là où vit la
// fenêtre.
//
// Pourquoi l'ajouter du tout : sans lui, capturer l'app demande de la relancer
// avec un port de débogage distant et de piloter le renderer par CDP. Ça marche
// et c'est une porte ouverte sur la machine pour prendre une image de sa propre
// fenêtre. Ceci demande au processus qui possède déjà la fenêtre.
//
// Ce qu'il ne fait pas : l'écran. `capturePage` ne rend que le contenu de la
// fenêtre de l'application — pas les autres fenêtres, pas le bureau, pas ce qui
// passe devant. C'est une limite du procédé et elle est voulue : un outil qui
// peut lire l'écran d'une machine est un outil dont il faut se méfier, et
// aucune capture de produit n'en a besoin.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { randomBytes } from "node:crypto"
import { JSONRPC_METHOD_NOT_FOUND, negotiateProtocol } from "../shared/mcpversion"
import { ASK_USER_QUESTION, claudeAnswerInput, questionsFromClaude, type AgentQuestion, type QuestionAnswers } from "../shared/questions"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { nativeImage, type BrowserWindow, type NativeImage, type Rectangle, type WebContents } from "electron"
import { blit, pixelRatio, viewScale } from "./overlay"
import {
  TOOL_BROWSER_CLICK,
  TOOL_BROWSER_EVAL,
  TOOL_BROWSER_LOGIN,
  TOOL_BROWSER_KEY,
  TOOL_BROWSER_LOGS,
  TOOL_BROWSER_MOUSE,
  TOOL_BROWSER_OPEN,
  TOOL_BROWSER_READ,
  TOOL_BROWSER_SCROLL,
  TOOL_BROWSER_SET,
  TOOL_BROWSER_SHOT,
  TOOL_BROWSER_TABS,
  TOOL_BROWSER_TYPE,
  TOOL_BROWSER_WAIT,
  clickRef,
  describeViews,
  evalInPage,
  hoverRef,
  listViews,
  overlaysIn,
  pickGuest,
  pressKey,
  readPage,
  scrollPage,
  serveGuest,
  setField,
  shootPage,
  typeInto,
  waitFor,
  waitForLoad,
  type Go,
  type Guest,
} from "./browser"
import { closeView, focusView, missingView, mouseCoords, mouseOn, openPage, shotJpeg, viewportOf } from "./browserOps"
import { MOUSE_OPS, clampNumber, COORD_MAX, WHEEL_MAX, isMouseOp } from "../shared/browserControl"
import { fillLogin } from "./browserPasswords"

export const SHOTS_SERVER = "zyvro-app"
export const TOOL_PERMISSION = "zyvro_permission"
export const TOOL_QUESTIONS = "zyvro_questions"
export const TOOL_SCREENSHOT = "zyvro_screenshot"
export const TOOL_LIST_WINDOWS = "zyvro_list_windows"

export type ShotArgs = {
  /** Laquelle. Absente : celle qui a le focus, sinon la première ouverte. */
  window?: number
  /** Une région de la fenêtre, en pixels logiques. Absente : tout. */
  rect?: Rectangle
  /** Où écrire le fichier. Absent : l'image revient dans la réponse. */
  path?: string
  /** Réduction : 1 rend la taille d'origine, 0.5 la moitié. */
  scale?: number
}

// clampScale garde la réduction dans ce qui a un sens. Un facteur nul rendrait
// une image vide, un facteur énorme demanderait des gigaoctets à un processus
// qui doit aussi afficher l'interface.
export function clampScale(scale: unknown): number {
  const n = typeof scale === "number" && Number.isFinite(scale) ? scale : 1
  return Math.min(2, Math.max(0.1, n))
}

// cleanRect refuse une région qui n'en est pas une plutôt que de la corriger en
// silence : une hauteur négative rendrait une image vide, et personne ne
// saurait pourquoi.
export function cleanRect(raw: unknown): Rectangle | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const r = raw as Record<string, unknown>
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : NaN)
  const rect = { x: num(r.x), y: num(r.y), width: num(r.width), height: num(r.height) }
  if (Object.values(rect).some(Number.isNaN)) return undefined
  if (rect.width <= 0 || rect.height <= 0) return undefined
  return rect as Rectangle
}

// pickWindow choisit la fenêtre à photographier.
//
// L'application peut en avoir plusieurs — un projet par fenêtre — donc en
// nommer une est le cas normal, pas l'exception. Sans indication, celle qui a
// le focus : c'est celle que la personne regarde en le demandant.
export function pickWindow(all: BrowserWindow[], id?: number): BrowserWindow | undefined {
  const open = all.filter((w) => !w.isDestroyed())
  if (typeof id === "number") return open.find((w) => w.id === id)
  return open.find((w) => w.isFocused()) ?? open[0]
}

export function describeWindows(all: BrowserWindow[]): Array<Record<string, unknown>> {
  return all
    .filter((w) => !w.isDestroyed())
    .map((w) => {
      const [width, height] = w.getSize()
      return { id: w.id, title: w.getTitle(), width, height, focused: w.isFocused(), visible: w.isVisible() }
    })
}

export const listWindowsTool = {
  name: TOOL_LIST_WINDOWS,
  description:
    "List what is open in Zyvro Studio: its windows, with their id and size, and the test browser views with their id, address and title. " +
    "Pass a window id to zyvro_screenshot, or a view id to any zyvro_browser_ tool.",
  inputSchema: { type: "object", properties: {} },
  annotations: { title: "List app windows", readOnlyHint: true, openWorldHint: false },
}

export const screenshotTool = {
  name: TOOL_SCREENSHOT,
  description:
    "Take a screenshot of a Zyvro Studio window. Returns the image, or writes it to a file when a path is given. " +
    "It captures the application window only — never the screen, another window, or anything in front of it.",
  inputSchema: {
    type: "object",
    properties: {
      window: {
        type: "number",
        description: "Which window, from zyvro_list_windows. Omit for the focused one.",
      },
      rect: {
        type: "object",
        description: "A region of the window, in logical pixels. Omit for the whole window.",
        properties: {
          x: { type: "number" },
          y: { type: "number" },
          width: { type: "number" },
          height: { type: "number" },
        },
        required: ["x", "y", "width", "height"],
      },
      path: {
        type: "string",
        description: "Write the PNG here instead of returning it. An existing file is replaced.",
      },
      scale: { type: "number", description: "Scale the result, 0.1 to 2. Default 1." },
    },
  },
  annotations: {
    title: "Screenshot the app",
    // Elle ne change rien à l'état du produit — sauf quand on lui donne un
    // chemin, et c'est alors le seul effet qu'elle a.
    readOnlyHint: true,
    openWorldHint: false,
  },
}

export type ShotResult = { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }

// ---- le navigateur de test ---------------------------------------------
//
// Six outils, et pas un de plus : ouvrir, lire, cliquer, écrire, photographier,
// relire les journaux. C'est la boucle entière de « vérifie que ma page
// marche », et chaque outil de plus est un outil que le modèle doit choisir.
//
// La lecture rend du texte plutôt qu'une image : une capture coûte des milliers
// de jetons et ne dit pas ce qui est cliquable. Elle nomme les éléments (`e1`,
// `e2`…), et c'est par ces noms qu'on clique — donc une page qui a changé rend
// des noms qui ne désignent plus rien, ce qui est exactement ce qu'il faut
// qu'il arrive.

export const browserOpenTool = {
  name: TOOL_BROWSER_OPEN,
  description:
    "Open a page in Zyvro Studio's own test browser — a tab inside the IDE, with its own session, so it never touches the user's own browser. " +
    "It is signed in only where the user signed in inside it, or to the sites they imported from Chrome, Brave or Arc in Settings › Browser; when a page asks to sign in, ask the user to import their sign-ins there rather than typing a password. " +
    "Any http or https address, unless the project narrows it with a .zyvro/browser.json allow list. " +
    "Pass go instead of url to move through this tab's history.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      url: { type: "string", description: "http or https address to open." },
      go: { type: "string", enum: ["back", "forward", "reload"], description: "Move in history instead of opening an address." },
      wait_seconds: { type: "number", description: "How long to wait for the page to finish loading. Default 15." },
      headless: {
        type: "boolean",
        description:
          "Open it without a tab: nothing appears in the editor, the page lives in the background (1280x800) and is listed in the sidebar's Browser section as headless. " +
          "Same session and same tools — read, click, mouse, screenshot. Reuses the headless view you name in view, else makes a new one. Default false.",
      },
    },
  },
  annotations: { title: "Open a page", readOnlyHint: false, openWorldHint: true },
}

export const browserReadTool = {
  name: TOOL_BROWSER_READ,
  description:
    "Read the page open in the test browser: its address, title, visible text, and the elements you can click or type into, each with a ref like e12. " +
    "Read again after anything that changes the page — the refs belong to the page as it was.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      match: {
        type: "string",
        description: "Only return elements whose text, value or link contains this. Cheaper than reading a whole catalogue page.",
      },
    },
  },
  annotations: { title: "Read the page", readOnlyHint: true, openWorldHint: false },
}

export const browserClickTool = {
  name: TOOL_BROWSER_CLICK,
  description:
    "Click an element in the test browser by the ref zyvro_browser_read gave it. Sends a real mouse click, so focus and hover handlers run. " +
    "Set hover to only move the pointer onto it, which is what opens a menu that appears on hover.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      ref: { type: "string", description: "An element ref from zyvro_browser_read, such as e7." },
      hover: { type: "boolean", description: "Move the pointer onto it without clicking. Default false." },
    },
    required: ["ref"],
  },
  annotations: { title: "Click", readOnlyHint: false, openWorldHint: false },
}

export const browserKeyTool = {
  name: TOOL_BROWSER_KEY,
  description:
    "Press a key in the test browser: Escape, Tab, Enter, ArrowDown, Backspace, or a character with modifiers. " +
    "It goes to whatever has focus, so click the field first when it matters.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      key: { type: "string", description: "Escape, Tab, Enter, ArrowDown, Backspace, a, …" },
      modifiers: {
        type: "array",
        items: { type: "string" },
        description: "shift, control, alt, meta — anything else is ignored rather than refused.",
      },
    },
    required: ["key"],
  },
  annotations: { title: "Press a key", readOnlyHint: false, openWorldHint: false },
}

export const browserScrollTool = {
  name: TOOL_BROWSER_SCROLL,
  description:
    "Scroll the page in the test browser, or an element of it. Needed to photograph what is further down, and to trigger what only loads on approach — an infinite list stays empty for whoever never scrolls.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      ref: { type: "string", description: "Scroll inside this element instead of the page." },
      direction: { type: "string", enum: ["up", "down"], description: "Default down." },
      amount: { type: "number", description: "Pixels. Default 600." },
    },
  },
  annotations: { title: "Scroll", readOnlyHint: false, openWorldHint: false },
}

export const browserSetTool = {
  name: TOOL_BROWSER_SET,
  description:
    "Set a field the keyboard cannot reach: choose in a dropdown by its option text, or put a checkbox in a state. " +
    "Say what you want it to be, not what to toggle — a checkbox set twice must end up where you asked.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      ref: { type: "string", description: "An element ref from zyvro_browser_read." },
      text: { type: "string", description: "For a select: the option's text. For a field: the value to put in it." },
      checked: { type: "boolean", description: "For a checkbox or a radio." },
    },
    required: ["ref"],
  },
  annotations: { title: "Set a field", readOnlyHint: false, openWorldHint: false },
}

export const browserWaitTool = {
  name: TOOL_BROWSER_WAIT,
  description:
    "Wait until a text or an element appears in the test browser — or disappears, with gone. " +
    "This is the cure for acting before the page is ready, which is the one real cause of flaky checks.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      text: { type: "string", description: "Wait for this text to appear in the page." },
      ref: { type: "string", description: "Wait for this element, from a previous read." },
      gone: { type: "boolean", description: "Wait for it to disappear instead. Default false." },
      seconds: { type: "number", description: "How long to wait before giving up. Default 10, at most 60." },
    },
  },
  annotations: { title: "Wait for", readOnlyHint: true, openWorldHint: false },
}

export const browserEvalTool = {
  name: TOOL_BROWSER_EVAL,
  description:
    "Run a JavaScript expression in the page and return what it evaluates to, as JSON. The way out when no other tool fits — reading a computed style, a global the app exposes, the contents of a canvas.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      expression: { type: "string", description: "A JavaScript expression, not a statement." },
    },
    required: ["expression"],
  },
  annotations: { title: "Evaluate", readOnlyHint: false, openWorldHint: false },
}

export const browserTypeTool = {
  name: TOOL_BROWSER_TYPE,
  description: "Type into a field in the test browser. The field's current contents are replaced. Set submit to press Enter afterwards.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      ref: { type: "string", description: "An element ref from zyvro_browser_read." },
      text: { type: "string" },
      submit: { type: "boolean", description: "Press Enter after typing. Default false." },
    },
    required: ["ref", "text"],
  },
  annotations: { title: "Type", readOnlyHint: false, openWorldHint: false },
}

export const browserShotTool = {
  name: TOOL_BROWSER_SHOT,
  description: "Screenshot the page in the test browser. Returns the image, or writes it to a file when a path is given.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      path: { type: "string", description: "Write the PNG here instead of returning it." },
      ref: { type: "string", description: "Frame on this element instead of the whole page." },
      grid: {
        type: "boolean",
        description: "Draw a grid labelled in page (mouse) coordinates on the screenshot, to aim zyvro_browser_mouse precisely. Default false.",
      },
    },
  },
  annotations: { title: "Screenshot the page", readOnlyHint: true, openWorldHint: false },
}

export const browserLogsTool = {
  name: TOOL_BROWSER_LOGS,
  description:
    "The console messages and the failed requests of the page in the test browser, since it was last loaded. " +
    "This is what a broken page says about itself, and it is usually the answer.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      pattern: { type: "string", description: "Only lines matching this regular expression. A console can be noisy." },
      requests: { type: "boolean", description: "Include every request, not only the ones that failed. Default false." },
    },
  },
  annotations: { title: "Console and failed requests", readOnlyHint: true, openWorldHint: false },
}

export const browserMouseTool = {
  name: TOOL_BROWSER_MOUSE,
  description:
    "Move or click the mouse in the test browser at page coordinates, for what a ref cannot reach: a canvas, a map, a slider, a drag-and-drop, a context menu. " +
    "x and y are CSS pixels in the visible viewport, from its top-left corner — (0,0) is not the top of the whole page. Take a screenshot to find them.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      op: {
        type: "string",
        enum: [...MOUSE_OPS],
        description:
          "move (hover), click, double_click, right_click, down / up (hold and release the left button), drag (from x,y to to_x,to_y), wheel (scroll by dx,dy pixels; dy > 0 goes down).",
      },
      x: { type: "number", description: "Horizontal position, CSS pixels." },
      y: { type: "number", description: "Vertical position, CSS pixels." },
      to_x: { type: "number", description: "For drag: where to release, horizontal." },
      to_y: { type: "number", description: "For drag: where to release, vertical." },
      dx: { type: "number", description: "For wheel: horizontal pixels." },
      dy: { type: "number", description: "For wheel: vertical pixels." },
      image_width: {
        type: "number",
        description: "If x,y (and to_x,to_y) were read on an image of another size than the page, its width: they are converted to page pixels. Screenshots from zyvro_browser_screenshot are already at page scale.",
      },
    },
    required: ["op", "x", "y"],
  },
  annotations: { title: "Mouse", readOnlyHint: false, openWorldHint: false },
}

export const browserTabsTool = {
  name: TOOL_BROWSER_TABS,
  description:
    "List the browser views — tabs the user can see and headless ones — with title, address, headless and active; bring a tab to the front (focus); or close a view. " +
    "A headless view has no tab to focus.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "focus", "close"], description: "Default list." },
      view: { type: "string", description: "For focus and close: the view id, such as browser:2 or headless:1." },
    },
  },
  annotations: { title: "Browser tabs", readOnlyHint: false, openWorldHint: false },
}

export const browserLoginTool = {
  name: TOOL_BROWSER_LOGIN,
  description:
    "Sign in on the page shown, with a password the user imported from Chrome (Settings › Browser). Studio finds the sign-in fields and types the username and password itself; you never see the password, only what was filled. " +
    "Only the site the password was saved for. On a two-step sign-in (username first), call it on each step. Never ask the user for a password: if none is saved, ask them to import or to sign in themselves.",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "string",
        description: "Which browser view, when several are open — an id from zyvro_list_windows, such as browser:2.",
      },
      username: { type: "string", description: "Which saved account, when there are several for the site (the error lists them)." },
      submit: { type: "boolean", description: "Press Enter after filling. Default true." },
    },
  },
  annotations: { title: "Sign in", readOnlyHint: false, openWorldHint: false },
}

export const BROWSER_TOOLS = [
  browserOpenTool,
  browserReadTool,
  browserClickTool,
  browserTypeTool,
  browserKeyTool,
  browserSetTool,
  browserScrollTool,
  browserWaitTool,
  browserShotTool,
  browserLogsTool,
  browserEvalTool,
  browserMouseTool,
  browserTabsTool,
  browserLoginTool,
]

// BrowserHost est ce que le serveur ne peut pas savoir tout seul : où est le
// projet ouvert (pour sa liste d'origines) et comment demander au rendu
// d'ouvrir l'onglet. Absent, les outils du navigateur ne sont pas annoncés :
// un serveur qui annonce un outil qu'il ne peut pas rendre fait perdre un tour
// à chaque agent qui l'essaie.
// ---- la permission demandée --------------------------------------------
//
// La CLI de claude, en mode impression, ne peut poser aucune question : elle
// demande la permission d'écrire, personne ne répond, et l'agent rend « you
// haven't granted it yet » pour un fichier du dossier qu'on vient de lui
// ouvrir. Elle sait pourtant router ses questions vers un outil MCP.
//
// Cet outil est celui-là. Il ne décide de rien : il fait remonter la demande
// dans le panneau, avec deux boutons, et rend ce que la personne a répondu.
export const permissionTool = {
  name: TOOL_PERMISSION,
  description:
    "Ask the person for permission to use a tool. Zyvro Studio shows the request in its agent panel and returns their answer. " +
    "This is the permission prompt tool — it is called by the CLI, not by you.",
  inputSchema: {
    type: "object",
    properties: {
      tool_name: { type: "string", description: "The tool that needs permission." },
      input: { type: "object", description: "What it would be called with." },
      tool_use_id: { type: "string" },
    },
    required: ["tool_name", "input"],
  },
  annotations: { title: "Ask permission", readOnlyHint: true, openWorldHint: false },
}

// Le même contrat, pour les niveaux qui ne demandent rien. La CLI y envoie ses
// questions (AskUserQuestion) et, rarement, une action que le niveau refuse
// déjà — sortir du projet en « Project ». Les questions montent au panneau ;
// le reste est refusé ici, comme le faisait `--permission-prompts none`.
export const questionsTool = {
  ...permissionTool,
  name: TOOL_QUESTIONS,
  description:
    "Ask the person the agent's questions. Zyvro Studio shows them as a form in its agent panel and returns the answers; " +
    "any other permission request is refused. This is the permission prompt tool — it is called by the CLI, not by you.",
  annotations: { title: "Ask the person", readOnlyHint: true, openWorldHint: false },
}

// AskHost : comment la question atteint la personne. Le serveur ne sait pas
// dessiner, et le panneau ne sait pas écouter un socket.
//
// `questions` présent : c'est un formulaire, et la réponse porte `answers`.
export type AskHost = (request: {
  tool: string
  input: Record<string, unknown>
  id: string
  questions?: AgentQuestion[]
}) => Promise<AskAnswer>

export type AskAnswer = { allow: boolean; message?: string; answers?: QuestionAnswers }

export type BrowserHost = {
  /** Ouvre (ou révèle) un onglet navigateur et rend la vue quand elle répond.
   *  `view` nomme laquelle : un identifiant, « new », ou rien pour celle qui est
   *  déjà ouverte. */
  open: (win: BrowserWindow, view?: string) => Promise<Guest>
  /** Le dossier du projet de cette fenêtre, pour `.zyvro/browser.json`. */
  projectDir: (win: BrowserWindow) => string | null
}

function text(value: string): ShotResult {
  return { content: [{ type: "text", text: value }] }
}

async function browserCall(
  name: string,
  args: Record<string, unknown>,
  all: BrowserWindow[],
  host: BrowserHost
): Promise<ShotResult> {
  const win = pickWindow(all)
  if (!win) throw new Error("Zyvro Studio is not open")

  // Quelle vue. Nommée, c'est celle-là ; sans nom, celle qu'on vient de servir,
  // parce qu'un agent qui ouvre une page puis la lit parle évidemment de
  // celle-là. Plusieurs vues sans cette mémoire, et le deuxième appel partirait
  // ailleurs sans que rien ne le dise.
  const view = typeof args.view === "string" ? args.view.trim() : ""

  // L'ouverture est le seul outil qui peut créer la vue ; les autres parlent de
  // la page ouverte, et dire « ouvrez-en une » est plus utile que d'en ouvrir
  // une vide.
  if (name === TOOL_BROWSER_OPEN) {
    const go = typeof args.go === "string" ? (args.go as Go) : undefined
    const guest = await openPage(all, host, win, {
      url: typeof args.url === "string" ? args.url : "",
      go,
      view,
      headless: args.headless === true,
      wait: typeof args.wait_seconds === "number" ? args.wait_seconds : 15,
    })
    return text(await describe(guest))
  }

  // Les vues, pas une page : lister, montrer un onglet, fermer une vue.
  if (name === TOOL_BROWSER_TABS) {
    const action = typeof args.action === "string" ? args.action : "list"
    if (action === "list") return text(JSON.stringify({ views: listViews().map(({ windowId: _w, ...v }) => v) }, null, 1))
    if (!view) throw new Error(`say which view to ${action} — ${missingView("")}`)
    if (action === "focus") return text(`${focusView(view)} is now the active tab`)
    if (action === "close") return text(`closed ${await closeView(view)}`)
    throw new Error(`no such action: ${action} — list, focus or close`)
  }

  const guest = pickGuest(all, view)
  if (!guest) throw new Error(missingView(view))
  serveGuest(guest)

  switch (name) {
    case TOOL_BROWSER_READ:
      return text(JSON.stringify(await readPage(guest, typeof args.match === "string" ? args.match : ""), null, 1))
    case TOOL_BROWSER_CLICK: {
      const ref = String(args.ref ?? "")
      if (args.hover === true) {
        await hoverRef(guest, ref)
        return text(`the pointer is on ${ref} — read the page, a menu may have opened`)
      }
      const at = await clickRef(guest, ref)
      await waitForLoad(guest.contents, 10)
      return text(`clicked ${ref} at ${at.x},${at.y} — the page may have changed, read it again`)
    }
    case TOOL_BROWSER_TYPE:
      await typeInto(guest, String(args.ref ?? ""), String(args.text ?? ""), args.submit === true)
      if (args.submit === true) await waitForLoad(guest.contents, 10)
      return text(`typed into ${args.ref}${args.submit === true ? " and pressed Enter" : ""}`)
    case TOOL_BROWSER_KEY: {
      const key = String(args.key ?? "")
      if (!key) throw new Error("say which key")
      pressKey(guest, key, Array.isArray(args.modifiers) ? args.modifiers.map(String) : [])
      await waitForLoad(guest.contents, 5)
      return text(`pressed ${key}`)
    }
    case TOOL_BROWSER_MOUSE: {
      if (!isMouseOp(args.op)) throw new Error(`say which op: ${MOUSE_OPS.join(", ")}`)
      const x = clampNumber(args.x, 0, COORD_MAX)
      const y = clampNumber(args.y, 0, COORD_MAX)
      if (x === null || y === null) throw new Error("say where: x and y, in CSS pixels from the top-left of the visible page")
      const to = { toX: clampNumber(args.to_x, 0, COORD_MAX) ?? undefined, toY: clampNumber(args.to_y, 0, COORD_MAX) ?? undefined }
      if (args.op === "drag" && (to.toX === undefined || to.toY === undefined)) throw new Error("a drag needs to_x and to_y")
      const wheel = { dx: clampNumber(args.dx, -WHEEL_MAX, WHEEL_MAX) ?? undefined, dy: clampNumber(args.dy, -WHEEL_MAX, WHEEL_MAX) ?? undefined }
      if (args.op === "wheel" && wheel.dx === undefined && wheel.dy === undefined) throw new Error("a wheel needs dx or dy")
      const imageWidth = clampNumber(args.image_width, 16, 8192) ?? undefined
      const at = await mouseCoords(guest, { x, y, ...to }, imageWidth)
      await mouseOn(guest, args.op, { ...at, ...wheel })
      const vp = await viewportOf(guest)
      return text(
        `${args.op} at ${Math.round(at.x)},${Math.round(at.y)}${at.toX !== undefined ? ` to ${Math.round(at.toX)},${Math.round(at.toY ?? 0)}` : ""} ` +
          `(page ${vp.width}x${vp.height}) — the page may have changed, read it again`
      )
    }
    case TOOL_BROWSER_SET: {
      const done = await setField(guest, String(args.ref ?? ""), {
        text: typeof args.text === "string" ? args.text : undefined,
        checked: typeof args.checked === "boolean" ? args.checked : undefined,
      })
      return text(`${args.ref}: ${done}`)
    }
    case TOOL_BROWSER_SCROLL: {
      const where = await scrollPage(guest, {
        ref: typeof args.ref === "string" ? args.ref : undefined,
        direction: args.direction === "up" ? "up" : "down",
        amount: typeof args.amount === "number" ? args.amount : undefined,
      })
      return text(`at ${where.y} of ${where.height}`)
    }
    case TOOL_BROWSER_WAIT:
      return text(
        await waitFor(guest, {
          text: typeof args.text === "string" ? args.text : undefined,
          ref: typeof args.ref === "string" ? args.ref : undefined,
          gone: args.gone === true,
          seconds: typeof args.seconds === "number" ? args.seconds : undefined,
        })
      )
    case TOOL_BROWSER_LOGIN: {
      const done = await fillLogin(guest, typeof args.username === "string" ? args.username.trim() : "", args.submit !== false)
      return text(JSON.stringify(done, null, 1))
    }
    case TOOL_BROWSER_EVAL: {
      const answer = await evalInPage(guest, String(args.expression ?? "null"))
      return text(JSON.stringify(answer, null, 1) ?? "undefined")
    }
    case TOOL_BROWSER_SHOT: {
      const shot = await shootPage(
        guest,
        typeof args.path === "string" ? args.path : undefined,
        typeof args.ref === "string" ? args.ref : undefined
      )
      if (shot.file) return text(`Wrote the page to ${shot.file}`)
      // Sans cadrage, l'image rendue est celle de shotJpeg : à la taille CSS de
      // la page, pour que ce qu'on y lit soit ce que la souris vise (une capture
      // Retina brute fait le double et envoyait les clics hors de la page).
      if (typeof args.ref !== "string" || !args.ref) {
        const page = await shotJpeg(guest, 2048, args.grid === true)
        return {
          content: [
            { type: "image", data: page.data, mimeType: page.mime },
            { type: "text", text: page.note },
          ],
        }
      }
      return { content: [{ type: "image", data: shot.png.toString("base64"), mimeType: "image/png" }] }
    }
    case TOOL_BROWSER_LOGS: {
      // Le filtre est une expression régulière parce qu'une console est
      // bavarde : chercher « \[MyApp\] » coûte une lecture au lieu de deux cents
      // lignes. Une expression illisible ne fait pas échouer l'outil — elle
      // devient du texte à chercher tel quel.
      const raw = typeof args.pattern === "string" ? args.pattern.trim() : ""
      let keep: (line: string) => boolean = () => true
      if (raw) {
        try {
          const rx = new RegExp(raw, "i")
          keep = (line) => rx.test(line)
        } catch {
          keep = (line) => line.toLowerCase().includes(raw.toLowerCase())
        }
      }
      return text(
        JSON.stringify(
          {
            console: guest.console.filter((line) => keep(`${line.level} ${line.text}`)),
            failed: guest.requests.filter((r) => (r.error || r.status >= 400) && keep(r.url)),
            ...(args.requests === true ? { requests: guest.requests.filter((r) => keep(r.url)) } : {}),
          },
          null,
          1
        )
      )
    }
  }
  throw new Error(`no such tool: ${name}`)
}

// describe : ce qu'on répond après une navigation. Le titre et l'adresse — qui
// disent tout de suite si on est où on croyait — et de quoi décider du geste
// suivant sans relire la page entière.
async function describe(guest: Guest): Promise<string> {
  const page = await readPage(guest)
  return (
    `${guest.view ? `${guest.view}: ` : ""}${page.title || "(no title)"} — ${page.url}\n` +
    `${page.elements.length} elements to click or type into` +
    `${page.more_below ? ", and more below the fold" : ""}. Read it for the text.`
  )
}

// shoot : la photo de la fenêtre, vues natives comprises.
//
// `capturePage` ne rend que le HTML. Les outils de développement du navigateur
// de test sont une vue native posée par-dessus la page — Electron ne branche
// son inspecteur sur rien d'autre — et la capture rendait donc un trou à leur
// place : le fond de l'application, sans un mot pour le dire. On les
// photographie séparément et on les recolle là où elles sont dessinées.
//
// Si quoi que ce soit ne se comprend pas — une image dans une autre unité, une
// vue qui refuse la photo — on rend la capture sans elle : une image
// incomplète vaut mieux qu'une image fausse.
// shootView : la photo d'une vue native.
//
// `capturePage` refuse le front-end des outils de développement — « Current
// display surface not available for capture ». C'est une surface qu'Electron ne
// sait pas capturer, et la seule erreur qu'on obtienne ; rien ne dit quoi faire
// à la place.
//
// Le protocole de débogage, lui, la rend : c'est le même Chromium, la même
// image, par une autre porte. On s'y branche le temps de la photo et on s'en
// détache tout de suite — un débogueur laissé attaché ralentit la page et prend
// la place de celui qui voudrait s'y brancher ensuite.
export async function shootView(contents: WebContents): Promise<NativeImage | null> {
  try {
    return await contents.capturePage()
  } catch {
    // La porte de derrière.
  }
  let mine = false
  try {
    if (!contents.debugger.isAttached()) {
      contents.debugger.attach("1.3")
      mine = true
    }
    const shot = (await contents.debugger.sendCommand("Page.captureScreenshot", { format: "png" })) as {
      data?: string
    }
    if (!shot?.data) return null
    return nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"))
  } catch {
    return null
  } finally {
    if (mine) {
      try {
        contents.debugger.detach()
      } catch {
        // Déjà parti avec la vue.
      }
    }
  }
}

async function shoot(win: BrowserWindow, rect: Rectangle | undefined): Promise<NativeImage> {
  const image = await win.webContents.capturePage(rect)
  const overlays = overlaysIn(win.id)
  if (overlays.length === 0) return image

  const size = image.getSize()
  const data = image.toBitmap()
  const ratio = pixelRatio(data.length, size.width, size.height)
  if (ratio === 0) return image
  const width = size.width * ratio
  const height = size.height * ratio

  // L'image est en pixels, les vues se placent en points.
  const origin = rect ?? { x: 0, y: 0 }
  const across = rect ? rect.width : win.getContentSize()[0]
  const scale = viewScale(width, across)
  if (scale === 0) return image

  let posed = 0
  for (const overlay of overlays) {
    const patch = await shootView(overlay.contents)
    if (!patch) continue
    const shape = patch.getSize()
    const bytes = patch.toBitmap()
    const own = pixelRatio(bytes.length, shape.width, shape.height)
    if (own === 0) continue
    posed += blit(
      { data, width, height },
      { data: bytes, width: shape.width * own, height: shape.height * own },
      (overlay.bounds.x - origin.x) * scale,
      (overlay.bounds.y - origin.y) * scale
    )
  }
  if (posed === 0) return image
  return nativeImage.createFromBitmap(data, { width, height })
}

// takeShot capture et rend ce que le protocole attend.
export async function takeShot(all: BrowserWindow[], args: ShotArgs): Promise<ShotResult> {
  const win = pickWindow(all, args.window)
  if (!win) {
    const open = describeWindows(all)
    throw new Error(
      open.length === 0
        ? "no window to capture: Zyvro Studio is not open"
        : `no window with id ${args.window}. Open: ${open.map((w) => `${w.id} (${w.title})`).join(", ")}`
    )
  }
  const rect = cleanRect(args.rect)
  let image = await shoot(win, rect)

  const scale = clampScale(args.scale)
  if (scale !== 1) {
    const size = image.getSize()
    image = image.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale) })
  }
  const png = image.toPNG()

  const target = typeof args.path === "string" ? args.path.trim() : ""
  if (target) {
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, png)
    const { width, height } = image.getSize()
    return { content: [{ type: "text", text: `Wrote ${width}×${height} to ${target}` }] }
  }
  return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }] }
}

// askPermission : la question, la réponse, et la forme que la CLI attend.
//
// Le contrat est le sien : un seul contenu texte, du JSON dedans, `allow` avec
// l'entrée éventuellement corrigée ou `deny` avec une raison. Une réponse d'une
// autre forme est lue comme un refus, sans rien dire — d'où le test qui la
// vérifie mot pour mot.
//
// AskUserQuestion passe par le même outil, mais ce n'est pas une permission :
// la personne remplit un formulaire, et ses réponses repartent dans l'entrée
// (`updatedInput.answers`). `questionsOnly` : l'outil des niveaux qui ne
// demandent rien, qui refuse tout ce qui n'est pas une question.
export async function askPermission(ask: AskHost, args: Record<string, unknown>, questionsOnly = false): Promise<ShotResult> {
  const tool = String(args.tool_name ?? "a tool")
  const input = (args.input ?? {}) as Record<string, unknown>
  const id = String(args.tool_use_id ?? "")
  const questions = tool === ASK_USER_QUESTION ? questionsFromClaude(input) : null
  let payload: Record<string, unknown>
  if (questions) {
    const answer = await ask({ tool, input, id, questions })
    payload =
      answer.allow && answer.answers
        ? { behavior: "allow", updatedInput: claudeAnswerInput(input, questions, answer.answers) }
        : { behavior: "deny", message: answer.message || "The person did not answer your questions." }
  } else if (questionsOnly) {
    payload = { behavior: "deny", message: `${tool} needs permission, and the current permission level does not grant it.` }
  } else {
    const answer = await ask({ tool, input, id })
    payload = answer.allow
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: answer.message || `${tool} was not allowed` }
  }
  return { content: [{ type: "text", text: JSON.stringify(payload) }] }
}

// captureRegion prend la photo et s'arrête là.
//
// Elle ne décide plus quoi en faire : la capture ouvre une fenêtre qui demande
// — garder, ou partager — et ces deux-là sont des gestes différents, avec des
// conséquences différentes. L'un reste sur la machine, l'autre publie.
export async function captureRegion(win: BrowserWindow | undefined, rect: unknown): Promise<Buffer> {
  if (!win || win.isDestroyed()) throw new Error("no window to capture")
  const region = cleanRect(rect)
  if (!region) throw new Error("that is not a region")
  const image = await shoot(win, region)
  return image.toPNG()
}

// saveShot écrit la capture et l'ouvre.
export function saveShot(png: Buffer, place: { dir: string; open: (file: string) => void; label?: string }): string {
  const file = path.join(place.dir, shotName(place.label))
  mkdirSync(place.dir, { recursive: true })
  writeFileSync(file, png)
  place.open(file)
  return file
}

// shareShot dépose la capture sur le service et rend le lien.
//
// Il n'y a pas de route nouvelle pour ça : `/api/uploads` range déjà une image
// pour un compte et `/content/…` la sert sans demander qui vous êtes. Une
// seconde façon de téléverser une image serait une seconde façon de se tromper.
//
// Et c'est pour ça qu'il faut un compte : ce lien est public, donc ce qui le
// dépose doit avoir un nom. Un dépôt anonyme ferait de ce serveur un
// hébergeur de fichiers pour n'importe qui.
export async function shareShot(
  png: Buffer,
  label: string,
  post: (path: string, init: { method: string; body: FormData }) => Promise<unknown>
): Promise<string> {
  const form = new FormData()
  form.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), shotName(label))
  const answer = (await post("/api/uploads", { method: "POST", body: form })) as { url?: unknown }
  const url = typeof answer?.url === "string" ? answer.url.trim() : ""
  if (!url) throw new Error("the server accepted the image but returned no link")
  return url
}

// shotName : la zone et l'heure, dans un nom qu'on peut trier.
//
// Un nom fixe écraserait la capture précédente, et c'est toujours celle qu'on
// voulait garder.
export function shotName(label?: string, now: Date = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-")
  const zone = (label ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
  return `zyvro-${zone ? `${zone}-` : ""}${stamp}.png`
}

// ---- le transport ------------------------------------------------------
//
// Le même que celui du moteur : JSON-RPC sur une requête HTTP, un jeton en
// en-tête. Il écoute sur la boucle locale et sur un port que le système
// choisit, donc rien de tout ceci n'est joignable depuis une autre machine.

type Handle = { origin: string; token: string; close: () => void }

let running: Handle | null = null

export function shotsEndpoint(): Handle | null {
  return running
}

export async function startShotsServer(
  windows: () => BrowserWindow[],
  browser?: BrowserHost,
  ask?: AskHost
): Promise<Handle> {
  if (running) return running
  const token = randomBytes(24).toString("hex")

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res, token, windows, browser, ask)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0

  running = {
    origin: `http://127.0.0.1:${port}`,
    token,
    close: () => {
      server.close()
      running = null
    },
  }
  return running
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  windows: () => BrowserWindow[],
  browser?: BrowserHost,
  ask?: AskHost
): Promise<void> {
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401).end(JSON.stringify({ error: "unauthorized" }))
    return
  }

  // Un GET, c'est un client qui demande le flux d'événements que le transport
  // MCP prévoit pour les messages allant du serveur vers lui. Ce serveur n'en
  // ouvre pas, et la spécification dit comment le dire : 405.
  //
  // Il répondait 404, ce qui ne veut pas du tout la même chose — « cette
  // adresse n'existe pas » plutôt que « pas de flux ici ». Le client de claude
  // s'en accommodait, celui de Qwen Code en concluait qu'il n'y avait pas de
  // serveur et se déconnectait : « MCP server(s) failed to start: zyvro-app.
  // Continuing with built-in tools. » Continuing, justement — le tour se
  // déroulait, et l'agent n'avait ni la capture d'écran, ni le navigateur, ni
  // l'outil par lequel il demande une permission.
  //
  // Trouvé en comparant les deux serveurs sur la même poignée de main : le
  // démon du projet, lui, répondait déjà 405.
  if (req.method === "GET") {
    res
      .writeHead(405, { "Content-Type": "application/json", Allow: "POST" })
      .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "no event stream here" } }))
    return
  }

  let body = ""
  for await (const chunk of req) body += chunk
  let msg: { id?: unknown; method?: string; params?: { name?: string; arguments?: ShotArgs & Record<string, unknown> } }
  try {
    msg = JSON.parse(body || "{}")
  } catch {
    res.writeHead(400).end(JSON.stringify({ error: "bad json" }))
    return
  }

  const reply = (result: unknown) =>
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }))

  try {
    switch (msg.method) {
      case "initialize":
        reply({
          // La version demandée quand on la parle, la plus récente sinon. En
          // dur, c'était `2024-11-05` : le client de Qwen Code demandait
          // `2025-06-18` et se déconnectait sans un mot.
          protocolVersion: negotiateProtocol((msg.params as { protocolVersion?: unknown } | undefined)?.protocolVersion),
          capabilities: { tools: {} },
          serverInfo: { name: SHOTS_SERVER, version: "1" },
        })
        return
      case "notifications/initialized":
        res.writeHead(202).end()
        return
      case "tools/list":
        reply({
          tools: [listWindowsTool, screenshotTool, ...(browser ? BROWSER_TOOLS : []), ...(ask ? [permissionTool, questionsTool] : [])],
        })
        return
      case "tools/call": {
        switch (msg.params?.name) {
          case TOOL_LIST_WINDOWS:
            reply({
              content: [
                {
                  type: "text",
                  // Les fenêtres et les vues ensemble : c'est une seule question
                  // — « qu'est-ce qui est ouvert ? » — et deux outils pour y
                  // répondre en feraient un que personne n'appelle.
                  text: JSON.stringify(
                    { windows: describeWindows(windows()), ...(browser ? { browser_views: describeViews() } : {}) },
                    null,
                    1
                  ),
                },
              ],
            })
            return
          case TOOL_SCREENSHOT:
            reply(await takeShot(windows(), msg.params?.arguments ?? {}))
            return
          case TOOL_PERMISSION: {
            if (!ask) throw new Error("this window cannot ask anyone")
            const args = (msg.params?.arguments ?? {}) as Record<string, unknown>
            reply(await askPermission(ask, args))
            return
          }
          case TOOL_QUESTIONS: {
            if (!ask) throw new Error("this window cannot ask anyone")
            const args = (msg.params?.arguments ?? {}) as Record<string, unknown>
            reply(await askPermission(ask, args, true))
            return
          }
          default:
            if (browser && BROWSER_TOOLS.some((t) => t.name === msg.params?.name)) {
              reply(
                await browserCall(
                  String(msg.params?.name),
                  (msg.params?.arguments ?? {}) as Record<string, unknown>,
                  windows(),
                  browser
                )
              )
              return
            }
            throw new Error(`no such tool: ${msg.params?.name}`)
        }
      }
      default:
        // Une méthode qu'on ne sert pas est une erreur JSON-RPC, pas une
        // erreur de transport.
        //
        // C'était `404 {"error":"unknown method …"}`, et c'est ce qui rendait ce
        // serveur inutilisable depuis Qwen Code. Après s'être connecté, son
        // client demande `prompts/list` puis `resources/list` — deux méthodes
        // que ce serveur ne sert pas, puisqu'il n'offre que des outils. Il
        // recevait un 404 sans corps JSON-RPC, en concluait que l'endpoint
        // n'existait pas, et marquait le serveur déconnecté :
        //
        //   [MCP] MCP ERROR (zyvro-app): Error POSTing to endpoint:
        //   {"error":"unknown method prompts/list"}
        //
        // Le client de claude s'en accommodait, donc rien ne se voyait de ce
        // côté — sauf « Continuing with built-in tools » au milieu d'une sortie,
        // et un agent qwen sans capture d'écran, sans navigateur et sans l'outil
        // par lequel il demande une permission.
        //
        // Le démon du projet, lui, répondait déjà `-32601`. C'est sa réponse
        // qu'on reprend : un serveur, une façon de dire non.
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id ?? null,
            error: { code: JSONRPC_METHOD_NOT_FOUND, message: `method not found: ${msg.method}` },
          })
        )
    }
  } catch (err) {
    // Une erreur d'outil se rend dans le résultat, pas dans le code HTTP : le
    // client doit pouvoir la lire et la montrer au modèle.
    res.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] },
      })
    )
  }
}
