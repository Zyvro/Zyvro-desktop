import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron"
import { plainMessage } from "../shared/ipcerror"

// This is the entire surface the renderer gets. Every entry is a named
// operation, never a path to a general capability: no `invoke(channel, ...)`
// passthrough, because that would hand a compromised renderer the whole main
// process.

type Unsubscribe = () => void

function on<T>(channel: string, handler: (payload: T) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, payload: T) => handler(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

export type DirEntry = { name: string; path: string; kind: "file" | "directory" }
export type DaemonInfo = { ready: true; port: number; token: string; project: string; origin: string }
export type OpenResult = { project: string; name: string; daemon: DaemonInfo }
// La forme que le rendu reçoit. Redite ici parce qu'il ne peut pas importer un
// module du processus principal, et c'est le contrat entre les deux.
export type FileRead =
  | { path: string; text: string; truncated: boolean }
  | { path: string; image: { mime: string; uri: string } }
  | { path: string; binary: true }
import type { AgentKind, ModelChoices } from "../shared/harness"
import type { AgentSettings, SkillCatalog, SkillPack } from "../shared/skills"
import type { AgentShellRecord, NativeSpec } from "../shared/agentShell"
import type { MenuNode } from "../shared/menuTree"
import type { HaOpenRequest, HaStatus } from "../shared/homeassistant"
import type { BrowserImportResult, BrowserImportStatus } from "../shared/browserImport"
export type { AgentShellRecord, NativeSpec }
export type { AgentKind }
export type { HaStatus }

// Les formes de la recherche traversent le pont : elles sont redites ici parce
// que le rendu ne peut pas importer un module du processus principal, et la
// forme est le contrat entre les deux.
export type SearchQuery = {
  query: string
  matchCase?: boolean
  wholeWord?: boolean
  regex?: boolean
  include?: string
  exclude?: string
  /** Le dossier où chercher, relatif à la racine. Vide = le projet entier. */
  scope?: string
}
export type SearchMatch = { line: number; column: number; length: number; text: string }
export type SearchResult = {
  files: { path: string; matches: SearchMatch[] }[]
  matches: number
  truncated: boolean
}
export type ReplaceTarget = { path: string; line: number; column: number; length: number }
export type ReplaceResult = { files: number; matches: number; skipped: number }

// Ce que l'agent a le droit de faire : le type traverse le pont, sa valeur vit
// dans le module partagé. Le rendu l'importe de là et pas d'ici — ce fichier
// importe `electron`, et le prendre pour une constante ferait entrer electron
// dans le paquet du rendu.
import type { Permission } from "../shared/permission"
import type { AgentQuestion, QuestionAnswers } from "../shared/questions"
import type { TaskFile } from "../shared/tasks"
import type { MemoryInfo } from "../shared/memory"
import type { Goal } from "../main/goal"
import type { Pending } from "../main/schedule"
export type { Goal, Pending }
import type { Spent } from "../main/agent"
export type { Spent }
export type { Permission }
export type WorkflowRef = { id: string; name: string; description?: string }
export type Recent = { path: string; name: string; openedAt: string }
import type { Shell } from "../main/shell"
export type { Shell }
import type { CaptureSettings } from "../shared/capture"
import type { CaptureSettingsView } from "../main/capture"
export type { CaptureSettings, CaptureSettingsView }
export type Account = { id: string; email: string; name: string }
import type { LoadedPlugin, PluginList, PluginOrigin, PluginProblem } from "../main/agentPlugins"
export type { LoadedPlugin, PluginList, PluginOrigin, PluginProblem }
import type { BackgroundEnd, BackgroundTask } from "../main/agent"
export type { BackgroundEnd, BackgroundTask }
import type { Conversation, StoredMessage, StoredTool } from "../main/conversations"
import type { PlanItem, ToolShape } from "../main/tooltalk"
import type { FileCommit } from "../shared/gitlog"
import type {
  Change,
  ChangeStatus,
  CommitOptions,
  GitCommandLog,
  GitStatus,
  LogEntry,
  NoRepository,
  Remote,
  RepositorySummary,
  Stash,
} from "../main/git"

export type {
  Change,
  ChangeStatus,
  CommitOptions,
  GitCommandLog,
  GitStatus,
  LogEntry,
  NoRepository,
  Remote,
  RepositorySummary,
  Stash,
  Conversation,
  StoredMessage,
  StoredTool,
  PlanItem,
  ToolShape,
}

// invoke : `ipcRenderer.invoke`, sans la plomberie dans le message.
//
// Electron enveloppe toute erreur venue du processus principal :
//
//     Error invoking remote method 'shots:share': Error: Sign in to publish
//     to the store.
//
// Le rendu affiche `err.message` tel quel — c'est ce que font une douzaine de
// panneaux, et c'est la bonne chose à faire : ces phrases sont écrites pour
// être lues. Elles arrivaient précédées du nom d'un canal que personne n'a à
// connaître, ce qui fait passer une consigne claire pour une trace technique,
// et une fenêtre qui dit « connectez-vous pour publier » pour un bogue.
//
// Ici et pas dans les panneaux : le pont est le passage obligé de toutes ces
// erreurs. Le faire douze fois voudrait dire l'oublier au treizième.
function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args).then(
    (value) => value as T,
    (err: unknown) => {
      // L'original garde le canal et la trace, pour qui va les chercher dans
      // la console ; le message, lui, est la phrase.
      throw new Error(plainMessage(err), { cause: err })
    }
  )
}

const api = {
  platform: process.platform,

  /** Les mises à jour de l'application, publiées sur GitHub. */
  update: {
    check: (): Promise<{
      current: string
      latest: string
      url: string
      /** `patch` et `full` s'installent seuls ; `manual` ouvre l'image disque. */
      kind: "patch" | "full" | "manual"
      asset: { name: string; url: string; size: number; sha256: string | null } | null
    } | null> => invoke("update:check"),
    download: (): Promise<{ file: string; verified: boolean }> => invoke("update:download"),
    install: (): Promise<"quitting" | "opened"> => invoke("update:install"),
    onProgress: (cb: (p: { received: number; total: number }) => void): Unsubscribe => on("update:progress", cb),
    onCheckRequested: (cb: () => void): Unsubscribe => on("menu:check-updates", cb),
  },

  project: {
    /** L'icône choisie du projet (data URL), ou null : on montre la générée. */
    icon: (project: string): Promise<string | null> => invoke("project:icon", project),
    /** Ouvre un sélecteur d'image et la pose comme icône. Null si annulé. */
    chooseIcon: (project: string): Promise<string | null> => invoke("project:choose-icon", project),
    clearIcon: (project: string): Promise<boolean> => invoke("project:clear-icon", project),
    onIconChanged: (cb: (payload: { project: string; icon: string | null }) => void): Unsubscribe => on("project:icon-changed", cb),
    /** La file de tâches du projet (`.zyvro/tasks.json`). */
    tasks: (project: string): Promise<TaskFile> => invoke("tasks:read", project),
    saveTasks: (project: string, file: TaskFile): Promise<TaskFile> => invoke("tasks:write", project, file),
    /** La file changée par une autre fenêtre. */
    onTasksChanged: (cb: (payload: { project: string; file: TaskFile }) => void): Unsubscribe => on("tasks:changed", cb),
    /** La mémoire du projet (ZYVRO.md) et son état. */
    memory: (project: string): Promise<MemoryInfo> => invoke("memory:read", project),
    saveMemory: (project: string, text: string): Promise<MemoryInfo> => invoke("memory:write", project, text),
    /** Le fichier de mémoire du projet : un chemin relatif, ou null pour ZYVRO.md. */
    setMemoryFile: (project: string, relative: string | null): Promise<MemoryInfo> => invoke("memory:set-file", project, relative),
    /** Choisir le fichier de mémoire dans le Finder ; null si on annule. */
    pickMemoryFile: (project: string): Promise<MemoryInfo | null> => invoke("memory:pick-file", project),
    choose: (): Promise<string | null> => invoke("project:choose"),
    create: (): Promise<string | null> => invoke("project:create"),
    open: (dir: string): Promise<OpenResult> => invoke("project:open", dir),
    /** Un nouveau Zyvro : l'accueil, sur le moteur de la maison, les projets ouverts restant ouverts. */
    home: (): Promise<{ root: string | null; daemon: DaemonInfo | null }> => invoke("project:home"),
    /** Basculer vers un projet déjà ouvert dans cette fenêtre. */
    switch: (dir: string): Promise<OpenResult | null> => invoke("project:switch", dir),
    /** Les projets ouverts dans cette fenêtre, et lequel est actif. */
    list: (): Promise<{ projects: { project: string; name: string }[]; active: { project: string; name: string } | null }> =>
      invoke("project:list"),
    current: (): Promise<OpenResult | null> => invoke("project:current"),
    close: (): Promise<{
      root: string | null
      daemon: DaemonInfo | null
      projects: { project: string; name: string }[]
      active: { project: string; name: string } | null
    }> => invoke("project:close"),
    recents: (): Promise<Recent[]> => invoke("project:recents"),
    forgetRecents: (): Promise<Recent[]> => invoke("project:forget-recents"),
    /** Le fichier regardé, retenu pour Open Recent et ⌘P. */
    fileOpened: (relative: string): Promise<boolean> => invoke("recents:file-opened", relative),
    /** Les fichiers récents du projet ouvert, relatifs, le plus récent d'abord. */
    recentFiles: (): Promise<string[]> => invoke("recents:files"),
  },

  /**
   * Le shell que le panneau ouvre.
   *
   * `$SHELL` est le défaut — le shell de connexion du compte — et il n'est pas
   * toujours celui qu'on a tous les jours : un émulateur de terminal peut être
   * réglé pour en lancer un autre. `choose(null)` revient au défaut.
   *
   * Les deux appels rendent la liste à jour, pour que le menu n'ait jamais à
   * redemander ce qu'il vient de changer.
   */
  shell: {
    list: (): Promise<Shell[]> => invoke("shell:list"),
    choose: (file: string | null): Promise<Shell[]> => invoke("shell:choose", file),
  },

  files: {
    list: (relative: string): Promise<DirEntry[]> => invoke("files:list", relative),
    /** `force` : « Open Anyway », le texte même d'un fichier qui a l'air binaire. */
    read: (relative: string, force = false): Promise<FileRead> => invoke("files:read", relative, force),
    write: (relative: string, text: string): Promise<boolean> =>
      invoke("files:write", relative, text),
    // L'arbre dit ce qu'il ouvre et ce qu'il replie ; le principal ne surveille
    // que ça. `onChanged` ne dit pas ce qui a changé, seulement où : le rendu
    // sait relire un dossier, et une liste de différences à appliquer à la main
    // serait une seconde vérité à côté de celle qui marche.
    // Le chemin d'un fichier lâché depuis le Finder.
    //
    // `File.path` n'existe plus : Electron l'a retiré en 32, et le rendu n'a
    // aucun autre moyen de savoir d'où vient un fichier déposé — un `File` est
    // du contenu, pas un emplacement. `webUtils.getPathForFile` est le
    // remplacement, et il vit ici parce qu'il vit dans `electron`.
    droppedPath: (file: File): string => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        // Un fichier qui ne vient pas du disque — une image collée depuis une
        // page web — n'a pas de chemin, et ce n'est pas une erreur.
        return ""
      }
    },
    /**
     * Copier dans le projet des fichiers lâchés depuis le Finder.
     *
     * Prend les `File` du dépôt, pas des chemins : c'est ici, et nulle part
     * ailleurs, que ces fichiers deviennent des chemins. Le rendu ne peut pas
     * nommer un fichier du disque qu'il n'a pas reçu d'un geste de la
     * personne, et ce qui ne vient pas du disque rend un chemin vide, écarté.
     * Rend les chemins écrits, relatifs au projet.
     */
    importDropped: (dropped: File[], intoDir: string): Promise<string[]> => {
      const sources: string[] = []
      for (const file of dropped) {
        try {
          const absolute = webUtils.getPathForFile(file)
          if (absolute) sources.push(absolute)
        } catch {
          // Une image collée depuis une page n'a pas d'emplacement.
        }
      }
      return invoke("files:import", sources, intoDir)
    },
    /**
     * Ouvrir des fichiers lâchés depuis le bureau, où qu'ils soient. Comme
     * `importDropped`, prend les `File` du dépôt : le rendu ne nomme pas le
     * disque. Rend le chemin d'onglet de chacun (voir shared/external).
     */
    openDropped: (dropped: File[]): Promise<string[]> => {
      const sources: string[] = []
      for (const file of dropped) {
        try {
          const absolute = webUtils.getPathForFile(file)
          if (absolute) sources.push(absolute)
        } catch {
          // Pas d'emplacement : rien à ouvrir.
        }
      }
      return invoke("files:open-external", sources)
    },
    /** File › Open File… : la boîte du système, puis comme `openDropped`. */
    chooseExternal: (): Promise<string[]> => invoke("files:choose-external"),
    /** Lesquels de ces chemins relatifs sont des fichiers du projet. */
    exist: (relatives: string[]): Promise<boolean[]> => invoke("files:exist", relatives),
    /** Tous les fichiers du projet, relatifs, pour Quick Open (⌘P). */
    all: (): Promise<{ files: string[]; truncated: boolean }> => invoke("files:all"),
    watch: (relative: string): Promise<boolean> => invoke("files:watch", relative),
    unwatch: (relative: string): Promise<boolean> => invoke("files:unwatch", relative),
    onChanged: (cb: (payload: { dir: string }) => void): Unsubscribe => on("files:changed", cb),

    create: (relative: string, kind: "file" | "directory"): Promise<boolean> =>
      invoke("files:create", relative, kind),
    rename: (from: string, to: string): Promise<boolean> => invoke("files:rename", from, to),
    /**
     * Coller dans un dossier. Rend le chemin retenu, qui n'est pas toujours
     * celui demandé : rien n'est jamais écrasé, donc un nom pris en fait naître
     * un libre — « notes 2.txt ».
     */
    paste: (from: string, intoDir: string, mode: "copy" | "move"): Promise<string> =>
      invoke("files:paste", from, intoDir, mode),
    remove: (relative: string): Promise<boolean> => invoke("files:delete", relative),
    reveal: (relative: string): Promise<boolean> => invoke("shell:reveal", relative),
    /** Ouvrir avec le programme par défaut du système, comme un double-clic. */
    openExternally: (relative: string): Promise<boolean> => invoke("shell:open", relative),
    /** L'adresse d'une vidéo ou d'un son du projet, pour <video>/<audio>. */
    mediaUrl: (relative: string): Promise<string> => invoke("files:media-url", relative),
  },

  // Chercher dans le projet, et remplacer — dans les fichiers qu'on n'a pas
  // ouverts, ce qui est le propre de cette fonction.
  search: {
    find: (query: SearchQuery): Promise<SearchResult> => invoke("search:find", query),
    replace: (
      query: SearchQuery,
      replacement: string,
      targets: ReplaceTarget[] | null
    ): Promise<ReplaceResult> => invoke("search:replace", query, replacement, targets),
  },


  // Shell + Agents : un harnais lancé dans son interface native, avec la
  // configuration choisie, et sa session gardée pour la rouvrir.
  agentShell: {
    /** Le catalogue de skills, comme message pour un agent déjà lancé ; vide s'il n'y a rien. */
    skillsBrief: (kind: AgentKind, agentSettings: AgentSettings): Promise<string> =>
      invoke("agentshell:skills-brief", kind, agentSettings),
    /** Lancer (ou reprendre, si `spec.resume` nomme un enregistrement) un agent dans un shell. */
    open: (
      spec: NativeSpec,
      context: { workflows: { id: string; name: string; description?: string }[]; agentSettings: AgentSettings },
      cols: number,
      rows: number
    ): Promise<{ id: string; pty: boolean; banner?: string; existing?: boolean; record: AgentShellRecord }> =>
      invoke("agentshell:open", spec, context, cols, rows),
    list: (): Promise<{ records: AgentShellRecord[]; live: string[] }> => invoke("agentshell:list"),
    /** Changer le modèle (et l'effort) d'une session du même harnais, avant de la rouvrir. */
    switch: (id: string, changes: { model: string | null; effort: string | null }): Promise<boolean> =>
      invoke("agentshell:switch", id, changes),
    /** Les sessions qui étaient ouvertes à l'arrêt de l'application. */
    restorable: (max: number, dir?: string): Promise<AgentShellRecord[] | null> => invoke("agentshell:restorable", max, dir),
    rename: (id: string, name: string): Promise<boolean> => invoke("agentshell:rename", id, name),
    /** La première demande tapée dans la session : son nom, si elle n'en a pas. */
    autoTitle: (id: string, text: string): Promise<boolean> => invoke("agentshell:auto-title", id, text),
    /** L'oublier — et l'arrêter si elle tourne. */
    forget: (id: string): Promise<boolean> => invoke("agentshell:forget", id),
    /** La liste a changé : une session s'est ouverte, terminée, ou a appris son identifiant. */
    onChanged: (cb: () => void): Unsubscribe => on("agentshell:changed", cb),
  },

  terminal: {
    /**
     * Ouvrir un shell. `cwd` ne sert qu'à rouvrir là où on était : le principal
     * ne l'accepte que s'il l'a lui-même gardé pour ce projet.
     */
    create: (
      cols: number,
      rows: number
    ): Promise<{ id: string; pty: boolean; banner?: string }> => invoke("terminal:create", cols, rows),
    /** Fermer un shell pour de bon : il ne sera pas rouvert avec le projet. */
    close: (id: string): Promise<boolean> => invoke("terminal:close", id),
    /**
     * Les shells de ce projet qui tournent encore.
     *
     * Demandé au démarrage : un rechargement du rendu ne tue pas les ptys, il
     * les oublie — ce sont des enfants du processus principal.
     */
    running: (): Promise<{ id: string; pty: boolean; label?: string; tab: number; agentShell?: string }[]> =>
      invoke("terminal:running"),
    /** Ce qu'un shell a déjà écrit. À demander une fois l'identifiant adopté. */
    replay: (id: string): Promise<boolean> => invoke("terminal:replay", id),
    layout: (groups: string[][]): Promise<boolean> => invoke("terminal:layout", groups),
    write: (id: string, data: string): Promise<boolean> => invoke("terminal:write", id, data),
    resize: (id: string, cols: number, rows: number): Promise<boolean> =>
      invoke("terminal:resize", id, cols, rows),
    dispose: (id: string): Promise<boolean> => invoke("terminal:dispose", id),
    onData: (cb: (p: { id: string; data: string }) => void): Unsubscribe => on("terminal:data", cb),
    onExit: (cb: (p: { id: string; code: number }) => void): Unsubscribe => on("terminal:exit", cb),
  },

  // Le navigateur de test. Le rendu monte la vue et annonce son contenu ; le
  // processus principal lui demande d'ouvrir l'onglet quand un agent le
  // réclame.
  browser: {
    attach: (contentsId: number, tabId: string): Promise<boolean> =>
      invoke("browser:attach", contentsId, tabId),
    visited: (contentsId: number, url: string): Promise<boolean> =>
      invoke("browser:visited", contentsId, url),
    devtools: (
      contentsId: number,
      open: boolean,
      bounds: { x: number; y: number; width: number; height: number } | null
    ): Promise<boolean> => invoke("browser:devtools", contentsId, open, bounds),
    devtoolsBounds: (
      contentsId: number,
      bounds: { x: number; y: number; width: number; height: number } | null
    ): Promise<boolean> => invoke("browser:devtools-bounds", contentsId, bounds),
    // `view` dit laquelle : un identifiant d'onglet pour piloter celle-là, la
    // chaîne vide pour réutiliser celle qui est ouverte, « new » pour en ouvrir
    // une de plus.
    onOpen: (cb: (payload: { view: string }) => void): Unsubscribe => on("browser:open", cb),
    // Le processus principal demande la vue d'accueil des outils avant de
    // pouvoir les y dessiner : c'est le rendu qui la monte.
    onDevtoolsOpen: (cb: (payload: { view: string }) => void): Unsubscribe => on("browser:devtools-open", cb),
    onDevtoolsClosed: (cb: (payload: { view: string }) => void): Unsubscribe => on("browser:devtools-closed", cb),
    // Les vues sans tête : ni onglet ni fenêtre, mais la barre latérale les
    // liste. `headless` rend la liste à l'ouverture, `onHeadless` la pousse à
    // chaque changement (une vue ouverte, fermée, un titre ou une adresse).
    headless: (): Promise<Array<{ view: string; title: string; url: string }>> => invoke("browser:headless"),
    closeHeadless: (view: string): Promise<boolean> => invoke("browser:headless-close", view),
    onHeadless: (cb: (views: Array<{ view: string; title: string; url: string }>) => void): Unsubscribe =>
      on("browser:headless", cb),
    // Un ordre venu du principal (Home Assistant, un agent) : fermer cet onglet.
    onClose: (cb: (payload: { view: string }) => void): Unsubscribe => on("browser:close", cb),
    // L'onglet navigateur au premier plan (vide quand ce n'en est pas un) : le
    // principal ne le voit pas, et `zyvro_browser_tabs` doit pouvoir le dire.
    active: (view: string): void => ipcRenderer.send("browser:active", view),
  },

  agent: {
    skills: (kind: AgentKind): Promise<SkillCatalog> => invoke("agent:skills", kind),
    downloadPack: (repository: string): Promise<SkillPack> => invoke("agent:download-pack", repository),
    send: (
      kind: AgentKind,
      prompt: string,
      workflows: WorkflowRef[],
      conversationId: string,
      model: string | null,
      images: string[],
      permission: Permission,
      advancedSkills = false,
      agentSettings?: AgentSettings
    ): Promise<string> =>
      invoke("agent:send", kind, prompt, { workflows, permission, advancedSkills, agentSettings }, conversationId, model, images),
    // Une demande de permission venue de la CLI, et la réponse de la personne.
    // `questions` présent : c'est un formulaire, et la réponse porte `answers`.
    onPermission: (
      cb: (payload: { id: string; tool: string; input: Record<string, unknown>; questions?: AgentQuestion[] }) => void
    ): Unsubscribe => on("agent:permission", cb),
    // La demande n'attend plus : réglée ailleurs, tour interrompu, délai passé.
    onPermissionGone: (cb: (payload: { id: string }) => void): Unsubscribe => on("agent:permission-gone", cb),
    answerPermission: (id: string, allow: boolean, answers?: QuestionAnswers): Promise<boolean> =>
      invoke("agent:permission-answer", id, allow, answers),
    attach: (
      conversationId: string,
      name: string,
      bytes: Uint8Array
    ): Promise<{ id: string; name: string; mime: string }> =>
      invoke("agent:attach", conversationId, name, bytes),
    detach: (conversationId: string, id: string): Promise<void> =>
      invoke("agent:detach", conversationId, id),
    models: (kind: AgentKind): Promise<ModelChoices> => invoke("agent:models", kind),
    /**
     * Ouvrir ce harnais dans un shell du panneau, dans son interface à lui.
     *
     * Pour qui préfère l'interface de la CLI à celle du panneau. Le shell part
     * avec ce que le panneau aurait utilisé : le dossier du projet, les
     * serveurs MCP, et le modèle choisi — visé chez un fournisseur local s'il
     * l'est.
     */
    loginShell: (kind: AgentKind, cols: number, rows: number): Promise<{ id: string; pty: boolean; banner?: string }> =>
      invoke("agent:login-shell", kind, cols, rows),
    shell: (
      kind: AgentKind,
      model: string | null,
      cols: number,
      rows: number,
      // La conversation du panneau à reprendre dans ce shell, s'il y en a une.
      conversationId: string | null = null
    ): Promise<{ id: string; pty: boolean; banner?: string }> =>
      invoke("agent:shell", kind, model, cols, rows, conversationId),
    // Ce qu'une puce affiche d'elle-même. Une adresse `data:`, ou rien quand le
    // fichier n'est plus là.
    thumbnail: (conversationId: string, id: string): Promise<string | null> =>
      invoke("agent:thumbnail", conversationId, id),
    /** Montrer l'image dans son dossier — l'original lu par un outil quand il existe. */
    imageReveal: (conversationId: string, id: string, source?: string | null): Promise<"original" | "copy"> =>
      invoke("agent:image-reveal", conversationId, id, source ?? null),
    /** L'ouvrir dans l'application par défaut de la machine. */
    imageOpen: (conversationId: string, id: string, source?: string | null): Promise<boolean> =>
      invoke("agent:image-open", conversationId, id, source ?? null),
    /** « Enregistrer sous » ; rend le chemin écrit, ou null si l'on a annulé. */
    imageSave: (conversationId: string, id: string, name: string, source?: string | null): Promise<string | null> =>
      invoke("agent:image-save", conversationId, id, name, source ?? null),
    // Les commandes en barre oblique que ce harnais annonce. Elles viennent de
    // lui et de ses greffons, jamais d'une liste écrite ici.
    commands: (kind: AgentKind): Promise<string[]> => invoke("agent:commands", kind),
    /** La ligne à taper pour ouvrir ce harnais dans le terminal, sur cette conversation. */
    /** Réécrire une demande avant de l'envoyer (auto-synthèse, shared/synthesize). */
    synthesize: (text: string, mode: string, kind: string): Promise<string> => invoke("agent:synthesize", text, mode, kind),
    /** Les harnais présents sur cette machine, et npm pour installer les autres. */
    installed: (): Promise<{ harnesses: Record<AgentKind, boolean>; npm: boolean }> => invoke("agent:installed"),
    /** Un onglet du terminal qui lance `npm install -g` pour ce harnais. */
    installShell: (kind: AgentKind, cols: number, rows: number): Promise<{ id: string; pty: boolean; banner?: string }> =>
      invoke("agent:install-shell", kind, cols, rows),
    interactiveCommand: (kind: AgentKind, conversationId: string): Promise<string> =>
      invoke("agent:interactive-command", kind, conversationId),
    onCommands: (cb: (p: { kind: AgentKind; commands: string[] }) => void): Unsubscribe =>
      on("agent:commands", cb),
    // Ce vers quoi la session travaille. `goal: null` veut dire « il n'y en a
    // plus », ce qui n'est pas la même chose que ne rien envoyer.
    onGoal: (cb: (p: { conversationId: string; goal: Goal | null }) => void): Unsubscribe =>
      on("agent:goal", cb),
    // Une session qui a rendez-vous avec elle-même. `pending: null` veut dire
    // qu'il n'y en a plus — le réveil est parti, ou on l'a arrêté.
    onScheduled: (cb: (p: { conversationId: string; pending: Pending | null }) => void): Unsubscribe =>
      on("agent:scheduled", cb),
    unschedule: (conversationId: string): Promise<boolean> => invoke("agent:unschedule", conversationId),
    // Un tour parti tout seul, à la fin d'un compte à rebours. La fenêtre n'a
    // rien envoyé : c'est par là qu'elle l'apprend et lui fait une place.
    onWoke: (cb: (p: { conversationId: string; turnId: string; prompt: string }) => void): Unsubscribe =>
      on("agent:woke", cb),
    // Les tâches de fond de Claude dans une conversation (main/agent.ts,
    // « garer ») : la liste entière à chaque changement, vide quand il n'y en a
    // plus.
    onBackground: (cb: (p: { conversationId: string; tasks: BackgroundTask[] }) => void): Unsubscribe =>
      on("agent:background", cb),
    /** Arrêter ces tâches, et le processus qui les porte. */
    stopBackground: (conversationId: string): Promise<boolean> => invoke("agent:stop-background", conversationId),
    /** Une tâche de fond vient de finir (ou d'être arrêtée), avec son statut. */
    onBackgroundEnded: (cb: (p: { conversationId: string; task: BackgroundEnd }) => void): Unsubscribe =>
      on("agent:background-ended", cb),
    /** La fin du journal d'une tâche de fond, par son id ; null s'il n'y en a pas. */
    backgroundOutput: (taskId: string): Promise<string | null> => invoke("agent:background-output", taskId),
    conversations: (): Promise<Conversation[]> => invoke("agent:conversations"),
    remember: (conversation: Conversation): Promise<void> =>
      invoke("agent:remember", conversation),
    forget: (id: string): Promise<void> => invoke("agent:forget", id),
    cancel: (id: string): Promise<boolean> => invoke("agent:cancel", id),
    /** Glisser un message dans le tour `id` pendant qu'il tourne. */
    steer: (id: string, text: string): Promise<boolean> => invoke("agent:steer", id, text),
    onText: (cb: (p: { id: string; text: string }) => void): Unsubscribe => on("agent:text", cb),
    onTool: (
      cb: (p: {
        id: string
        callId: string
        name: string
        running: string
        done: string
        shape: ToolShape
        detail: string
        plan: PlanItem[]
      }) => void
    ): Unsubscribe => on("agent:tool", cb),
    onToolResult: (
      cb: (p: {
        id: string
        callId: string
        output: string
        isError: boolean
        // Ce que l'outil a MONTRÉ. Des identifiants, pas des octets : l'image
        // est déjà écrite à côté de la conversation, et se redemande par
        // `thumbnail`.
        images: { id: string; name: string }[]
      }) => void
    ): Unsubscribe => on("agent:tool-result", cb),
    onModel: (cb: (p: { id: string; conversationId: string; model: string }) => void): Unsubscribe =>
      on("agent:model", cb),
    // Le harnais vient de compacter le contexte. Le résumé est ce qu'il a
    // imprimé ; la fenêtre remplace l'historique par là.
    onCompacted: (cb: (p: { id: string; conversationId?: string; summary: string }) => void): Unsubscribe =>
      on("agent:compacted", cb),
    // Ce qu'un tour a dépensé, tel que le CLI le rapporte à la fin. Il arrive
    // avec le flux : rien n'est demandé en plus pour l'obtenir.
    /**
     * Les tours encore en vol dans cette fenêtre.
     *
     * Ce que le rendu demande au démarrage : en développement il se recharge à
     * chaque fichier modifié, et le tour que le processus principal fait
     * tourner lui survit.
     */
    running: (): Promise<{ id: string; conversationId: string; prompt: string; startedAt?: number }[]> => invoke("agent:running"),
    /** Rejouer ce qu'un tour a déjà imprimé. À demander une fois lié, pas avant. */
    replay: (id: string): Promise<boolean> => invoke("agent:replay", id),
    onUsage: (cb: (p: { id: string } & Spent) => void): Unsubscribe => on("agent:usage", cb),
    onError: (cb: (p: { id: string; message: string }) => void): Unsubscribe => on("agent:error", cb),
    onDone: (cb: (p: { id: string }) => void): Unsubscribe => on("agent:done", cb),
    /** Un message glissé dans le tour `id` vient d'être pris par l'agent. */
    onSteered: (cb: (p: { id: string; text: string }) => void): Unsubscribe => on("agent:steered", cb),
  },

  engine: {
    /**
     * Un moteur, avec ou sans projet.
     *
     * Le dossier d'accueil sert quand rien n'est ouvert : les fournisseurs sont
     * globaux, les agents le sont aussi tant qu'aucun projet ne l'est, et les
     * uns comme les autres passent par le moteur.
     */
    ensure: (): Promise<{ project: string | null; root: string | null; daemon: DaemonInfo | null }> =>
      invoke("engine:ensure"),

    /**
     * Le moteur local est mort sans qu'on le lui demande.
     *
     * Il n'y a rien à faire depuis le rendu — c'est le processus principal qui
     * le relancerait — mais il y a quelque chose à ne plus dire : la barre
     * d'état annonce « moteur local sur le port 50829 », et ce port ne répond
     * plus. Un chiffre faux est pire qu'un chiffre absent.
     */
    onStopped: (cb: (p: { code: number | null; log: string }) => void): Unsubscribe => on("engine:stopped", cb),
  },

  /** L'icône de capture : ses réglages, gardés par le processus principal. */
  capture: {
    settings: (): Promise<CaptureSettingsView> => invoke("capture:settings"),
    update: (patch: Partial<CaptureSettings>): Promise<CaptureSettingsView> =>
      invoke("capture:update-settings", patch),
    chooseFolder: (): Promise<CaptureSettingsView> => invoke("capture:choose-folder"),
    /** Lancer une capture (image) ou un enregistrement (vidéo), sans l'icône. */
    start: (kind: "image" | "video"): Promise<boolean> => invoke("capture:start", kind),
  },
  // Settings › Browser (main/browserImport) : importer les connexions d'un
  // profil Chromium dans le navigateur de Studio, ou les effacer toutes.
  browserImport: {
    status: (): Promise<BrowserImportStatus> => invoke("browser-import:status"),
    run: (browser: string, profile: string, sites: string, passwords: boolean): Promise<BrowserImportResult> =>
      invoke("browser-import:run", browser, profile, sites, passwords),
    forgetPasswords: (): Promise<void> => invoke("browser-import:forget-passwords"),
    /** Ouvre la fenêtre de choix d'un fichier CSV ; null si on annule. */
    passwordsCsv: (): Promise<{ imported: number; skipped: number; file: string } | null> => invoke("browser-import:passwords-csv"),
    trashCsv: (): Promise<void> => invoke("browser-import:trash-csv"),
    clear: (): Promise<number> => invoke("browser-import:clear"),
  },
  // Home Assistant (main/homeassistant) : le lien que la personne allume.
  homeAssistant: {
    status: (): Promise<HaStatus> => invoke("homeassistant:status"),
    configure: (patch: { urls?: string[]; autoConnect?: boolean }): Promise<HaStatus> => invoke("homeassistant:configure", patch),
    /** Se connecter avec son compte Home Assistant, dans une fenêtre à part. */
    login: (base: string): Promise<HaStatus> => invoke("homeassistant:login", base),
    /** Ou un jeton longue durée créé dans le profil de Home Assistant. */
    useToken: (token: string): Promise<HaStatus> => invoke("homeassistant:token", token),
    connect: (): Promise<HaStatus> => invoke("homeassistant:connect"),
    disconnect: (): Promise<HaStatus> => invoke("homeassistant:disconnect"),
    logout: (): Promise<HaStatus> => invoke("homeassistant:logout"),
    /** Le dossier où l'assistant peut créer des projets : choisi par la fenêtre du système. */
    chooseProjectsFolder: (): Promise<HaStatus> => invoke("homeassistant:choose-projects-folder"),
    clearProjectsFolder: (): Promise<HaStatus> => invoke("homeassistant:clear-projects-folder"),
    onChanged: (cb: (status: HaStatus) => void): Unsubscribe => on("homeassistant:changed", cb),
    /** Home Assistant demande d'ouvrir un projet ou un agent dans cette fenêtre. */
    onOpen: (cb: (request: HaOpenRequest) => void): Unsubscribe => on("homeassistant:open", cb),
    /** Dire au principal que c'est fait, ou pourquoi ça ne l'est pas. */
    opened: (id: string, error: string | null): Promise<void> => invoke("homeassistant:opened", id, error),
  },
  // Le bouton bug : envoyer un rapport, et savoir s'il y a des erreurs à dire.
  bug: {
    /** Envoie la description et l'état du rendu ; rend l'identifiant du rapport. */
    report: (kind: "manual" | "crash", description: string, renderer: unknown): Promise<string> =>
      invoke("bug:report", kind, description, renderer),
    /** Une erreur vue par le rendu, au journal. */
    incident: (source: string, message: string): Promise<boolean> => invoke("bug:incident", source, message),
    unreported: (): Promise<number> => invoke("bug:unreported"),
    onIncidents: (cb: (count: number) => void): Unsubscribe => on("bug:incidents", cb),
  },
  account: {
    current: (): Promise<Account | null> => invoke("account:current"),
    signIn: (email: string, password: string): Promise<Account> =>
      invoke("account:sign-in", email, password),
    signOut: (): Promise<null> => invoke("account:sign-out"),
  },

  // Les plugins d'agent chargés sur ce poste : livrés, installés, du projet.
  plugins: {
    list: (): Promise<PluginList> => invoke("plugins:list"),
    uninstall: (name: string): Promise<boolean> => invoke("plugins:uninstall", name),
  },

  // Git. The shapes are imported from the main process rather than restated
  // here, the same rule the store types follow two blocks up and for the same
  // reason: a description of somebody else's data that lives in two places
  // disagrees with itself eventually.
  // La capture d'une zone. Le rendu ne peut pas photographier sa propre
  // fenêtre — c'est le processus principal qui la possède — donc il décrit la
  // région et reçoit en retour où l'image est partie.
  shots: {
    // Trois temps : on photographie, la fenêtre demande quoi en faire, puis on
    // garde ou on partage. Les octets restent côté principal entre les deux —
    // les faire traverser le pont deux fois pour rien coûterait quelques
    // mégaoctets à chaque capture.
    capture: (
      rect: { x: number; y: number; width: number; height: number },
      label?: string
    ): Promise<{ preview: string; bytes: number }> => invoke("shots:capture", rect, label),
    save: (): Promise<string> => invoke("shots:save"),
    share: (): Promise<string> => invoke("shots:share"),
  },

  // Les réglages dans un fichier : `<dossier de l'app>/settings.json`, et
  // Export / Import par de vraies boîtes de dialogue.
  settingsFile: {
    read: (): Promise<{ path: string; settings: unknown | null }> => invoke("settings:file-read"),
    write: (settings: unknown): Promise<string> => invoke("settings:file-write", settings),
    reveal: (): Promise<string> => invoke("settings:reveal"),
    exportTo: (settings: unknown): Promise<string | null> => invoke("settings:export", settings),
    importFrom: (): Promise<{ path: string; settings: unknown } | null> => invoke("settings:import"),
  },

  git: {
    repositories: (): Promise<{ selected: string; repositories: RepositorySummary[] }> =>
      invoke("git:repositories"),
    selectRepo: (name: string): Promise<string> => invoke("git:select-repo", name),
    status: (): Promise<GitStatus | NoRepository> => invoke("git:status"),
    init: (): Promise<void> => invoke("git:init"),
    stage: (paths: string[]): Promise<void> => invoke("git:stage", paths),
    unstage: (paths: string[]): Promise<void> => invoke("git:unstage", paths),
    discard: (paths: string[]): Promise<void> => invoke("git:discard", paths),
    commit: (message: string, options: CommitOptions = {}): Promise<void> =>
      invoke("git:commit", message, options),
    diff: (path: string, staged: boolean): Promise<string> => invoke("git:diff", path, staged),
    /** Le fichier au dernier commit, chemin relatif au projet ; null s'il n'y en a pas. */
    headText: (path: string): Promise<string | null> => invoke("git:head-text", path),
    fileAt: (path: string, revision: string, fromProject = false): Promise<string> =>
      invoke("git:file-at", path, revision, fromProject),
    log: (limit?: number): Promise<LogEntry[]> => invoke("git:log", limit),
    /** La Timeline d'un fichier : ses commits, renommages suivis. */
    fileLog: (path: string): Promise<FileCommit[]> => invoke("git:file-log", path),
    branches: (): Promise<string[]> => invoke("git:branches"),
    checkout: (branch: string): Promise<void> => invoke("git:checkout", branch),
    createBranch: (name: string): Promise<void> => invoke("git:create-branch", name),
    fetch: (): Promise<void> => invoke("git:fetch"),
    pull: (): Promise<void> => invoke("git:pull"),
    push: (): Promise<void> => invoke("git:push"),
    pushTo: (remote: string, setUpstream: boolean): Promise<void> =>
      invoke("git:push-to", remote, setUpstream),
    pushTags: (): Promise<void> => invoke("git:push-tags"),
    remotes: (): Promise<Remote[]> => invoke("git:remotes"),
    addRemote: (name: string, url: string): Promise<void> => invoke("git:add-remote", name, url),
    removeRemote: (name: string): Promise<void> => invoke("git:remove-remote", name),
    stashList: (): Promise<Stash[]> => invoke("git:stash-list"),
    stash: (message: string, includeUntracked: boolean): Promise<void> =>
      invoke("git:stash", message, includeUntracked),
    stashPop: (index: number): Promise<void> => invoke("git:stash-pop", index),
    stashApply: (index: number): Promise<void> => invoke("git:stash-apply", index),
    stashDrop: (index: number): Promise<void> => invoke("git:stash-drop", index),
    tags: (): Promise<string[]> => invoke("git:tags"),
    createTag: (name: string, message: string): Promise<void> =>
      invoke("git:create-tag", name, message),
    deleteTag: (name: string): Promise<void> => invoke("git:delete-tag", name),
    renameBranch: (from: string, to: string): Promise<void> =>
      invoke("git:rename-branch", from, to),
    deleteBranch: (name: string, force: boolean): Promise<void> =>
      invoke("git:delete-branch", name, force),
    output: (): Promise<GitCommandLog[]> => invoke("git:output"),
    agent: (): Promise<"claude" | "codex" | null> => invoke("git:agent"),
    suggestMessage: (): Promise<string> => invoke("git:suggest-message"),
    clone: (url: string): Promise<string | null> => invoke("git:clone", url),
  },

  openExternal: (url: string): Promise<boolean> => invoke("shell:open-external", url),

  window: {
    /** La fenêtre est-elle en plein écran, maintenant. */
    isFullScreen: (): Promise<boolean> => invoke("window:is-fullscreen"),
    onFullScreen: (cb: (on: boolean) => void): Unsubscribe => on("window:fullscreen", cb),
  },

  menu: {
    onOpenProject: (cb: () => void): Unsubscribe => on("menu:open-project", cb),
    onNewProject: (cb: () => void): Unsubscribe => on("menu:new-project", cb),
    onOpenPath: (cb: (dir: string) => void): Unsubscribe => on("menu:open-path", cb),
    /** Au lancement : les projets ouverts à la dernière fermeture. */
    onRestoreProjects: (cb: (session: { projects: string[]; active: string | null }) => void): Unsubscribe =>
      on("menu:restore-projects", cb),
    onCloseProject: (cb: () => void): Unsubscribe => on("menu:close-project", cb),
    onForgetRecents: (cb: () => void): Unsubscribe => on("menu:forget-recents", cb),
    onToggleSidebar: (cb: () => void): Unsubscribe => on("menu:toggle-sidebar", cb),
    onSave: (cb: () => void): Unsubscribe => on("menu:save", cb),
    onSaveAll: (cb: () => void): Unsubscribe => on("menu:save-all", cb),
    onCloseTab: (cb: () => void): Unsubscribe => on("menu:close-tab", cb),
    onReopenTab: (cb: () => void): Unsubscribe => on("menu:reopen-tab", cb),
    onQuickOpen: (cb: () => void): Unsubscribe => on("menu:quick-open", cb),
    onOpenSettings: (cb: () => void): Unsubscribe => on("menu:open-settings", cb),
    onMarkdownPreview: (cb: () => void): Unsubscribe => on("menu:markdown-preview", cb),
    onClearTerminal: (cb: () => void): Unsubscribe => on("menu:clear-terminal", cb),
    onGoToSymbol: (cb: () => void): Unsubscribe => on("menu:go-to-symbol", cb),
    onGoToLine: (cb: () => void): Unsubscribe => on("menu:go-to-line", cb),
    onFormatDocument: (cb: () => void): Unsubscribe => on("menu:format-document", cb),
    onOpenFileDialog: (cb: () => void): Unsubscribe => on("menu:open-file", cb),
    onSplitEditor: (cb: () => void): Unsubscribe => on("menu:split-editor", cb),
    onSplitTerminal: (cb: () => void): Unsubscribe => on("menu:split-terminal", cb),
    onAgentShell: (cb: () => void): Unsubscribe => on("menu:agent-shell", cb),
    onFilterFiles: (cb: () => void): Unsubscribe => on("menu:filter-files", cb),
    onOpenRecentFile: (cb: (relative: string) => void): Unsubscribe => on("menu:open-recent-file", cb),
    onProblems: (cb: () => void): Unsubscribe => on("menu:problems", cb),
    onCommandPalette: (cb: () => void): Unsubscribe => on("menu:command-palette", cb),
    /** Le menu de l'application, à plat, pour la palette de commandes. */
    list: (): Promise<{ id: string; label: string; group: string; accelerator: string }[]> =>
      invoke("menu:list"),
    /** Faire ce que fait une entrée du menu, désignée par son chemin. */
    run: (id: string): Promise<boolean> => invoke("menu:run", id),
    /** Le menu de l'application en arbre, pour la barre de menus dessinée sous Windows. */
    tree: (): Promise<MenuNode[]> => invoke("menu:tree"),
    /** Faire ce que fait l'entrée à cette position, si elle porte toujours ce nom. */
    runAt: (at: number[], label: string): Promise<boolean> => invoke("menu:run-at", at, label),
    onToggleTerminal: (cb: () => void): Unsubscribe => on("menu:toggle-terminal", cb),
    onFindInFile: (cb: () => void): Unsubscribe => on("menu:find-in-file", cb),
    onFindInProject: (cb: () => void): Unsubscribe => on("menu:find-in-project", cb),
    onAgentAction: (cb: (action: "focus" | "new" | "sessions" | "login") => void): Unsubscribe => on("menu:agent-action", cb),
    onToggleAgent: (cb: () => void): Unsubscribe => on("menu:toggle-agent", cb),
  },
}

export type ZyvroBridge = typeof api

contextBridge.exposeInMainWorld("zyvro", api)
