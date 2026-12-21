import { app, BrowserWindow, dialog, Menu, nativeImage, screen, session, shell } from "electron"
import path from "node:path"
import { askHost, browserHost, registerIpc, disposeWorkspace, setStudioOpener, workspaceFor } from "./ipc"
import { startShotsServer } from "./shots"
import { BROWSER_PARTITION, livePages, noteRequest, quitHeldForPages, releasePages } from "./browser"
import { moveTabSignIns } from "./browserImport"
import { loadRecents, loadSession, recentFiles } from "./recents"
import { bundledBinary } from "./daemon"
import { prepare as prepareCliPath, scrubParentAgentEnv } from "./cli"
import { appContextTemplate } from "./contextmenu"
import fs from "node:fs"
import { savedZoom, trackZoom, zoomBy } from "./zoom"
import { lastWindowClosed, launchedInBackground, startCapture } from "./capture"
import { studioWindows } from "./windows"
import { handleMedia, registerMediaScheme } from "./media"
import { recordIncident, watchContents } from "./bugreport"
import { fit as fitWindow, load as loadWindowState, save as saveWindowState, type WindowState } from "./windowState"
import { MIN_WINDOW, TRAFFIC_LIGHTS, titleBarOverlay } from "../shared/windowChrome"

const isDev = !app.isPackaged

// Avant tout le reste : rien de ce que l'app lance — agents, terminaux,
// shells persistants — ne doit se croire enfant de la session d'agent qui l'a
// peut-être lancée (cli.ts).
scrubParentAgentEnv(process.env)


// scripts/dev-app-name.mjs renames the development Electron bundle so the menu
// bar stops saying "Electron". That rename has a side effect worth blocking:
// the user folder is derived from the app name, so development would quietly
// move onto the packaged app's profile — its recents, its signed-in account.
// Those are worth keeping apart, and a dev run that wiped the real one would be
// a bad way to find that out.
//
// Its own folder, then — and not "zyvro-desktop", which is exactly the one the
// packaged app uses (its name comes from package.json). Sharing it also meant
// sharing the single-instance lock, which is keyed by this folder: with Zyvro
// Studio open, `npm run dev` found the lock taken, quit right after "starting
// electron app…", and took electron-vite down with it.
if (isDev) {
  app.setPath("userData", path.join(app.getPath("appData"), "zyvro-desktop-dev"))
}

// A packaged app takes its icon from the bundle, but a development run and the
// Windows and Linux taskbars take it from here. Without this, the app runs
// under the default Electron logo for the whole of development.
function appIcon(): Electron.NativeImage | undefined {
  const candidates = [
    path.join(process.resourcesPath || "", "icon.png"),
    path.join(app.getAppPath(), "resources", "icon.png"),
  ]
  for (const candidate of candidates) {
    const image = nativeImage.createFromPath(candidate)
    if (!image.isEmpty()) return image
  }
  return undefined
}

// folderFromArgv lets the app be launched the way an editor usually is, with a
// path: `zyvro-studio .` or `zyvro-studio ~/code/thing`. Electron's own flags
// and, in development, the "." that stands for the app directory itself have to
// be skipped, so only an argument that is a real directory counts.
function folderFromArgv(argv: string[]): string | null {
  const args = argv.slice(app.isPackaged ? 1 : 2)
  for (const arg of args) {
    if (arg.startsWith("-") || arg === ".") continue
    try {
      if (fs.statSync(arg).isDirectory()) return path.resolve(arg)
    } catch {
      // Not a path. Electron passes plenty of things that are not.
    }
  }
  return null
}

// `WebContents.send` lève quand le cadre a été libéré entre le moment où l'on vérifie
// `isDestroyed()` et celui où l'on envoie (« Render frame was disposed before
// WebFrameMain could be accessed »). Une trentaine d'endroits du processus principal
// envoient à la fenêtre depuis des rappels — sortie d'un shell, flux d'un agent, horloge —,
// et une seule de ces exceptions, hors de tout try, tombait dans le processus principal
// et emportait tous les shells et tous les agents avec lui. Une fois pour toutes ici, au
// lieu de la trentaine de fois : une fenêtre qui s'en va ne reçoit simplement plus rien.
let sendHardened = false
function hardenSend(contents: Electron.WebContents): void {
  if (sendHardened) return
  sendHardened = true
  const proto = Object.getPrototypeOf(contents) as { send?: (...args: unknown[]) => unknown }
  const original = proto.send
  if (typeof original !== "function") return
  proto.send = function send(this: Electron.WebContents, ...args: unknown[]): unknown {
    try {
      if (this.isDestroyed()) return undefined
      return original.apply(this, args)
    } catch (err) {
      console.warn(`[send] ${String(args[0])} dropped: ${(err as Error).message}`)
      return undefined
    }
  }
}

function windowStateFile(): string {
  return path.join(app.getPath("userData"), "window-state.json")
}

function createWindow(): BrowserWindow {
  // Où et à quelle taille : ce qu'on a retenu, ramené sur un écran qui existe. Une
  // fenêtre de plus s'ouvre en cascade, pas pile sur la précédente.
  const placed = fitWindow(
    loadWindowState(windowStateFile()),
    screen.getAllDisplays().map((d) => ({ workArea: d.workArea })),
    studioWindows().length * 28
  )
  const win = new BrowserWindow({
    x: placed.x,
    y: placed.y,
    width: placed.width,
    height: placed.height,
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    // Ce que macOS donne d'habitude à une fenêtre, dit plutôt que sous-entendu : la barre
    // de titre cachée ne doit rien retirer des trois boutons.
    minimizable: true,
    maximizable: true,
    closable: true,
    fullscreenable: true,
    show: false,
    backgroundColor: "#0b0b0f",
    icon: appIcon(),
    // A hidden title bar with inset traffic lights is what makes the window
    // read as an editor rather than a web page in a frame.
    //
    // « hidden » et pas « hiddenInset » : `trafficLightPosition` n'est pris en
    // charge qu'avec « hidden » (ou « customButtonsOnHover »). Mélangés, les
    // trois boutons manquaient en plein écran : la souris en haut de l'écran
    // déroulait une barre de titre vide, sans fermer ni réduire.
    //
    // Sous Windows aussi, cachée : la barre de l'app porte les menus, et les trois boutons
    // du système se posent à droite par-dessus elle (shared/windowChrome). Linux garde son
    // cadre, que chaque bureau dessine à sa façon.
    titleBarStyle: process.platform === "darwin" ? "hidden" : process.platform === "win32" ? "hidden" : "default",
    trafficLightPosition: TRAFFIC_LIGHTS,
    titleBarOverlay: process.platform === "win32" ? titleBarOverlay(savedZoom()) : false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      // The renderer compiles workflow graphs and renders model output. It gets
      // no Node access at all; everything it needs arrives over the narrow
      // surface in preload/index.ts.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Le navigateur de test est une <webview> : un WebContents à part, avec
      // sa propre session, que l'agent pilote sans toucher au navigateur de la
      // personne. `will-attach-webview` ci-dessous fixe ce qu'elle a le droit
      // d'être — l'attribut ne dit pas « le rendu peut tout », il dit « le rendu
      // peut en demander une ».
      webviewTag: true,
      spellcheck: false,
    },
  })

  hardenSend(win.webContents)
  trackZoom(win)

  // Retenir la fenêtre, sans écrire à chaque pixel d'un redimensionnement.
  const snapshot = (): WindowState | null => {
    if (win.isDestroyed() || win.isMinimized()) return null
    const away = win.isMaximized() || win.isFullScreen()
    return { ...(away ? win.getNormalBounds() : win.getBounds()), maximized: win.isMaximized(), fullScreen: win.isFullScreen() }
  }
  let writing: ReturnType<typeof setTimeout> | undefined
  const remember = (): void => {
    if (writing) clearTimeout(writing)
    writing = setTimeout(() => {
      const state = snapshot()
      if (state) saveWindowState(windowStateFile(), state)
    }, 400)
  }
  win.on("resize", remember)
  win.on("move", remember)
  win.on("maximize", remember)
  win.on("unmaximize", remember)
  win.on("enter-full-screen", remember)
  win.on("leave-full-screen", remember)
  // Fermer la fenêtre détruit ses onglets Browser et ses vues sans tête sans
  // que leurs pages partent (BROWSER_RELEASE_URL) : on retient la fermeture le
  // temps de les faire partir, puis on la relance. Si le rendu l'annule ensuite
  // (fichiers non enregistrés), il remet ses pages en place, et la fermeture
  // suivante les refera partir. Pas deux fois de suite pour autant : une page
  // qui n'a pas fini de partir dans le délai ne doit pas retenir la fenêtre en
  // boucle.
  let releasedAt = 0
  win.on("close", (event) => {
    if (Date.now() - releasedAt < 5000 || livePages(win.id).length === 0) return
    event.preventDefault()
    releasedAt = Date.now()
    void releasePages(win.id).finally(() => {
      if (!win.isDestroyed()) win.close()
    })
  })
  win.on("close", () => {
    // À la fermeture, tout de suite : le délai ne laisserait pas le temps d'écrire.
    if (writing) clearTimeout(writing)
    const state = snapshot()
    if (state) saveWindowState(windowStateFile(), state)
  })
  // Un écran débranché ou une résolution changée pendant que la fenêtre était dessus :
  // elle est ramenée sur un écran qui existe plutôt que de rester introuvable.
  const reseat = (): void => {
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen() || win.isMinimized()) return
    const now = win.getBounds()
    const next = fitWindow({ ...now }, screen.getAllDisplays().map((d) => ({ workArea: d.workArea })))
    if (next.x !== now.x || next.y !== now.y || next.width !== now.width || next.height !== now.height) {
      win.setBounds({ x: next.x, y: next.y, width: next.width, height: next.height })
    }
  }
  screen.on("display-removed", reseat)
  screen.on("display-metrics-changed", reseat)
  win.on("closed", () => {
    screen.removeListener("display-removed", reseat)
    screen.removeListener("display-metrics-changed", reseat)
  })
  if (placed.maximized) win.maximize()

  // Le plein écran, dit au rendu : les trois boutons n'y sont plus dans la
  // barre de l'app (macOS les montre dans la barre qu'il déroule en haut), et
  // la place de 86 px qu'on leur gardait à gauche devient de la place perdue.
  const fullScreen = (on: boolean) => () => {
    if (!win.isDestroyed()) win.webContents.send("window:fullscreen", on)
  }
  win.on("enter-full-screen", fullScreen(true))
  win.on("leave-full-screen", fullScreen(false))

  // Les trois boutons en plein écran. Avec une barre de titre cachée,
  // Electron range les boutons dans le conteneur de la barre de titre, et le
  // masque en entier quand il les cache (window_buttons_proxy.mm, setVisible).
  // En plein écran, c'est ce conteneur que macOS fait glisser du haut de
  // l'écran avec la barre des menus : masqué, rien ne descend — ni fermer, ni
  // réduire, ni l'heure. Electron ne le réaffiche qu'à la sortie du plein
  // écran ; une fenêtre qui s'ouvre directement dans un espace plein écran
  // (macOS s'en souvient) ne passe jamais par là. On le redemande donc à
  // l'entrée, et au premier affichage.
  //
  // Et à chaque retour : en sortie de plein écran, quand la fenêtre reprend le
  // focus ou réapparaît. Une fenêtre restée un jour entier sans ses boutons
  // (sortie de son espace plein écran par une bascule de macOS) ne se
  // réagrandissait plus ; les redemander ne coûte rien quand ils sont là.
  if (process.platform === "darwin") {
    const boutons = () => {
      if (win.isDestroyed()) return
      win.setWindowButtonVisibility(true)
      if (!win.isFullScreenable()) win.setFullScreenable(true)
      if (!win.isMaximizable()) win.setMaximizable(true)
      if (!win.isMinimizable()) win.setMinimizable(true)
    }
    win.on("enter-full-screen", boutons)
    win.on("leave-full-screen", boutons)
    win.on("focus", boutons)
    win.on("show", boutons)
    win.on("restore", boutons)
  }

  // Ce qu'une <webview> a le droit d'être, décidé ici et pas dans le HTML qui
  // la demande : les préférences arrivent du rendu, et un rendu compromis
  // demanderait Node dans la page qu'il affiche. On les remplace.
  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    // Les boîtes de dialogue de la page — alert, confirm, prompt — bloquent le
    // rendu jusqu'à ce que quelqu'un clique. Un agent ne peut pas cliquer
    // dedans : la page resterait figée et l'outil n'aurait plus qu'à expirer.
    // Désactivées, `confirm` rend « non » et la page continue.
    webPreferences.disableDialogs = true
    // Une seule session, la sienne : ni celle de l'application, ni celle du
    // navigateur de la personne. Réécrire `params.partition` ici ne change
    // RIEN sous Electron 44 : la session de l'invité est déjà choisie d'après
    // l'attribut. Jusqu'à l'alpha.106, l'onglet Browser tournait donc dans la
    // session par défaut de l'app, et les connexions importées (écrites dans
    // BROWSER_PARTITION) n'y arrivaient pas : Amazon, YouTube, Google
    // demandaient de se connecter. L'attribut est posé par BrowserTab ; une
    // <webview> qui en demande une autre n'est pas attachée du tout.
    if (params.partition !== BROWSER_PARTITION) {
      console.error(`[browser] <webview> refusée : partition ${JSON.stringify(params.partition)}`)
      event.preventDefault()
      return
    }
    params.allowpopups = "false"
  })

  // Showing only once the first frame is painted avoids the white flash that
  // makes a dark-themed editor look broken on launch.
  win.once("ready-to-show", () => {
    win.show()
    if (placed.fullScreen) win.setFullScreen(true)
  })

  // A renderer exception in a desktop app is otherwise invisible: there is no
  // console for the user to open and no server log to read. Forwarding errors
  // and warnings to the process output makes a broken window diagnosable from
  // the terminal that launched it.
  win.webContents.on("console-message", (event) => {
    if (event.level !== "error" && event.level !== "warning") return
    console.error(`[renderer ${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`)
  })

  // Le clic droit sur la fenêtre de l'application.
  //
  // Il n'y en avait pas : seule la vue invitée du navigateur en avait un. Avec
  // le menu Édition et son raccourci, Cmd+C marchait — mais seulement pour qui
  // pense à le chercher, et seulement une fois qu'il y a quelque chose de
  // sélectionné. « Impossible de copier les textes d'erreur et les prompts. »
  //
  // Le nécessaire, et rien de plus : ce qu'on vise, et de quoi tout prendre.
  // Les rôles plutôt que des actions écrites à la main — ils portent les
  // raccourcis du système et le grisé quand il n'y a rien à coller.
  win.webContents.on("context-menu", (_event, params) => {
    const items = appContextTemplate(params.selectionText, params.isEditable)
    if (items.length === 0) return
    Menu.buildFromTemplate(items).popup({ window: win })
  })

  // Le rendu qui tombe laisse une fenêtre blanche, et ce n'est pas la fin de ce qui tourne :
  // les shells et les agents vivent dans le processus principal, que le rendu reprend à
  // son rechargement. On recharge donc, trois fois par minute au plus — au-delà c'est une
  // boucle, et on le dit plutôt que de clignoter.
  const gone: number[] = []
  win.webContents.on("render-process-gone", (_event, details) => {
    console.error(`[renderer gone] ${details.reason} (exit code ${details.exitCode})`)
    if (details.reason === "clean-exit" || win.isDestroyed()) return
    const now = Date.now()
    while (gone.length > 0 && now - gone[0] > 60_000) gone.shift()
    gone.push(now)
    if (gone.length <= 3) {
      setTimeout(() => {
        if (!win.isDestroyed()) win.webContents.reload()
      }, 300)
      return
    }
    void dialog.showMessageBox(win, {
      type: "error",
      message: "The window keeps crashing",
      detail: `The renderer stopped ${gone.length} times in a minute (${details.reason}). Your shells and agents are still running; close this window and open the project again, or send a bug report.`,
    })
  })
  // Et au journal du bouton bug, pour le rapport qu'on enverra après.
  watchContents(win.webContents, "studio")

  win.webContents.on("preload-error", (_event, preloadPath, error) => {
    console.error(`[preload error] ${preloadPath}: ${error.message}`)
  })

  // Anything that tries to open a window goes to the system browser instead.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: "deny" }
  })

  // The renderer is a local bundle; a navigation away from it would only ever
  // be a mistake or an injection, so refuse it outright.
  win.webContents.on("will-navigate", (event, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL
    if (dev && url.startsWith(dev)) return
    event.preventDefault()
  })

  win.on("closed", () => {
    void disposeWorkspace(win)
  })

  workspaceFor(win)

  // A folder named on the command line opens once the renderer is listening.
  // Sending it earlier would be shouting at a window with no React in it yet.
  const startupFolder = folderFromArgv(process.argv)
  // Sans dossier nommé : les projets ouverts à la dernière fermeture, une fois,
  // dans la première fenêtre du lancement. Une fenêtre ouverte ensuite (le menu
  // « New Window ») part de l'accueil, comme avant.
  const session = !startupFolder && !sessionRestored ? loadSession() : null
  sessionRestored = true
  if (session && session.projects.length > 0) {
    workspaceFor(win).startupPending = true
    win.webContents.once("did-finish-load", () => {
      win.webContents.send("menu:restore-projects", session)
    })
  } else if (startupFolder) {
    // Dit tout de suite, pas à l'envoi : la fenêtre demande un moteur dès
    // qu'elle est montée, et ce drapeau est ce qui l'empêche d'en démarrer un
    // second qui se battrait avec celui-ci.
    workspaceFor(win).startupPending = true
    win.webContents.once("did-finish-load", () => {
      win.webContents.send("menu:open-path", startupFolder)
    })
  }

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, "../renderer/index.html"))
  }
  return win
}

let sessionRestored = false

// openStudio : une fenêtre de Studio devant, ouverte s'il n'y en a plus. Ce
// que demande l'icône de capture — « Open Zyvro Studio », ses réglages.
function openStudio(): BrowserWindow {
  const [win] = studioWindows()
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  return win
}

function send(win: Electron.BrowserWindow | undefined, channel: string, payload?: unknown): void {
  if (win instanceof BrowserWindow) win.webContents.send(channel, payload)
}

// recentSubmenu is rebuilt from disk every time the menu is constructed. An
// Electron menu is a static structure, so "keeping it up to date" really means
// replacing the whole menu whenever the recent list changes.
//
// Les fichiers récents du projet de la fenêtre au premier plan d'abord, comme
// VS Code : le menu est refait quand une fenêtre prend le focus.
function recentSubmenu(): Electron.MenuItemConstructorOptions[] {
  const recents = loadRecents()
  const focused = BrowserWindow.getFocusedWindow()
  const devant = (focused && studioWindows().includes(focused) ? focused : null) ?? studioWindows()[0]
  const projet = devant ? workspaceFor(devant).project : null
  const fichiers: Electron.MenuItemConstructorOptions[] = (projet ? recentFiles(projet) : []).slice(0, 10).map((rel) => {
    const i = rel.lastIndexOf("/")
    return {
      label: rel.slice(i + 1),
      sublabel: i > 0 ? rel.slice(0, i) : undefined,
      toolTip: rel,
      click: (_item: Electron.MenuItem, win?: Electron.BaseWindow) =>
        send(win as Electron.BrowserWindow, "menu:open-recent-file", rel),
    }
  })
  if (recents.length === 0 && fichiers.length === 0) {
    return [{ label: "No recent projects", enabled: false }]
  }
  return [
    ...fichiers,
    ...(fichiers.length > 0 && recents.length > 0 ? [{ type: "separator" as const }] : []),
    ...recents.map((recent) => ({
      label: recent.name,
      // The full path is the useful part when two folders share a name, and a
      // sublabel keeps it out of the way until the user looks for it.
      sublabel: recent.path,
      toolTip: recent.path,
      click: (_item: Electron.MenuItem, win?: Electron.BaseWindow) =>
        send(win as Electron.BrowserWindow, "menu:open-path", recent.path),
    })),
    { type: "separator" },
    {
      label: "Clear Recently Opened",
      click: (_item: Electron.MenuItem, win?: Electron.BaseWindow) =>
        send(win as Electron.BrowserWindow, "menu:forget-recents"),
    },
  ]
}

function buildMenu(): void {
  const isMac = process.platform === "darwin"
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: "appMenu" as const }] : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Window",
          accelerator: "CmdOrCtrl+Shift+N",
          click: () => createWindow(),
        },
        { type: "separator" },
        {
          label: "New Project…",
          accelerator: "CmdOrCtrl+N",
          click: (_item, win) => send(win as BrowserWindow, "menu:new-project"),
        },
        // Un fichier d'où qu'il soit, sans ouvrir son dossier, comme File › Open
        // File… de VS Code. Sans raccourci : ⌘O ouvre déjà un dossier ici.
        {
          label: "Open File…",
          click: (_item, win) => send(win as BrowserWindow, "menu:open-file"),
        },
        {
          label: "Open Folder…",
          accelerator: "CmdOrCtrl+O",
          click: (_item, win) => send(win as BrowserWindow, "menu:open-project"),
        },
        { label: "Open Recent", submenu: recentSubmenu() },
        { type: "separator" },
        {
          label: "Check for Updates…",
          click: (_item, win) => send(win as BrowserWindow, "menu:check-updates"),
        },
        {
          label: "Settings…",
          accelerator: "CmdOrCtrl+,",
          click: (_item, win) => send(win as BrowserWindow, "menu:open-settings"),
        },
        { type: "separator" },
        {
          label: "Save",
          accelerator: "CmdOrCtrl+S",
          click: (_item, win) => send(win as BrowserWindow, "menu:save"),
        },
        {
          label: "Save All",
          accelerator: "CmdOrCtrl+Alt+S",
          click: (_item, win) => send(win as BrowserWindow, "menu:save-all"),
        },
        { type: "separator" },
        // ⌘W ferme l'onglet, comme dans tout éditeur. Il fermait la fenêtre —
        // le rôle `close` de macOS — et avec elle le projet, les shells et
        // l'agent en cours, pour un geste qu'on fait cent fois par jour en
        // pensant à un fichier.
        {
          label: "Close Editor",
          accelerator: "CmdOrCtrl+W",
          click: (_item, win) => send(win as BrowserWindow, "menu:close-tab"),
        },
        {
          label: "Reopen Closed Editor",
          accelerator: "CmdOrCtrl+Shift+T",
          click: (_item, win) => send(win as BrowserWindow, "menu:reopen-tab"),
        },
        // Pas de raccourci : l'accord ⌘K ⌘F de VS Code n'existe pas pour
        // Electron, qui lisait la chaîne entière comme un seul raccourci
        // impossible à taper.
        {
          label: "Close Folder",
          click: (_item, win) => send(win as BrowserWindow, "menu:close-project"),
        },
        isMac ? { role: "close", accelerator: "CmdOrCtrl+Shift+W" } : { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        // Les deux recherches, et le raccourci que tout le monde a dans les
        // doigts. Sans une entrée de menu, l'accélérateur n'existe pas pour le
        // système : ⌘F n'atteindrait l'éditeur que lorsqu'il a déjà le focus, et
        // ⇧⌘F n'ouvrirait jamais le panneau.
        {
          label: "Find in File",
          accelerator: "CmdOrCtrl+F",
          click: (_item, win) => send(win as BrowserWindow, "menu:find-in-file"),
        },
        {
          label: "Find in Project",
          accelerator: "CmdOrCtrl+Shift+F",
          click: (_item, win) => send(win as BrowserWindow, "menu:find-in-project"),
        },
        { type: "separator" },
        // ⇧⌥F, comme VS Code sur les trois systèmes.
        {
          label: "Format Document",
          accelerator: "Shift+Alt+F",
          click: (_item, win) => send(win as BrowserWindow, "menu:format-document"),
        },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Problems",
          accelerator: "CmdOrCtrl+Shift+M",
          click: (_item, win) => send(win as BrowserWindow, "menu:problems"),
        },
        // Le fichier aussi à droite, comme VS Code : le même document des deux
        // côtés.
        {
          label: "Split Editor",
          accelerator: "CmdOrCtrl+\\",
          click: (_item, win) => send(win as BrowserWindow, "menu:split-editor"),
        },
        {
          label: "Open Markdown Preview",
          accelerator: "CmdOrCtrl+Shift+V",
          click: (_item, win) => send(win as BrowserWindow, "menu:markdown-preview"),
        },
        // Sans raccourci ici : ⌥⌘F est « Remplacer » dans l'éditeur. L'arbre le
        // prend lui-même quand il a le focus ; ici, pour la palette.
        {
          label: "Filter Files in Explorer",
          click: (_item, win) => send(win as BrowserWindow, "menu:filter-files"),
        },
        {
          label: "Toggle Sidebar",
          accelerator: "CmdOrCtrl+B",
          click: (_item, win) => send(win as BrowserWindow, "menu:toggle-sidebar"),
        },
        {
          label: "Toggle Terminal",
          accelerator: "CmdOrCtrl+`",
          click: (_item, win) => send(win as BrowserWindow, "menu:toggle-terminal"),
        },
        // Sans raccourci dans le menu : ⌘K appartient à l'éditeur quand il a le
        // focus (ses accords ⌘K ⌘C…), et au terminal seulement quand c'est lui
        // — le terminal le prend lui-même. Ici, pour la palette.
        {
          label: "Clear Terminal",
          click: (_item, win) => send(win as BrowserWindow, "menu:clear-terminal"),
        },
        // Un shell de plus à côté, dans le même onglet. ⌃⇧5 comme VS Code sous
        // Windows ; et ⌘\ quand le terminal a le focus (menuBridge).
        {
          label: "Split Terminal",
          accelerator: "CmdOrCtrl+Shift+5",
          click: (_item, win) => send(win as BrowserWindow, "menu:split-terminal"),
        },
        // Un agent dans un shell : le lanceur du panneau Shell + Agents.
        {
          label: "New Agent Shell…",
          accelerator: "CmdOrCtrl+Alt+A",
          click: (_item, win) => send(win as BrowserWindow, "menu:agent-shell"),
        },
        {
          label: "Toggle Shell + Agents",
          accelerator: "CmdOrCtrl+Shift+A",
          click: (_item, win) => send(win as BrowserWindow, "menu:toggle-agent"),
        },
        { label: "Focus Agent Input", click: (_item, win) => send(win as BrowserWindow, "menu:agent-action", "focus") },
        { label: "New Agent Session", click: (_item, win) => send(win as BrowserWindow, "menu:agent-action", "new") },
        { label: "Find Agent Session", click: (_item, win) => send(win as BrowserWindow, "menu:agent-action", "sessions") },
        { label: "Sign In to Agent", click: (_item, win) => send(win as BrowserWindow, "menu:agent-action", "login") },
        {
          // La même commande que celle qu'un agent déclenche : l'onglet
          // navigateur n'appartient pas à l'agent, c'est l'onglet de la
          // personne, qu'un agent peut aussi ouvrir.
          label: "Test Browser",
          accelerator: "CmdOrCtrl+Shift+B",
          click: (_item, win) => send(win as BrowserWindow, "browser:open"),
        },
        { type: "separator" },
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        // Pas les rôles d'Electron : ils zooment sans rien retenir (main/zoom).
        {
          label: "Actual Size",
          accelerator: "CmdOrCtrl+0",
          click: (_item, win) => win instanceof BrowserWindow && zoomBy(win, 0),
        },
        {
          label: "Zoom In",
          accelerator: "CmdOrCtrl+=",
          click: (_item, win) => win instanceof BrowserWindow && zoomBy(win, 1),
        },
        // ⌘+ aussi, sans entrée de plus : le clavier américain tape ⇧= pour +.
        {
          label: "Zoom In",
          accelerator: "CmdOrCtrl+Plus",
          visible: false,
          click: (_item, win) => win instanceof BrowserWindow && zoomBy(win, 1),
        },
        {
          label: "Zoom Out",
          accelerator: "CmdOrCtrl+-",
          click: (_item, win) => win instanceof BrowserWindow && zoomBy(win, -1),
        },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Go",
      submenu: [
        {
          label: "Go to File…",
          accelerator: "CmdOrCtrl+P",
          click: (_item, win) => send(win as BrowserWindow, "menu:quick-open"),
        },
        {
          label: "Go to Symbol in Editor…",
          accelerator: "CmdOrCtrl+Shift+O",
          click: (_item, win) => send(win as BrowserWindow, "menu:go-to-symbol"),
        },
        {
          label: "Go to Line…",
          accelerator: "Ctrl+G",
          click: (_item, win) => send(win as BrowserWindow, "menu:go-to-line"),
        },
        {
          label: "Command Palette…",
          accelerator: "CmdOrCtrl+Shift+P",
          click: (_item, win) => send(win as BrowserWindow, "menu:command-palette"),
        },
      ],
    },
    // Écrit à la main plutôt que par le rôle tout fait : sous Windows et Linux
    // le rôle de menu « fenêtre » porte « Close » sur Ctrl+W, qui est
    // désormais « Close Editor ».
    // Deux entrées sur le même raccourci, et c'est la fenêtre qui gagnait.
    {
      label: "Window",
      submenu: isMac
        ? [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }]
        : [{ role: "minimize" }, { role: "close", accelerator: "Ctrl+Shift+W" }],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// forgetDownloadedEngines removes anything the old update channel left behind.
//
// Those binaries were fetched over the network and checked against a key that
// shipped in this repository as a placeholder. Nothing launches them any more,
// so they are already harmless — but an unused executable that arrived that way
// is not something to leave sitting in the user's folder.
async function forgetDownloadedEngines(): Promise<void> {
  const root = path.join(app.getPath("userData"), "engines")
  try {
    await fs.promises.rm(root, { recursive: true, force: true })
  } catch {
    // Best effort. Failing to delete a directory nothing reads is not a reason
    // to stop the app from starting.
  }
}

// One instance owns the app. A second launch focuses the existing window
// instead of starting a rival daemon against the same project folder.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on("second-instance", (_event, argv) => {
    const folder = folderFromArgv(argv)
    const [win] = studioWindows()
    if (!win) {
      createWindow()
      return
    }
    if (win.isMinimized()) win.restore()
    win.focus()
    // `zyvro-studio ~/other-project` from a second terminal should open that
    // folder rather than silently do nothing.
    if (folder) win.webContents.send("menu:open-path", folder)
  })

  // Le schéma des vidéos et des sons doit être déclaré avant que l'app soit
  // prête ; il est servi juste après.
  registerMediaScheme()

  // Les plantages du processus principal, au journal du bouton bug.
  //
  // Le moniteur note tout ce qui passe, sans rien changer.
  //
  // Mais surveiller ne suffit pas : sans écouteur, Electron affiche « A JavaScript error
  // occurred in the main process » et l'application peut tomber — avec elle tous les
  // shells ouverts et tous les agents en cours, parce qu'un rappel de minuterie a levé.
  // Une exception qui n'a rien cassé d'autre qu'un envoi à une fenêtre qui se ferme ne vaut
  // pas ça. On la note donc, et on continue ; si elle se répète en rafale (plus de 25 en
  // dix secondes), l'état est douteux et on s'arrête franchement.
  process.on("uncaughtExceptionMonitor", (err) => recordIncident("main:exception", err?.stack ?? String(err)))
  const storm: number[] = []
  process.on("uncaughtException", (err) => {
    console.error(`[uncaught exception] ${err?.stack ?? String(err)}`)
    const now = Date.now()
    while (storm.length > 0 && now - storm[0] > 10_000) storm.shift()
    storm.push(now)
    if (storm.length > 25) {
      console.error("[fatal] too many uncaught exceptions in a row; exiting")
      app.exit(1)
    }
  })
  process.on("unhandledRejection", (reason) => {
    const text = reason instanceof Error ? reason.stack ?? reason.message : String(reason)
    console.error(`[unhandled rejection] ${text}`)
    recordIncident("main:rejection", text)
  })
  app.on("child-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit") recordIncident(`child:${details.type}`, `${details.reason} (exit code ${details.exitCode})${details.name ? ` ${details.name}` : ""}`)
  })

  void app.whenReady().then(async () => {
    handleMedia()
    // Before anything is spawned. A window opened from the Finder starts with
    // the system PATH and nothing else, so the local engine, the shells, the
    // agent and the commit-message CLI would all be looking in the wrong places
    // — and every one of them inherits this environment the moment it starts.
    await prepareCliPath(["claude", "codex", "mimo"])

    // The dock reads its icon separately from the window's, and in development
    // there is no bundle for it to read one from.
    if (isDev && process.platform === "darwin") {
      const icon = appIcon()
      if (icon) app.dock?.setIcon(icon)
    }
    void forgetDownloadedEngines()

    // Le serveur de capture, démarré avant la première fenêtre : la
    // configuration MCP d'un tour d'agent est écrite au moment du tour, et elle
    // ne peut nommer que ce qui écoute déjà. Il rend toutes les fenêtres
    // ouvertes, pas seulement la principale — l'app en a une par projet.
    // Les fenêtres de Studio seulement : jamais celles de la capture d'écran.
    void startShotsServer(() => studioWindows(), browserHost, askHost).catch((err) => {
      console.error("[shots] le serveur de capture n'a pas démarré:", err)
    })

    // Ce qui rate dans la page du navigateur de test. Seulement ce qui rate :
    // une page ordinaire fait des centaines de requêtes réussies, et elles
    // chasseraient du journal la seule qui explique la panne.
    const browsing = session.fromPartition(BROWSER_PARTITION)
    void moveTabSignIns().catch((err) => console.error("[browser] déplacement des connexions :", err))
    // Aucune permission accordée dans le navigateur de test : ni caméra, ni
    // micro, ni position, ni notifications. Un agent qui clique dans une page
    // n'est pas quelqu'un qui peut dire oui à sa place.
    browsing.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    browsing.webRequest.onCompleted((details) => {
      if (!details.webContentsId || details.statusCode < 400) return
      noteRequest(details.webContentsId, { url: details.url, status: details.statusCode })
    })
    browsing.webRequest.onErrorOccurred((details) => {
      if (!details.webContentsId) return
      noteRequest(details.webContentsId, { url: details.url, status: 0, error: details.error })
    })

    registerIpc(buildMenu)
    setStudioOpener(openStudio)
    buildMenu()
    // Open Recent montre les fichiers du projet de la fenêtre au premier plan.
    app.on("browser-window-focus", () => buildMenu())

    // L'icône de capture, dans la barre de menus ou la zone de notification.
    // Elle ne démarre aucun moteur : une capture n'a besoin d'aucun projet.
    startCapture({ openStudio })
    // Lancée par la session, l'app ne vient que pour l'icône : pas de fenêtre.
    if (!launchedInBackground()) createWindow()

    app.on("open-file", (event, filePath) => {
      event.preventDefault()
      const [win] = studioWindows()
      if (win) win.webContents.send("menu:open-path", filePath)
      else createWindow()
    })

    app.on("activate", () => {
      if (studioWindows().length === 0) createWindow()
    })
  })

  // Sous Windows et Linux, fermer la dernière fenêtre quittait l'app. Avec
  // l'icône de capture, elle reste dans la zone de notification ; « Quit » dans
  // le menu de l'icône la ferme pour de bon.
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") lastWindowClosed()
  })

  // Every daemon and shell is a child process of this one. Quitting without
  // reaping them would leave them running after the dock icon disappears.
  app.on("before-quit", () => {
    // La sortie attend d'abord le départ des pages du navigateur (browser.ts) ;
    // elle sera relancée, et c'est alors qu'on range.
    if (quitHeldForPages()) return
    for (const win of studioWindows()) void disposeWorkspace(win)
  })
}
