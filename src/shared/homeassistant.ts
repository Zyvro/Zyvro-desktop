// Home Assistant : ce que Studio lui dit et comment il le calcule. Pur, sans
// Electron ni réseau, vérifié par `scripts/check-homeassistant.mjs`.
//
// Le sens de la connexion est voulu : c'est Studio qui va à Home Assistant
// (son websocket standard, `/api/websocket`), jamais l'inverse. Rien n'écoute
// sur le Mac, il n'y a pas de port à ouvrir ni de pare-feu qui demande quoi
// que ce soit, et le Mac qui part de la maison n'expose rien : la personne
// allume le lien quand elle veut, il passe par l'adresse locale ou par Nabu
// Casa. L'intégration côté Home Assistant vit dans son propre dépôt
// (Zyvro/Zyvro-homeassistant) et parle le même protocole, numéroté ici.

import { MAX_TURN, parseTranscript, recordTitle, type AgentShellRecord, type Turn } from "./agentShell"
import { isAgentKind, speaksCodex, type AgentKind } from "./harness"
import { COORD_MAX, WHEEL_MAX, clampNumber, isMouseOp, type MouseOp } from "./browserControl"

export const HA_PROTOCOL = 1

// L'identité OAuth de Studio auprès de Home Assistant.
//
// Home Assistant suit IndieAuth : un client est une URL, et l'adresse de retour
// est acceptée sans rien aller chercher quand elle est sur le même hôte que
// cette URL (homeassistant/components/auth/indieauth.py, `verify_redirect_uri`).
// Aucune page n'a donc besoin d'exister sur zyv.ro : la fenêtre de connexion
// intercepte la redirection avant qu'elle parte, et le code ne quitte jamais
// le Mac. Le nom est celui que Home Assistant affiche dans la liste des
// jetons de rafraîchissement du profil, d'où on le révoque.
export const HA_CLIENT_ID = "https://zyv.ro/studio/homeassistant"
export const HA_REDIRECT_URI = "https://zyv.ro/studio/homeassistant/callback"

/**
 * Une adresse de Home Assistant telle qu'on la garde : schéma, hôte et port,
 * sans chemin. Ce qu'on colle vient souvent de la barre d'adresse — la page de
 * connexion de Nabu Casa et ses trois kilomètres de paramètres —, on n'en
 * garde que l'origine. Null si ce n'est pas une adresse http(s).
 */
export function haBase(raw: string): string | null {
  const text = raw.trim()
  if (!text) return null
  let url: URL
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  if (!url.hostname || url.username || url.password) return null
  return url.origin
}

/** Le websocket de Home Assistant à cette adresse. */
export function haWebsocket(base: string): string {
  const url = new URL(base)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.pathname = "/api/websocket"
  return url.toString()
}

/** La page de connexion OAuth de Home Assistant, pour Studio. */
export function haAuthorizeUrl(base: string, state: string): string {
  const url = new URL("/auth/authorize", base)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("client_id", HA_CLIENT_ID)
  url.searchParams.set("redirect_uri", HA_REDIRECT_URI)
  url.searchParams.set("state", state)
  return url.toString()
}

/**
 * Le code que porte une adresse de retour, si c'est bien la nôtre et le bon
 * `state`. Une redirection vers ailleurs, ou un `state` qui n'est pas celui
 * qu'on a envoyé, ne donne rien : c'est quelqu'un d'autre qui répond.
 */
export function haCallbackCode(url: string, state: string): string | null {
  if (!url.startsWith(HA_REDIRECT_URI)) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (`${parsed.origin}${parsed.pathname}` !== HA_REDIRECT_URI) return null
  if (parsed.searchParams.get("state") !== state) return null
  const code = parsed.searchParams.get("code")
  return code && /^[\w.-]{8,512}$/.test(code) ? code : null
}

// ---- ce que l'agent est en train de faire ------------------------------------------------

export type AgentState = "working" | "waiting" | "idle" | "unknown"

/**
 * Au-delà de ce silence, un agent dont le tour n'est pas fini attend quelqu'un.
 *
 * Claude et codex redessinent leur écran tant qu'ils travaillent (le compteur,
 * l'animation), même pendant une commande longue. Quand ils s'arrêtent sur une
 * demande de permission ou une question, l'écran se fige. Huit secondes : plus
 * long que n'importe quel trou de dessin mesuré, assez court pour prévenir vite.
 */
export const WAITING_QUIET_MS = 8000

/**
 * Où en est le tour : « tool », l'agent s'est arrêté sur un appel d'outil dont
 * le résultat n'est pas revenu — c'est là, et seulement là, qu'il peut attendre
 * une permission ou une réponse. Rien de lisible : null.
 */
export type TranscriptPhase = "working" | "tool" | "idle" | null

/**
 * Ce que Claude Code écrit comme un message de la personne et qui n'en est pas
 * un : la notification d'une tâche de fond, un rappel système, la sortie d'une
 * commande locale. Une `<task-notification>` arrivée après la fin du tour
 * passait pour une nouvelle demande : la session était annoncée au travail,
 * puis « waiting » puisque l'écran ne bougeait pas, et Home Assistant refusait
 * de lui écrire (vu sur une session réelle, 19/12).
 */
const CLAUDE_NOT_A_PROMPT = /^(<(task-notification|system-reminder|command-|local-command|bash-|user-memory-input|user-prompt-submit-hook)|Caveat:)/

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .filter((b) => b && typeof b === "object" && (b as { type?: unknown }).type === "text")
    .map((b) => String((b as { text?: unknown }).text ?? ""))
    .join("\n")
}

/**
 * Où en est le tour, d'après la fin du journal du harnais.
 *
 * Claude : un tour finit par un message de l'assistant arrêté pour de bon
 * (`end_turn`…) ou par la ligne `system/turn_duration` qu'il écrit après ; un
 * message de la personne, un résultat d'outil ou un appel d'outil veulent dire
 * qu'il continue. Une interruption (Échap) est écrite comme un message de la
 * personne « [Request interrupted by user] » : le tour est fini.
 *
 * Codex : `task_started` et `task_complete` (ou `turn_aborted`) encadrent le
 * tour, on prend le dernier des deux.
 */
export function transcriptPhase(kind: AgentKind, raw: string): TranscriptPhase {
  let phase: TranscriptPhase = null
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue
    let obj: Record<string, any>
    try {
      obj = JSON.parse(line)
    } catch {
      continue
    }
    if (!obj || typeof obj !== "object" || obj.isSidechain === true) continue

    if (kind === "claude") {
      if (obj.type === "system" && obj.subtype === "turn_duration") phase = "idle"
      else if (obj.type === "assistant") {
        if (obj.isApiErrorMessage === true) {
          phase = "idle"
          continue
        }
        const stop = obj.message?.stop_reason
        phase = stop === "tool_use" ? "tool" : stop === null || stop === undefined ? "working" : "idle"
      } else if (obj.type === "user" && obj.isMeta !== true) {
        // Le résumé qu'écrit une compaction (« This session is being
        // continued… ») a la forme d'une demande, et n'en est pas une : rien ne
        // lui répond. Une session finie depuis des heures restait « au
        // travail » après une compaction automatique (Rattle, 20/12).
        if (obj.isCompactSummary === true) continue
        const content = obj.message?.content
        const text = textOf(content).trimStart()
        if (text.startsWith("[Request interrupted by user")) phase = "idle"
        else if (CLAUDE_NOT_A_PROMPT.test(text)) continue
        else if (text || (Array.isArray(content) && content.some((b: any) => b?.type === "tool_result"))) phase = "working"
      }
      continue
    }

    if (speaksCodex(kind) && obj.type === "event_msg") {
      const type = obj.payload?.type
      if (type === "task_started") phase = "working"
      else if (type === "task_complete" || type === "turn_aborted") phase = "idle"
    } else if (speaksCodex(kind) && obj.type === "response_item" && phase !== "idle" && phase !== null) {
      // Dans un tour : un appel d'outil sans sa sortie, c'est là qu'une
      // approbation peut l'arrêter.
      const type = obj.payload?.type
      if (type === "function_call" || type === "custom_tool_call" || type === "local_shell_call") phase = "tool"
      else if (type === "function_call_output" || type === "custom_tool_call_output" || type === "local_shell_call_output") phase = "working"
    }
  }
  return phase
}

/**
 * Les tâches de fond qu'un agent Claude a lancées et dont il n'a pas encore eu
 * la fin : sous-agents, commandes, workflows.
 *
 * Un agent qui lance un sous-agent en arrière-plan finit son tour tout de
 * suite (« je te préviens quand c'est fini ») ; le journal dit « tour fini » et
 * la session passait « au repos » alors qu'elle travaille encore, et reprend
 * seule quand la tâche se termine (golf et coherence, 20/12 : « au repos »
 * pendant que leurs sous-agents tournaient, et un « a fini son tour » à chaque
 * notification).
 *
 * Le journal écrit les deux bouts. Le lancement est dans le `toolUseResult` de
 * l'outil : `agentId` avec `status: "async_launched"` (sous-agent),
 * `backgroundTaskId` (commande), `taskId` avec `status: "async_launched"`
 * (workflow), `resumedAgentId` (un sous-agent relancé par un message). La fin
 * est une `<task-notification>` qui nomme `<task-id>`, quel que soit son
 * statut (fini, échoué, arrêté).
 *
 * Une tâche lancée il y a plus de `BACKGROUND_MAX_MS` sans nouvelles ne compte
 * plus : Claude Code redémarré ne la rapporte jamais, et une session ne doit
 * pas rester « au travail » pour toujours sur une commande disparue.
 */
export const BACKGROUND_MAX_MS = 6 * 3600_000

export function pendingBackground(kind: AgentKind, raw: string, now = Date.now()): number {
  if (kind !== "claude") return 0
  const pending = new Map<string, number>()
  for (const line of raw.split("\n")) {
    // Filtre bon marché avant JSON.parse : un journal fait des centaines de
    // milliers de lignes, presque aucune ne parle de tâche de fond.
    if (!line.includes("task-notification") && !line.includes("async_launched") && !line.includes("backgroundTaskId") && !line.includes("resumedAgentId")) continue
    let obj: Record<string, any>
    try {
      obj = JSON.parse(line)
    } catch {
      continue
    }
    if (!obj || typeof obj !== "object" || obj.isSidechain === true || obj.type !== "user") continue
    const at = Date.parse(obj.timestamp ?? "") || now
    const result = obj.toolUseResult
    if (result && typeof result === "object") {
      const ids = [
        result.status === "async_launched" ? (result.agentId ?? result.taskId) : null,
        result.backgroundTaskId,
        result.resumedAgentId,
      ]
      for (const id of ids) if (typeof id === "string" && id) pending.set(id, at)
    }
    const text = textOf(obj.message?.content)
    for (const match of text.matchAll(/<task-notification>[\s\S]*?<task-id>([^<\s]+)<\/task-id>/g)) pending.delete(match[1])
  }
  let count = 0
  for (const at of pending.values()) if (now - at < BACKGROUND_MAX_MS) count++
  return count
}

/** Les harnais dont Studio sait lire le journal. */
export function readsTranscript(kind: AgentKind): boolean {
  return kind === "claude" || speaksCodex(kind)
}

/**
 * L'état qu'on annonce : le journal dit si un tour est en cours, le silence de
 * l'écran dit s'il attend quelqu'un.
 *
 * Sans journal lisible (un harnais qu'on ne sait pas lire), on ne devine pas :
 * « unknown ». Un journal pas encore écrit — la session ouverte, rien envoyé —
 * c'est un agent au repos.
 */
export function agentState(input: {
  kind: AgentKind
  phase: TranscriptPhase
  hasTranscript: boolean
  quietMs: number
  /** Tâches de fond encore en cours (voir pendingBackground). */
  background?: number
}): AgentState {
  if (!readsTranscript(input.kind)) return "unknown"
  // Tour fini mais sous-agents ou commandes encore lancés : l'agent reprendra
  // seul quand ils rendront compte. Pour la personne, il travaille.
  if (!input.hasTranscript || input.phase === null || input.phase === "idle") return (input.background ?? 0) > 0 ? "working" : "idle"
  // Un écran calme ne suffit pas : le modèle qui réfléchit sans rien dessiner,
  // ou un harnais qui a fini sans l'écrire, n'attendent personne. Seul un appel
  // d'outil resté sans résultat, écran figé, est une attente.
  return input.phase === "tool" && input.quietMs >= WAITING_QUIET_MS ? "waiting" : "working"
}

/** Le dernier message de la personne et celui de l'agent, bornés. */
export function lastExchange(turns: Turn[], limit = 600): { user: string; assistant: string } {
  const clip = (text: string): string => {
    const t = text.trim()
    return t.length > limit ? `${t.slice(0, limit - 1)}…` : t
  }
  let user = ""
  let assistant = ""
  for (let i = turns.length - 1; i >= 0 && (!user || !assistant); i--) {
    const turn = turns[i]
    if (!user && turn.role === "user") user = clip(turn.text)
    if (!assistant && turn.role === "assistant") assistant = clip(turn.text)
  }
  return { user, assistant }
}

/** Le plus long message que `read` rend : le panneau de Home Assistant montre
 *  les réponses entières (une réponse de fin de tâche dépasse vite les 1 500
 *  caractères qu'on garde pour l'assistant). Trente échanges à ce plafond
 *  restent loin des 4 Mo qu'un message du websocket de Home Assistant admet. */
export const READ_MAX_CHARS = 50_000

/** Les derniers échanges, pour `read`. */
export function recentTurns(kind: AgentKind, raw: string, count: number, maxChars: number = MAX_TURN): Turn[] {
  const n = Math.max(1, Math.min(30, Math.floor(count) || 6))
  const turns = parseTranscript(kind, raw, Math.max(200, Math.min(READ_MAX_CHARS, Math.floor(maxChars) || MAX_TURN)))
  // Un « échange » commence à un message de la personne : on remonte jusqu'au
  // n-ième, outils et réponses compris.
  let seen = 0
  let start = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "user" && ++seen === n) {
      start = i
      break
    }
  }
  return turns.slice(start).slice(-200)
}

// ---- ce qu'on envoie ---------------------------------------------------------------------

export type HaSession = {
  id: string
  name: string
  harness: AgentKind
  model: string | null
  project: string
  project_name: string
  state: AgentState
  last_user: string
  last_assistant: string
  updated_at: string | null
  /** Tâches de fond (sous-agents, commandes) encore en cours. */
  background: number
}

export function haSession(input: {
  record: AgentShellRecord
  project: string
  state: AgentState
  turns: Turn[]
  updatedAt: number | null
  background?: number
}): HaSession {
  const { user, assistant } = lastExchange(input.turns)
  return {
    id: input.record.id,
    name: recordTitle(input.record),
    harness: input.record.kind,
    model: input.record.model,
    project: input.project,
    project_name: input.project.split(/[\\/]/).filter(Boolean).pop() ?? input.project,
    state: input.state,
    last_user: user,
    last_assistant: assistant,
    updated_at: input.updatedAt ? new Date(input.updatedAt).toISOString() : null,
    background: input.background ?? 0,
  }
}

/** Ce que la fenêtre montre du lien (Settings › Home Assistant). */
export type HaStatus = {
  /** Ce que la personne a demandé : relié ou non. */
  enabled: boolean
  phase: "off" | "connecting" | "connected" | "error"
  message: string
  /** L'adresse par laquelle on est relié, quand on l'est. */
  via: string | null
  haVersion: string | null
  urls: string[]
  autoConnect: boolean
  /**
   * Le dossier où l'assistant peut créer des projets (commande
   * `create_project`), choisi sur le Mac. null : il ne peut pas en créer.
   */
  newProjectsFolder: string | null
  /** Comment on s'authentifie : null tant qu'on ne s'est pas connecté. */
  credential: "oauth" | "token" | null
  /** Ce qui est envoyé en ce moment : combien de sessions. */
  sessions: number
}

// ---- ce qu'on reçoit ---------------------------------------------------------------------

export const MAX_PROMPT = 20_000

/**
 * Le texte d'une consigne venue de Home Assistant, rendu inoffensif pour un
 * terminal.
 *
 * Il part dans le pty d'un agent : un caractère de contrôle n'y est pas du
 * texte, c'est une touche. Un Échap interromprait l'agent, un Ctrl-C le
 * fermerait, une séquence de fin de collage ferait TAPER la suite — Entrée
 * comprise, donc des consignes envoyées sans être vues. On ne garde que le
 * texte : les sauts de ligne et les tabulations, rien d'autre en dessous de
 * l'espace, ni DEL, ni les contrôles C1.
 */
export function cleanPrompt(raw: unknown): string {
  if (typeof raw !== "string") return ""
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
    .trim()
    .slice(0, MAX_PROMPT)
}

// ---- les fichiers joints ---------------------------------------------------------------
//
// Ajouté le 29/12/2026 : la personne voulait qu'un fichier donné à l'assistant
// de Home Assistant (une photo, un PDF, un log) arrive à l'agent qu'elle vise.
// Rien ne le faisait : `prompt` ne portait que du texte. Home Assistant envoie
// maintenant les octets (base64) avec la consigne ; Studio les range dans le
// projet de la session, sous `.zyvro/attachments/<horodatage>/`, et ajoute
// leurs chemins à la consigne. L'agent les lit avec ses propres outils, comme
// n'importe quel fichier du projet : aucun harnais n'a d'entrée « pièce jointe »
// dans son terminal, un chemin est la seule chose qu'ils comprennent tous.
//
// Bornes : 10 fichiers, 20 Mo chacun, 40 Mo en tout. Un fichier de plus refuse
// la commande entière, plutôt que d'envoyer une consigne qui parle d'un fichier
// absent.
export const MAX_ATTACHMENTS = 10
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_ATTACHMENTS_BYTES = 40 * 1024 * 1024
export const ATTACHMENTS_DIR = ".zyvro/attachments"

export type HaAttachment = { name: string; mime: string; data: string }

/**
 * Un nom de fichier sûr : un seul segment, sans séparateur, sans `..`, sans
 * point de tête (pas de fichier caché ni de `.git`), sans caractère de
 * contrôle. Vide si rien n'en reste.
 */
export function attachmentName(raw: unknown): string {
  if (typeof raw !== "string") return ""
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? ""
  const clean = base
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/^[.\s]+/, "")
    .trim()
  if (!clean || clean === "." || clean === "..") return ""
  if (clean.length <= 120) return clean
  const dot = clean.lastIndexOf(".")
  const ext = dot > 0 && clean.length - dot <= 12 ? clean.slice(dot) : ""
  return clean.slice(0, 120 - ext.length) + ext
}

/** La taille décodée d'un base64, sans le décoder. */
export function base64Bytes(data: string): number {
  const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0
  return Math.floor((data.length * 3) / 4) - pad
}

/**
 * Les fichiers d'une commande, relus : null si l'un d'eux est invalide ou si
 * les bornes sont dépassées (la commande est alors refusée), [] s'il n'y en a pas.
 */
export function parseAttachments(raw: unknown): HaAttachment[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS) return null
  const out: HaAttachment[] = []
  let total = 0
  const taken = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== "object") return null
    const f = item as Record<string, unknown>
    let name = attachmentName(f.name)
    const data = typeof f.data === "string" ? f.data.replace(/\s+/g, "") : ""
    if (!name || !data || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) return null
    const bytes = base64Bytes(data)
    if (bytes <= 0 || bytes > MAX_ATTACHMENT_BYTES) return null
    total += bytes
    if (total > MAX_ATTACHMENTS_BYTES) return null
    // Deux fichiers du même nom (deux « image.jpg » d'un téléphone) : le
    // second ne doit pas écraser le premier.
    for (let n = 2; taken.has(name.toLowerCase()); n++) {
      const dot = name.lastIndexOf(".")
      name = dot > 0 ? `${name.slice(0, dot).replace(/ \(\d+\)$/, "")} (${n})${name.slice(dot)}` : `${name.replace(/ \(\d+\)$/, "")} (${n})`
    }
    taken.add(name.toLowerCase())
    const mime = typeof f.mime === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(f.mime) ? f.mime : "application/octet-stream"
    out.push({ name, mime, data })
  }
  return out
}

/** Le dossier d'un envoi : horodaté, pour que deux envois ne se mélangent pas. */
export function attachmentsFolder(now: Date, suffix: string): string {
  const p = (n: number) => String(n).padStart(2, "0")
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `${ATTACHMENTS_DIR}/${stamp}-${suffix.replace(/[^\w]/g, "").slice(0, 6) || "ha"}`
}

/**
 * La consigne avec ses fichiers : les chemins relatifs au projet, à la fin,
 * pour que l'agent sache qu'ils existent et où. Sans texte, une consigne par
 * défaut qui dit de les regarder.
 */
export function promptWithAttachments(text: string, paths: string[]): string {
  if (paths.length === 0) return text
  const list = paths.map((p) => `- ${p}`).join("\n")
  const head = text.trim() || "Look at the attached file" + (paths.length > 1 ? "s." : ".")
  return cleanPrompt(`${head}\n\nAttached file${paths.length > 1 ? "s" : ""} (sent from Home Assistant, saved in this project):\n${list}`)
}

export type HaCommand =
  | { command: "prompt"; cmd_id: string; args: { session_id: string; text: string; files: HaAttachment[] } }
  | { command: "stop"; cmd_id: string; args: { session_id: string } }
  | { command: "read"; cmd_id: string; args: { session_id: string; turns: number; max_chars: number } }
  | { command: "projects"; cmd_id: string; args: Record<string, never> }
  | { command: "open_project"; cmd_id: string; args: { project: string } }
  | { command: "create_project"; cmd_id: string; args: { name: string; git: boolean } }
  | { command: "history"; cmd_id: string; args: { project: string } }
  | { command: "start_session"; cmd_id: string; args: { project: string; harness: AgentKind | null; model: string | null; prompt: string; name: string; files: HaAttachment[] } }
  | { command: "resume_session"; cmd_id: string; args: { session_id: string } }
  | { command: "browser"; cmd_id: string; args: HaBrowserArgs }

// ---- le navigateur, piloté depuis Home Assistant -----------------------------------------
//
// Le protocole est numéroté avec le reste (HA_PROTOCOL), additif : une commande
// de plus, `browser`, dont `args.action` choisit le geste. Ce qui vient de Home
// Assistant — donc d'un assistant vocal, donc d'un modèle — est relu ici une
// fois, strictement : un champ de mauvais type refuse la commande entière
// plutôt que d'être ignoré, parce qu'un geste exécuté à moitié (cliquer sans
// la bonne référence) est pire qu'un refus qui dit quoi corriger. `eval`
// n'existe pas dans cette liste, exprès : exécuter du JavaScript dans une page
// sur la foi d'une phrase n'est pas un geste qu'on ouvre à distance.

export const HA_BROWSER_ACTIONS = [
  "list", "open", "navigate", "focus", "close", "snapshot", "click", "type", "key", "scroll", "mouse", "screenshot", "logs", "login",
] as const
export type HaBrowserAction = (typeof HA_BROWSER_ACTIONS)[number]

export type HaBrowserArgs = {
  action: HaBrowserAction
  /** « browser:3 » (onglet visible), « headless:1 », ou « new » pour `open`. */
  view?: string
  /** Un nom ou un chemin de projet, résolu par `matchProject`. */
  project?: string
  url?: string
  headless?: boolean
  go?: "back" | "forward" | "reload"
  ref?: string
  text?: string
  submit?: boolean
  key?: string
  modifiers?: string[]
  dx?: number
  dy?: number
  op?: MouseOp
  x?: number
  y?: number
  to_x?: number
  to_y?: number
  match?: string
  max_width?: number
  /** screenshot : la grille graduée en pixels de page, pour un modèle de vision. */
  grid?: boolean
  /** mouse : la largeur de l'image où x,y ont été lus ; Studio ramène en pixels de page. */
  image_width?: number
  /** login : quel compte enregistré, quand il y en a plusieurs pour le site. */
  username?: string
}

const VIEW = /^(browser|headless):\d{1,6}$/
const REF = /^e\d{1,5}$/
const KEY = /^[^\u0000-\u001f\u007f-\u009f]{1,24}$/
const BROWSER_MODIFIERS = ["shift", "control", "ctrl", "alt", "meta", "command", "cmd"]
// `page` : la largeur par défaut d'une capture pour Home Assistant. Une page
// plus étroite sort à sa taille CSS (échelle 1, ce qu'on veut pour viser) ; une
// plus large est réduite et la réponse dit l'échelle.
export const BROWSER_SCREENSHOT_WIDTH = { min: 64, max: 2048, default: 1024, page: 1600 }

/**
 * Les arguments d'une commande `browser`, ou null quand l'un manque, a le
 * mauvais type, ou sort de ce qui a un sens. Les nombres sont finis et ramenés
 * dans leurs bornes ; les textes perdent leurs caractères de contrôle (une
 * frappe « \n » serait Entrée).
 */
export function parseBrowserArgs(args: Record<string, unknown>): HaBrowserArgs | null {
  const action = HA_BROWSER_ACTIONS.find((a) => a === args.action)
  if (!action) return null
  const out: HaBrowserArgs = { action }

  const present = (k: string): boolean => args[k] !== undefined && args[k] !== null
  // `null` d'un lecteur = présent mais invalide : on refuse tout.
  const str = (k: string, max: number): string | null | undefined => {
    if (!present(k)) return undefined
    const v = args[k]
    if (typeof v !== "string") return null
    return v.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, max)
  }
  const bool = (k: string): boolean | null | undefined => (!present(k) ? undefined : typeof args[k] === "boolean" ? (args[k] as boolean) : null)
  const num = (k: string, min: number, max: number): number | null | undefined =>
    !present(k) ? undefined : clampNumber(args[k], min, max)

  const view = str("view", 24)
  const project = str("project", 500)
  const url = str("url", 2000)
  const headless = bool("headless")
  const go = str("go", 10)
  const ref = str("ref", 12)
  const submit = bool("submit")
  const key = str("key", 24)
  const match = str("match", 200)
  const dx = num("dx", -WHEEL_MAX, WHEEL_MAX)
  const dy = num("dy", -WHEEL_MAX, WHEEL_MAX)
  const x = num("x", 0, COORD_MAX)
  const y = num("y", 0, COORD_MAX)
  const toX = num("to_x", 0, COORD_MAX)
  const toY = num("to_y", 0, COORD_MAX)
  const maxWidth = num("max_width", BROWSER_SCREENSHOT_WIDTH.min, BROWSER_SCREENSHOT_WIDTH.max)
  const grid = bool("grid")
  const imageWidth = num("image_width", 16, 8192)
  const username = str("username", 200)
  if ([view, project, url, headless, go, ref, submit, key, match, dx, dy, x, y, toX, toY, maxWidth, grid, imageWidth, username].some((v) => v === null)) return null
  if (username) out.username = username as string

  if (view) {
    if (!VIEW.test(view as string) && !(action === "open" && view === "new")) return null
    out.view = view as string
  }
  if (project) out.project = project as string
  // Le texte d'une frappe garde sa longueur utile (un formulaire), mais
  // tronquer en silence une chaîne de 50 000 caractères est un refus.
  if (present("text")) {
    if (typeof args.text !== "string" || args.text.length > 4000) return null
    out.text = args.text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
  }
  if (present("modifiers")) {
    const m = args.modifiers
    if (!Array.isArray(m) || m.length > 6) return null
    const cleaned = m.map((v) => (typeof v === "string" ? v.toLowerCase().trim() : ""))
    if (cleaned.some((v) => !BROWSER_MODIFIERS.includes(v))) return null
    out.modifiers = cleaned
  }
  if (url) out.url = url as string
  if (headless !== undefined) out.headless = headless as boolean
  if (go) {
    if (go !== "back" && go !== "forward" && go !== "reload") return null
    out.go = go
  }
  if (ref) {
    if (!REF.test(ref as string)) return null
    out.ref = ref as string
  }
  if (submit !== undefined) out.submit = submit as boolean
  if (key) {
    if (!KEY.test(key as string)) return null
    out.key = key as string
  }
  if (match) out.match = match as string
  if (dx !== undefined) out.dx = dx as number
  if (dy !== undefined) out.dy = dy as number
  if (x !== undefined) out.x = x as number
  if (y !== undefined) out.y = y as number
  if (toX !== undefined) out.to_x = toX as number
  if (toY !== undefined) out.to_y = toY as number
  if (maxWidth !== undefined) out.max_width = maxWidth as number
  if (grid !== undefined) out.grid = grid as boolean
  if (imageWidth !== undefined) out.image_width = Math.round(imageWidth as number)

  // Ce que chaque geste exige.
  switch (action) {
    case "list":
    case "snapshot":
    case "logs":
    case "screenshot":
    case "open":
    case "login":
      return out
    case "navigate":
      return out.url || out.go ? out : null
    case "focus":
    case "close":
      return out.view && out.view !== "new" ? out : null
    case "click":
      return out.ref ? out : null
    case "type":
      return out.ref && out.text !== undefined ? out : null
    case "key":
      return out.key ? out : null
    case "scroll":
      return out.ref || out.dx !== undefined || out.dy !== undefined ? out : null
    case "mouse": {
      if (!isMouseOp(args.op)) return null
      out.op = args.op
      if (out.x === undefined || out.y === undefined) return null
      if (out.op === "drag" && (out.to_x === undefined || out.to_y === undefined)) return null
      if (out.op === "wheel" && out.dx === undefined && out.dy === undefined) return null
      return out
    }
  }
}

const ID = /^[\w-]{1,80}$/

function textArg(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, max) : ""
}

/** Une commande reçue par l'abonnement, validée ; null si elle n'a pas de sens. */
export function parseCommand(event: unknown): HaCommand | null {
  if (!event || typeof event !== "object") return null
  const e = event as { command?: unknown; cmd_id?: unknown; args?: unknown }
  if (typeof e.cmd_id !== "string" || !ID.test(e.cmd_id)) return null
  const cmd_id = e.cmd_id
  const args = (e.args && typeof e.args === "object" ? e.args : {}) as Record<string, unknown>
  const sessionId = typeof args.session_id === "string" && ID.test(args.session_id) ? args.session_id : null
  // Un projet se nomme par son chemin ou son nom : Studio le cherche parmi les
  // projets ouverts et récents, jamais ailleurs (`matchProject`).
  const project = textArg(args.project, 500)

  switch (e.command) {
    case "prompt": {
      const text = cleanPrompt(args.text)
      const files = parseAttachments(args.files)
      // Des fichiers sans texte, c'est une consigne : « regarde ça ».
      return sessionId && files && (text || files.length) ? { command: "prompt", cmd_id, args: { session_id: sessionId, text, files } } : null
    }
    case "stop":
      return sessionId ? { command: "stop", cmd_id, args: { session_id: sessionId } } : null
    case "read":
      return sessionId
        ? {
            command: "read",
            cmd_id,
            args: {
              session_id: sessionId,
              turns: typeof args.turns === "number" ? args.turns : 6,
              // Absent (assistant, ancienne intégration) : la longueur d'avant.
              max_chars: typeof args.max_chars === "number" && Number.isFinite(args.max_chars) ? Math.max(200, Math.min(READ_MAX_CHARS, Math.floor(args.max_chars))) : MAX_TURN,
            },
          }
        : null
    case "projects":
      return { command: "projects", cmd_id, args: {} }
    case "open_project":
      return project ? { command: "open_project", cmd_id, args: { project } } : null
    case "create_project": {
      // Le nom part brut : c'est au moment de créer qu'il est nettoyé
      // (`projectFolderName`), pour qu'un nom qui ne donne rien reçoive une
      // phrase qui le dit, et pas « Studio did not understand that command ».
      // `git` d'un mauvais type refuse tout, comme pour le navigateur : « false »
      // en texte ne doit pas devenir un dépôt créé quand même.
      if (typeof args.name !== "string") return null
      if (args.git !== undefined && args.git !== null && typeof args.git !== "boolean") return null
      return { command: "create_project", cmd_id, args: { name: args.name.slice(0, 500), git: args.git !== false } }
    }
    case "history":
      return project ? { command: "history", cmd_id, args: { project } } : null
    case "start_session": {
      if (!project) return null
      const harness = typeof args.harness === "string" && args.harness.trim() ? args.harness.trim().toLowerCase() : null
      if (harness !== null && !isAgentKind(harness)) return null
      const model = textArg(args.model, 120)
      const files = parseAttachments(args.files)
      if (!files) return null
      return {
        command: "start_session",
        cmd_id,
        args: {
          project,
          harness: harness as AgentKind | null,
          model: model && /^[\w.:/@+-]+$/.test(model) ? model : null,
          prompt: cleanPrompt(args.prompt),
          name: textArg(args.name, 60),
          files,
        },
      }
    }
    case "resume_session":
      return sessionId ? { command: "resume_session", cmd_id, args: { session_id: sessionId } } : null
    case "browser": {
      const parsed = parseBrowserArgs(args)
      return parsed ? { command: "browser", cmd_id, args: parsed } : null
    }
    default:
      return null
  }
}

// ---- un nouveau projet -----------------------------------------------------------------------

export const PROJECT_NAME_MAX = 80
// 255 octets par nom sur APFS comme sur ext4 : 80 caractères de quatre octets
// les dépasseraient.
const PROJECT_NAME_MAX_BYTES = 240
// Les noms que Windows réserve aux périphériques, avec ou sans extension.
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

/**
 * Le nom de dossier que donne ce que l'assistant a demandé, ou null quand il
 * n'en reste rien d'utilisable.
 *
 * Le nom vient d'une phrase passée par un modèle : il ne doit désigner qu'UN
 * dossier, directement dans celui que la personne a choisi. Les séparateurs
 * deviennent des espaces, les « .. » disparaissent, un point en tête aussi (ni
 * dossier caché, ni `.git`, ni `.ssh`). Les caractères que Windows refuse sont
 * retirés partout, pour que le même nom donne le même dossier sur les deux
 * systèmes ; les marques qui inversent le sens d'écriture aussi, elles font
 * lire un autre nom que celui du disque. Espaces et accents restent.
 */
export function projectFolderName(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const tidy = (value: string): string => value.replace(/^[.\s]+|[.\s]+$/g, "")
  const cleaned = tidy(
    raw
      .normalize("NFC")
      .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
      .replace(/[\u0000-\u001f\u007f-\u009f\/\\<>:"|?*]/g, " ")
      .replace(/\.{2,}/g, " ")
      .replace(/\s+/g, " ")
  )
  // Coupé par caractères entiers : la moitié d'un emoji n'est pas un nom.
  let name = ""
  let chars = 0
  let bytes = 0
  for (const char of cleaned) {
    const code = char.codePointAt(0) as number
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    if (++chars > PROJECT_NAME_MAX || bytes > PROJECT_NAME_MAX_BYTES) break
    name += char
  }
  name = tidy(name)
  return name && !WINDOWS_DEVICE.test(name) ? name : null
}

export type KnownProject = { path: string; name: string }

/**
 * Le projet que désigne `query` parmi ceux qu'on connaît (ouverts, récents) :
 * son chemin exact, sinon son nom, sinon un nom qui le contient — à condition
 * qu'un seul corresponde. Jamais un chemin qu'on ne connaît pas : Home
 * Assistant n'ouvre pas n'importe quel dossier du Mac.
 */
export function matchProject(query: string, known: KnownProject[]): { project: KnownProject } | { error: string } {
  const q = query.trim()
  const unique = [...new Map(known.map((p) => [p.path, p])).values()]
  const exact = unique.find((p) => p.path === q)
  if (exact) return { project: exact }
  const needle = q.replace(/[\\/]+$/, "").split(/[\\/]/).pop()?.toLocaleLowerCase() ?? ""
  if (!needle) return { error: "Name a project." }
  const byName = unique.filter((p) => p.name.toLocaleLowerCase() === needle)
  if (byName.length === 1) return { project: byName[0] }
  const loose = byName.length ? byName : unique.filter((p) => p.name.toLocaleLowerCase().includes(needle))
  if (loose.length === 1) return { project: loose[0] }
  const names = unique.slice(0, 20).map((p) => p.name).join(", ")
  if (loose.length > 1) return { error: `Several projects match "${q}": ${loose.map((p) => p.path).join(", ")}.` }
  return { error: `No open or recent project matches "${q}". Known projects: ${names || "none"}.` }
}

/** Ce que la fenêtre doit faire pour Home Assistant (main → rendu). */
export type HaOpenRequest =
  | { id: string; what: "project"; project: string }
  | { id: string; what: "session"; project: string; harness: AgentKind | null; model: string | null; prompt: string; name: string }
  | { id: string; what: "resume"; project: string; harness: AgentKind; record: string }

/** Combien attendre avant de réessayer, après `failures` échecs de suite. */
export function retryDelay(failures: number): number {
  const steps = [3000, 5000, 10_000, 30_000, 60_000]
  return steps[Math.min(Math.max(failures, 0), steps.length - 1)]
}
