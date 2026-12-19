import { focusedTabId, useWorkspace } from "~/state/workspace"
import { closeProject, createProject, forgetRecents, openProject, switchProject } from "./project"
import { askSearchFocus } from "~/state/reveal"
import { engineStopped } from "~/state/engine"
import { saveTab } from "~/state/savers"
import { requestCloseTab, saveAll } from "./closing"
import { openQuickOpen } from "~/panels/QuickOpen"
import { clearActiveTerminal } from "~/panels/TerminalPanel"
import { openFiles } from "./windowDrop"
import { isAbsolutePath } from "../../shared/external"
import { requestTerminalSplit } from "~/state/terminalSplit"
import { getLauncher, openLauncher } from "~/state/launcher"
import { askLogin } from "~/state/openRequests"
import { openTreeFilter } from "~/state/treeFilter"

// Menu commands arrive from the main process as IPC events, which is a
// subscription — and the project bans useEffect for exactly this. Registering
// them once at import time is simpler than any hook: there is one menu and one
// window, so there is nothing to tear down until the window itself goes away.
//
// The handlers here only touch the store. Anything that needs React context
// reads the resulting state.

type Command =
  | "open-project"
  | "save"
  | "toggle-terminal"
  | "toggle-agent"
  | "find"
  | "go-to-symbol"
  | "go-to-line"
  | "format-document"

const listeners = new Map<Command, Set<() => void>>()

function fire(command: Command): void {
  for (const listener of listeners.get(command) ?? []) listener()
}

// onCommand lets a component react to a menu item it is the right owner of,
// such as Save, which only the focused editor can carry out.
export function onCommand(command: Command, handler: () => void): () => void {
  let set = listeners.get(command)
  if (!set) {
    set = new Set()
    listeners.set(command, set)
  }
  set.add(handler)
  return () => set?.delete(handler)
}

window.zyvro.menu.onOpenProject(() => {
  void openProject(null)
})
window.zyvro.menu.onNewProject(() => {
  void createProject()
})
// Save vise l'onglet actif, et lui seul : chaque éditeur s'inscrit auprès du
// registre, et c'est le registre qui choisit. Voir `state/savers`.
window.zyvro.menu.onSave(() => {
  void saveTab(focusedTabId())
})
window.zyvro.menu.onSaveAll(() => {
  void saveAll()
})
// ⌘W à droite ne ferme que la vue : l'onglet reste à gauche, rien à demander.
window.zyvro.menu.onCloseTab(() => {
  const s = useWorkspace.getState()
  if (s.focusedGroup === "split" && s.split) {
    s.closeInSplit(s.split.active)
    return
  }
  if (s.activeTabId) void requestCloseTab(s.activeTabId)
})
// ⌘\ partage ce qui a le focus, comme VS Code : le terminal quand on y tape,
// l'éditeur sinon.
window.zyvro.menu.onSplitEditor(() => {
  if (document.activeElement?.closest("[data-terminal-panel]")) requestTerminalSplit()
  else useWorkspace.getState().splitEditor()
})
window.zyvro.menu.onSplitTerminal(() => {
  useWorkspace.getState().setPanel("terminal", true)
  requestTerminalSplit()
})
window.zyvro.menu.onAgentShell(() => {
  openLauncher()
})
window.zyvro.menu.onReopenTab(() => {
  useWorkspace.getState().reopenClosed()
})
// L'aperçu du fichier Markdown qu'on regarde. Depuis l'aperçu lui-même, on
// revient au texte : le même raccourci fait l'aller et le retour.
window.zyvro.menu.onMarkdownPreview(() => {
  const store = useWorkspace.getState()
  const tab = store.tabs.find((t) => t.id === focusedTabId(store))
  if (tab?.kind === "file" && /\.(md|markdown|mdx)$/i.test(tab.path)) store.openPreview(tab.path)
  else if (tab?.kind === "preview") store.openFile(tab.path)
})
// Le plan du fichier et la ligne : ils appartiennent à l'éditeur visible,
// comme ⌘F.
window.zyvro.menu.onGoToSymbol(() => fire("go-to-symbol"))
window.zyvro.menu.onGoToLine(() => fire("go-to-line"))
window.zyvro.menu.onFormatDocument(() => fire("format-document"))
window.zyvro.menu.onOpenFileDialog(() => {
  void window.zyvro.files.chooseExternal().then(openFiles)
})
window.zyvro.menu.onOpenRecentFile((relative) => openFiles([relative]))

// Le fichier qu'on regarde est retenu pour Open Recent et ⌘P — à chaque
// changement d'onglet actif, pas à chaque rendu. Un fichier hors du projet
// n'est pas le sien, et le principal l'écarte aussi.
let dernierRetenu: string | null = null
useWorkspace.subscribe((s) => {
  const id = s.activeTabId
  const rel = id.startsWith("file:") ? id.slice(5) : null
  if (!rel || rel === dernierRetenu || isAbsolutePath(rel)) return
  dernierRetenu = rel
  void window.zyvro.project.fileOpened(rel).catch(() => undefined)
})
window.zyvro.menu.onProblems(() => {
  useWorkspace.getState().openProblems()
})
window.zyvro.menu.onClearTerminal(() => {
  clearActiveTerminal()
})
window.zyvro.menu.onOpenSettings(() => {
  useWorkspace.getState().openSettings()
})
window.zyvro.menu.onQuickOpen(() => {
  openQuickOpen()
})
window.zyvro.menu.onCommandPalette(() => {
  openQuickOpen(">")
})
window.zyvro.menu.onOpenPath((dir) => {
  void openProject(dir)
})
// Les projets ouverts à la dernière fermeture : un à un — chacun démarre son
// moteur —, puis celui qu'on regardait. Un dossier qui n'ouvre plus est passé.
window.zyvro.menu.onRestoreProjects((session) => {
  void (async () => {
    for (const dir of session.projects) {
      await openProject(dir).catch(() => null)
    }
    if (session.active) await switchProject(session.active).catch(() => null)
  })()
})
window.zyvro.menu.onCloseProject(() => {
  void closeProject()
})
window.zyvro.menu.onForgetRecents(() => {
  void forgetRecents()
})
window.zyvro.menu.onFilterFiles(() => {
  const project = useWorkspace.getState().project
  if (!project) return
  useWorkspace.getState().setPanel("explorer", true)
  openTreeFilter(project.project)
})
window.zyvro.menu.onToggleSidebar(() => {
  useWorkspace.getState().togglePanel("explorer")
})
window.zyvro.menu.onToggleTerminal(() => {
  useWorkspace.getState().togglePanel("terminal")
})
window.zyvro.menu.onToggleAgent(() => {
  useWorkspace.getState().togglePanel("agent")
})
// Les commandes « agent » du menu parlent maintenant au panneau Shell + Agents :
// la tâche prend le focus, le lanceur s'ouvre, la liste des sessions s'affiche
// dans l'explorateur, la connexion se fait dans un onglet du terminal.
window.zyvro.menu.onAgentAction((action) => {
  const store = useWorkspace.getState()
  store.setPanel("terminal", true)
  if (action === "sessions") {
    store.setPanel("explorer", true)
    return
  }
  if (action === "login") {
    askLogin(getLauncher().kind)
    return
  }
  openLauncher()
})

// ⌘F appartient à l'éditeur ouvert : c'est lui qui a une barre de recherche, et
// lui seul sait où est le curseur. Le menu ne fait que le lui dire.
window.zyvro.menu.onFindInFile(() => {
  fire("find")
})

// ⇧⌘F appartient au projet : le panneau s'ouvre et la frappe suivante atterrit
// dans son champ, sans qu'on ait à viser.
window.zyvro.menu.onFindInProject(() => {
  useWorkspace.getState().setPanel("search", true)
  askSearchFocus()
})

// Le moteur local est mort sans prévenir. Rien à faire depuis ici — c'est le
// processus principal qui le relancerait — mais il y a quelque chose à cesser
// de dire : la barre d'état annonce son port, et ce port ne répond plus.
window.zyvro.engine.onStopped((reason) => {
  engineStopped(reason)
})

// Un agent a demandé une page. Ce n'est pas un élément de menu, mais c'est la
// même mécanique — un événement du processus principal qui touche le magasin —
// et l'onglet doit exister avant que la vue puisse s'annoncer.
window.zyvro.browser.onOpen((payload) => {
  const state = useWorkspace.getState()
  const wanted = payload?.view ?? ""
  // Une vue nommée qui existe encore : on la révèle, on n'en fabrique pas une
  // autre. C'est ce qui fait qu'un agent peut dire « browser:2 » et voir la
  // personne regarder la même page que lui.
  if (wanted && wanted !== "new" && state.tabs.some((t) => t.id === wanted)) {
    state.activateTab(wanted)
    return
  }
  state.openBrowser({ reuse: wanted !== "new" })
})

// Fermer un onglet navigateur à la demande du principal (Home Assistant, un
// agent : `zyvro_browser_tabs close`). Le rendu possède les onglets ; c'est lui
// qui les ferme, comme à la main, et la vue disparaît avec.
window.zyvro.browser.onClose((payload) => {
  const view = payload?.view ?? ""
  const state = useWorkspace.getState()
  if (view && state.tabs.some((t) => t.id === view && t.kind === "browser")) state.closeTab(view)
})

// Quel onglet navigateur est au premier plan : le principal ne le voit pas, et
// « active » dans la liste des onglets doit dire vrai. Un abonnement au magasin,
// pas un effet : il se déclenche exactement quand l'onglet actif change.
let reportedTab = ""
useWorkspace.subscribe((state) => {
  const active = state.tabs.find((t) => t.id === state.activeTabId)
  const id = active?.kind === "browser" ? active.id : ""
  // Le titre d'une page change cent fois : on ne redit que ce qui a changé.
  if (id === reportedTab) return
  reportedTab = id
  window.zyvro.browser.active(id)
})
