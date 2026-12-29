import { app, BrowserWindow, powerSaveBlocker, safeStorage, session as electronSession } from "electron"
import { randomUUID } from "node:crypto"
import { promises as fsp, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { bracketedPaste, parseTranscript, recordTitle, type AgentShellRecord, type Turn } from "../shared/agentShell"
import {
  agentState,
  haAuthorizeUrl,
  haBase,
  haCallbackCode,
  haSession,
  haWebsocket,
  HA_CLIENT_ID,
  HA_PROTOCOL,
  HA_REDIRECT_URI,
  parseCommand,
  readsTranscript,
  recentTurns,
  retryDelay,
  transcriptPhase,
  pendingBackground,
  type HaBrowserArgs,
  type HaCommand,
  type HaSession,
  type HaStatus,
  type HaOpenRequest,
  matchProject,
  promptWithAttachments,
} from "../shared/homeassistant"
import { saveAttachments } from "./haAttachments"
import { createProjectFolder, usableFolder } from "./newProject"
import { readTranscript, transcriptFile, transcriptTail } from "./agentShells"

// Le lien entre Studio et Home Assistant (voir shared/homeassistant pour le
// pourquoi du sens de la connexion).
//
// Il ne s'allume que quand la personne le décide — le Mac voyage, et ce qui
// sort de lui doit être un choix — et s'éteint avec Studio. Allumé, il :
//   1. obtient un jeton (le rafraîchissement OAuth gardé chiffré, ou un jeton
//      longue durée collé à la main) ;
//   2. ouvre le websocket de Home Assistant, l'adresse locale d'abord, puis
//      les suivantes (Nabu Casa) ;
//   3. s'abonne par `zyvro/connect`, puis envoie l'état des sessions d'agent à
//      chaque changement ;
//   4. exécute ce que Home Assistant lui demande : écrire une consigne dans une
//      session, l'interrompre, relire ce qu'elle a dit.
//
// Les sessions sont celles des onglets d'agent (TerminalPanel, `agentshell:*`) :
// ce module ne les possède pas, il les demande à `ipc.ts` par `HaHost`.

/** Ce que le lien doit savoir des fenêtres, fourni par ipc.ts. */
export type HaHost = {
  /** Les sessions d'agent vivantes, toutes fenêtres confondues. */
  agents(): Promise<HaLiveAgent[]>
  /** Les projets ouverts, toutes fenêtres confondues. */
  projects(): { path: string; name: string }[]
  /** Les projets récents (File › Open Recent), du plus récent au plus ancien. */
  recent(): { path: string; name: string; openedAt: string }[]
  /** Toutes les sessions d'agent connues d'un projet, ouvertes ou fermées. */
  records(project: string): Promise<AgentShellRecord[]>
  /**
   * Faire faire à une fenêtre de Studio ce qu'on y ferait à la main : ouvrir un
   * projet, lancer ou reprendre un agent dans son panneau Shell. Rendu quand la
   * fenêtre l'a fait (ou refusé).
   */
  open(request: HaOpenWithoutId): Promise<void>
  /**
   * Un geste du navigateur de Studio (onglets visibles et vues sans tête).
   * `project` : le chemin d'un projet connu, ou null pour la fenêtre au premier plan.
   */
  browser(args: HaBrowserArgs, project: string | null): Promise<Record<string, unknown>>
}

type HaOpenWithoutId = HaOpenRequest extends infer R ? (R extends { id: string } ? Omit<R, "id"> : never) : never

export type { HaStatus }

export type HaLiveAgent = {
  record: AgentShellRecord
  project: string
  quietMs: number
  /** Écrire dans le pty de l'agent. */
  write(data: string): void
}


type Stored = {
  urls: string[]
  autoConnect: boolean
  studioId: string
  /** Où `create_project` a le droit de créer ; null : nulle part (le défaut). */
  newProjectsFolder: string | null
  credential:
    | { kind: "oauth"; refresh: string; encrypted: boolean }
    | { kind: "token"; token: string; encrypted: boolean }
    | null
}

const DEFAULTS: Stored = { urls: [], autoConnect: false, studioId: "", newProjectsFolder: null, credential: null }

const CONNECT_TIMEOUT_MS = 8000
const TICK_MS = 2000
const PING_MS = 30_000
// L'état est renvoyé même inchangé de temps en temps : un message perdu (une
// reconnexion de Nabu Casa) ne laisse pas Home Assistant sur un état périmé.
const RESEND_MS = 5 * 60_000
const TAIL_BYTES = 512 * 1024

function file(): string {
  return path.join(app.getPath("userData"), "homeassistant.json")
}

// ---- le secret, chiffré par le trousseau du système quand il le permet ----

function seal(secret: string): { value: string; encrypted: boolean } {
  if (safeStorage.isEncryptionAvailable()) return { value: safeStorage.encryptString(secret).toString("base64"), encrypted: true }
  return { value: secret, encrypted: false }
}

function unseal(value: string, encrypted: boolean): string {
  return encrypted ? safeStorage.decryptString(Buffer.from(value, "base64")) : value
}

function sanitizeStored(raw: unknown): Stored {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Stored>
  const urls = Array.isArray(r.urls) ? r.urls.flatMap((u) => (typeof u === "string" && haBase(u) ? [haBase(u) as string] : [])) : []
  const c = r.credential as Stored["credential"] | undefined
  const credential =
    c && c.kind === "oauth" && typeof c.refresh === "string"
      ? { kind: "oauth" as const, refresh: c.refresh, encrypted: c.encrypted === true }
      : c && c.kind === "token" && typeof c.token === "string"
        ? { kind: "token" as const, token: c.token, encrypted: c.encrypted === true }
        : null
  return {
    urls: [...new Set(urls)].slice(0, 4),
    autoConnect: r.autoConnect === true,
    studioId: typeof r.studioId === "string" && /^[\w-]{8,80}$/.test(r.studioId) ? r.studioId : randomUUID(),
    // Un chemin relatif se résoudrait contre le dossier d'où Studio a été
    // lancé : il ne désigne rien que la personne ait choisi.
    newProjectsFolder: typeof r.newProjectsFolder === "string" && path.isAbsolute(r.newProjectsFolder) ? r.newProjectsFolder : null,
    credential,
  }
}

// ---- le journal de chaque session, relu seulement quand il change ----

type Cached = { file: string | null; size: number; mtime: number; phase: ReturnType<typeof transcriptPhase>; background: number; turns: Turn[]; checked: number }

export class HomeAssistantLink {
  private stored: Stored = { ...DEFAULTS }
  private loaded = false
  private enabled = false
  private phase: HaStatus["phase"] = "off"
  private message = ""
  private via: string | null = null
  private haVersion: string | null = null
  private socket: WebSocket | null = null
  private nextId = 1
  private subscription = 0
  private waiters = new Map<number, (msg: Record<string, any>) => void>()
  private tick: NodeJS.Timeout | null = null
  private ping: NodeJS.Timeout | null = null
  private retry: NodeJS.Timeout | null = null
  private failures = 0
  private lastSent = ""
  private lastSentAt = 0
  private sentCount = 0
  private cache = new Map<string, Cached>()
  private listeners = new Set<() => void>()
  /** Le numéro de la tentative en cours : une ancienne qui se termine ne touche plus à rien. */
  private attempt = 0

  constructor(private readonly host: HaHost) {}

  // ---- réglages ----

  async load(): Promise<void> {
    if (this.loaded) return
    let raw: unknown = {}
    try {
      raw = JSON.parse(await fsp.readFile(file(), "utf8"))
    } catch {
      // Pas encore de fichier.
    }
    this.stored = sanitizeStored(raw)
    this.loaded = true
    // L'identifiant de ce Mac pour Home Assistant (son appareil) : tiré une
    // fois et gardé, sinon chaque lancement y créerait un appareil de plus.
    if ((raw as { studioId?: unknown })?.studioId !== this.stored.studioId) await this.save().catch(() => {})
  }

  private async save(): Promise<void> {
    const temp = `${file()}.${process.pid}.tmp`
    await fsp.mkdir(path.dirname(file()), { recursive: true })
    await fsp.writeFile(temp, JSON.stringify(this.stored, null, 2), { mode: 0o600 })
    await fsp.rename(temp, file())
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    this.keepAwake()
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // Une fenêtre fermée entre-temps.
      }
    }
  }

  status(): HaStatus {
    return {
      enabled: this.enabled,
      phase: this.phase,
      message: this.message,
      via: this.via,
      haVersion: this.haVersion,
      urls: this.stored.urls,
      autoConnect: this.stored.autoConnect,
      newProjectsFolder: this.stored.newProjectsFolder,
      credential: this.stored.credential?.kind ?? null,
      sessions: this.sentCount,
    }
  }

  async configure(patch: { urls?: unknown; autoConnect?: unknown }): Promise<HaStatus> {
    await this.load()
    if (Array.isArray(patch.urls)) {
      const urls = patch.urls.flatMap((u) => (typeof u === "string" && haBase(u) ? [haBase(u) as string] : []))
      this.stored.urls = [...new Set(urls)].slice(0, 4)
    }
    if (typeof patch.autoConnect === "boolean") this.stored.autoConnect = patch.autoConnect
    await this.save()
    this.changed()
    return this.status()
  }

  /**
   * Le dossier des nouveaux projets. Hors de `configure` exprès : le chemin ne
   * vient que de la fenêtre de choix du système (ipc.ts), jamais d'un texte
   * envoyé par le rendu — c'est lui qui borne ce que l'assistant peut créer.
   */
  async setNewProjectsFolder(folder: string | null): Promise<HaStatus> {
    await this.load()
    this.stored.newProjectsFolder = folder
    await this.save()
    this.changed()
    return this.status()
  }

  /** Un jeton longue durée, créé dans le profil de Home Assistant. */
  async useToken(token: unknown): Promise<HaStatus> {
    await this.load()
    const clean = typeof token === "string" ? token.trim() : ""
    if (!/^[\w.-]{20,4096}$/.test(clean)) throw new Error("That does not look like a Home Assistant access token.")
    const sealed = seal(clean)
    this.stored.credential = { kind: "token", token: sealed.value, encrypted: sealed.encrypted }
    await this.save()
    this.changed()
    return this.status()
  }

  /**
   * Se connecter avec son compte Home Assistant, dans une fenêtre à part.
   *
   * La fenêtre charge la page de connexion de Home Assistant lui-même, dans une
   * session de navigation en mémoire (rien de gardé, rien de partagé avec le
   * navigateur de test de Studio). Quand Home Assistant redirige vers notre
   * adresse de retour, on arrête la navigation et on prend le code : la
   * redirection ne part jamais sur le réseau.
   */
  async login(opener: BrowserWindow | null, rawBase: unknown): Promise<HaStatus> {
    await this.load()
    const base = typeof rawBase === "string" ? haBase(rawBase) : this.stored.urls[0] ?? null
    if (!base) throw new Error("Enter the address of your Home Assistant first.")
    const state = randomUUID()
    const partition = `homeassistant-login-${state}`
    const code = await new Promise<string>((resolve, reject) => {
      // Une fenêtre indépendante, pas un enfant de Studio. En enfant (`parent`),
      // sa fermeture laissait la fenêtre de Studio noire sur macOS — vu en
      // revenant de la connexion, Studio en plein écran : l'enfant s'ouvre dans
      // l'espace plein écran du parent, et le parent ne se redessine plus après
      // son départ. Il fallait redémarrer Studio.
      const win = new BrowserWindow({
        width: 500,
        height: 760,
        title: "Sign in to Home Assistant",
        show: false,
        center: true,
        fullscreenable: false,
        autoHideMenuBar: true,
        webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      win.once("ready-to-show", () => {
        if (!win.isDestroyed()) win.show()
      })
      let settled = false
      const finish = (error: Error | null, value?: string): void => {
        if (settled) return
        settled = true
        // Ni fermée ni détruite pendant l'événement de navigation qui nous a
        // prévenus : cachée tout de suite, détruite au tour suivant, une fois
        // que Chromium a fini de traiter la navigation qu'on vient d'annuler.
        if (!win.isDestroyed()) {
          win.hide()
          setTimeout(() => {
            if (!win.isDestroyed()) win.destroy()
          }, 50)
        }
        // Rendre la main à Studio, et lui demander de se redessiner.
        if (opener && !opener.isDestroyed()) {
          opener.webContents.invalidate()
          opener.show()
          opener.focus()
        }
        if (error) reject(error)
        else resolve(value as string)
      }
      const watch = (event: Electron.Event, url: string): void => {
        if (!url.startsWith(HA_REDIRECT_URI)) return
        event.preventDefault()
        const got = haCallbackCode(url, state)
        finish(got ? null : new Error("Home Assistant did not return a sign-in code."), got ?? undefined)
      }
      win.webContents.on("will-navigate", watch)
      win.webContents.on("will-redirect", watch)
      // Le filet : une navigation qui échapperait aux deux événements ne sort
      // pas non plus — la requête est annulée avant de partir.
      electronSession.fromPartition(partition).webRequest.onBeforeRequest({ urls: [`${HA_REDIRECT_URI}*`] }, (details, callback) => {
        callback({ cancel: true })
        const got = haCallbackCode(details.url, state)
        finish(got ? null : new Error("Home Assistant did not return a sign-in code."), got ?? undefined)
      })
      // Une page de Home Assistant qui ouvre une fenêtre (aide, mot de passe
      // oublié) : pas dans Studio.
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
      win.on("closed", () => finish(new Error("Sign-in window closed.")))
      win.loadURL(haAuthorizeUrl(base, state)).catch((err: Error) => finish(new Error(`Could not open ${base}: ${err.message}`)))
    })
    const tokens = await this.token(base, { grant_type: "authorization_code", code, client_id: HA_CLIENT_ID })
    if (!tokens.refresh_token) throw new Error("Home Assistant did not return a refresh token.")
    const sealed = seal(tokens.refresh_token)
    this.stored.credential = { kind: "oauth", refresh: sealed.value, encrypted: sealed.encrypted }
    if (!this.stored.urls.includes(base)) this.stored.urls = [base, ...this.stored.urls].slice(0, 4)
    await this.save()
    this.changed()
    return this.status()
  }

  /** Oublier le compte : déconnecter, révoquer le jeton chez Home Assistant, l'effacer ici. */
  async logout(): Promise<HaStatus> {
    await this.load()
    const credential = this.stored.credential
    this.disconnect()
    if (credential?.kind === "oauth") {
      const refresh = unseal(credential.refresh, credential.encrypted)
      for (const base of this.stored.urls) {
        try {
          await fetch(new URL("/auth/token", base), {
            method: "POST",
            body: new URLSearchParams({ action: "revoke", token: refresh }),
            signal: AbortSignal.timeout(5000),
          })
          break
        } catch {
          // Home Assistant injoignable : le jeton s'efface quand même ici, et
          // se révoque à la main dans le profil.
        }
      }
    }
    this.stored.credential = null
    await this.save()
    this.changed()
    return this.status()
  }

  private async token(base: string, form: Record<string, string>): Promise<{ access_token?: string; refresh_token?: string }> {
    const response = await fetch(new URL("/auth/token", base), {
      method: "POST",
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    })
    const body = (await response.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string }
    if (!response.ok) {
      const why = body.error_description || body.error || `HTTP ${response.status}`
      const error = new Error(`Home Assistant refused the sign-in (${why}).`) as Error & { auth?: boolean }
      error.auth = response.status === 400 || response.status === 401 || response.status === 403
      throw error
    }
    return body
  }

  // ---- connexion ----

  async start(): Promise<void> {
    await this.load()
    if (this.stored.autoConnect && this.stored.credential && this.stored.urls.length) await this.connect()
  }

  async connect(): Promise<HaStatus> {
    await this.load()
    if (!this.stored.urls.length) throw new Error("Enter the address of your Home Assistant first.")
    if (!this.stored.credential) throw new Error("Sign in to Home Assistant first.")
    this.enabled = true
    this.failures = 0
    void this.open()
    return this.status()
  }

  disconnect(): HaStatus {
    this.enabled = false
    this.attempt++
    this.teardown()
    this.phase = "off"
    this.message = ""
    this.via = null
    this.changed()
    return this.status()
  }

  private teardown(): void {
    for (const timer of [this.tick, this.ping, this.retry]) if (timer) clearTimeout(timer)
    this.tick = this.ping = this.retry = null
    const socket = this.socket
    this.socket = null
    this.waiters.clear()
    this.lastSent = ""
    this.sentCount = 0
    if (socket) {
      socket.onclose = null
      socket.onmessage = null
      socket.onerror = null
      try {
        socket.close()
      } catch {
        // Déjà fermé.
      }
    }
  }

  private fail(message: string, retry: boolean): void {
    this.teardown()
    this.phase = "error"
    this.message = message
    this.via = null
    this.changed()
    if (retry && this.enabled) {
      const delay = retryDelay(this.failures++)
      this.retry = setTimeout(() => void this.open(), delay)
    }
    this.keepAwake()
  }

  // keepAwake : le Mac ne s'endort pas tout seul tant que le lien est voulu.
  //
  // L'assistant pilote Studio quand la personne n'est pas devant : un Mac qui
  // part en veille après dix minutes d'inactivité coupe la connexion au milieu
  // d'une partie, et rien ne le réveille — Home Assistant attend 60 s une
  // réponse qui ne viendra pas. « prevent-app-suspension » empêche la veille
  // du système *par inactivité*, et seulement elle : l'écran, lui, s'éteint
  // comme d'habitude (mesuré : écran éteint, une page sans tête continue de
  // se dessiner et de se photographier). Un capot fermé sur batterie endort le
  // Mac quoi qu'on demande ; ça, aucun logiciel ne l'empêche.
  //
  // Voulu = connecté, en train de se connecter, ou en erreur avec un nouvel
  // essai prévu. Une erreur d'identification (pas de nouvel essai) ou un lien
  // coupé à la main rend la veille au système.
  private awakeId: number | null = null
  private keepAwake(): void {
    const wanted = this.enabled && (this.phase === "connected" || this.phase === "connecting" || (this.phase === "error" && this.retry !== null))
    if (wanted && this.awakeId === null) {
      this.awakeId = powerSaveBlocker.start("prevent-app-suspension")
    } else if (!wanted && this.awakeId !== null) {
      if (powerSaveBlocker.isStarted(this.awakeId)) powerSaveBlocker.stop(this.awakeId)
      this.awakeId = null
    }
  }

  private async accessToken(): Promise<{ token: string; order: string[] }> {
    const credential = this.stored.credential
    if (!credential) throw Object.assign(new Error("Sign in to Home Assistant first."), { auth: true })
    if (credential.kind === "token") return { token: unseal(credential.token, credential.encrypted), order: this.stored.urls }
    const refresh = unseal(credential.refresh, credential.encrypted)
    let last: Error | null = null
    for (const base of this.stored.urls) {
      try {
        const body = await this.token(base, { grant_type: "refresh_token", refresh_token: refresh, client_id: HA_CLIENT_ID })
        if (body.access_token) {
          // L'adresse qui a répondu passe devant : c'est elle qui marche d'ici.
          return { token: body.access_token, order: [base, ...this.stored.urls.filter((u) => u !== base)] }
        }
      } catch (err) {
        last = err as Error
        if ((err as { auth?: boolean }).auth) throw err
      }
    }
    throw last ?? new Error("Home Assistant cannot be reached.")
  }

  private async open(): Promise<void> {
    const attempt = ++this.attempt
    this.teardown()
    this.phase = "connecting"
    this.message = ""
    this.changed()
    let token: string
    let order: string[]
    try {
      ;({ token, order } = await this.accessToken())
    } catch (err) {
      if (attempt !== this.attempt) return
      const auth = (err as { auth?: boolean }).auth === true
      this.fail(auth ? `${(err as Error).message} Sign in again.` : (err as Error).message, !auth)
      return
    }
    let lastError = "Home Assistant cannot be reached."
    let lastStarting = false
    for (const base of order) {
      if (attempt !== this.attempt) return
      try {
        await this.handshake(base, token, attempt)
        this.failures = 0
        return
      } catch (err) {
        // « Pas encore chargé » dit plus que l'adresse de secours injoignable
        // qui suivrait : on le garde pour le message.
        const starting = (err as { starting?: boolean }).starting === true
        if (starting || !lastStarting) lastError = (err as Error).message
        if (starting) lastStarting = true
        if ((err as { fatal?: boolean }).fatal) {
          if (attempt === this.attempt) this.fail(lastError, false)
          return
        }
      }
    }
    if (attempt === this.attempt) this.fail(lastError, true)
  }

  private handshake(base: string, token: string, attempt: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(haWebsocket(base))
      let settled = false
      const done = (error: (Error & { fatal?: boolean }) | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) {
          socket.onclose = socket.onmessage = socket.onerror = null
          try {
            socket.close()
          } catch {
            // rien
          }
          reject(error)
        } else resolve()
      }
      const timer = setTimeout(() => done(new Error(`${base} did not answer in time.`)), CONNECT_TIMEOUT_MS)
      socket.onerror = () => done(new Error(`${base} cannot be reached.`))
      socket.onclose = () => done(new Error(`${base} closed the connection.`))
      let authed = false
      socket.onmessage = (event) => {
        let msg: Record<string, any>
        try {
          msg = JSON.parse(String(event.data))
        } catch {
          return
        }
        if (attempt !== this.attempt) return done(new Error("superseded"))
        if (!authed) {
          if (msg.type === "auth_required") socket.send(JSON.stringify({ type: "auth", access_token: token }))
          else if (msg.type === "auth_invalid") done(Object.assign(new Error("Home Assistant refused the token. Sign in again."), { fatal: true }))
          else if (msg.type === "auth_ok") {
            authed = true
            this.haVersion = typeof msg.ha_version === "string" ? msg.ha_version : null
            this.socket = socket
            this.subscription = this.nextId++
            socket.send(
              JSON.stringify({
                id: this.subscription,
                type: "zyvro/connect",
                protocol: HA_PROTOCOL,
                studio: { id: this.stored.studioId, name: studioName(), version: app.getVersion() },
              })
            )
          }
          return
        }
        if (msg.id === this.subscription && msg.type === "result") {
          if (!msg.success) {
            const code = msg.error?.code
            // `unknown_command` n'est PAS définitif : Home Assistant ouvre son
            // websocket avant d'avoir chargé les intégrations personnalisées.
            // Un Studio qui se reconnecte pendant un redémarrage de HA reçoit
            // donc « commande inconnue » pendant quelques secondes. Le tenir
            // pour une intégration absente arrêtait les essais pour de bon :
            // le 23/12/2026, HA a redémarré la nuit, et Studio est resté
            // déconnecté jusqu'à ce que la personne le voie. On réessaie, avec
            // le délai habituel ; si l'intégration manque vraiment, le message
            // le dit et les essais continuent sans rien coûter.
            const starting = code === "unknown_command"
            const why = starting
              ? "Home Assistant does not know Zyvro yet — it may still be starting, or the Zyvro Studio integration is not installed (Settings › Devices & services). Retrying…"
              : code === "unauthorized"
                ? "This Home Assistant user is not an administrator."
                : String(msg.error?.message ?? "Home Assistant refused the connection.")
            this.socket = null
            return done(Object.assign(new Error(why), { fatal: !starting, starting }))
          }
          done(null)
          this.connected(socket, base)
          return
        }
        this.received(msg)
      }
    })
  }

  private connected(socket: WebSocket, base: string): void {
    this.phase = "connected"
    this.message = ""
    this.via = base
    this.changed()
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.fail("The connection to Home Assistant was lost. Reconnecting…", true)
    }
    socket.onerror = null
    this.scheduleTick(0)
    this.schedulePing()
  }

  private send(payload: Record<string, unknown>): number {
    const id = this.nextId++
    this.socket?.send(JSON.stringify({ id, ...payload }))
    return id
  }

  private schedulePing(): void {
    this.ping = setTimeout(() => {
      if (!this.socket) return
      let answered = false
      const id = this.send({ type: "ping" })
      this.waiters.set(id, () => (answered = true))
      const check = setTimeout(() => {
        this.waiters.delete(id)
        if (!answered && this.socket) this.fail("Home Assistant stopped answering. Reconnecting…", true)
      }, 10_000)
      check.unref?.()
      this.schedulePing()
    }, PING_MS)
    this.ping.unref?.()
  }

  private received(msg: Record<string, any>): void {
    if (typeof msg.id === "number" && this.waiters.has(msg.id)) {
      const waiter = this.waiters.get(msg.id)
      this.waiters.delete(msg.id)
      waiter?.(msg)
      return
    }
    if (msg.id === this.subscription && msg.type === "event") {
      const command = parseCommand(msg.event)
      if (!command) {
        const cmdId = msg.event?.cmd_id
        if (typeof cmdId === "string") this.send({ type: "zyvro/reply", cmd_id: cmdId, ok: false, error: "Studio did not understand that command." })
        return
      }
      void this.run(command)
      return
    }
    // L'intégration déchargée ferme l'abonnement par une erreur.
    if (msg.id === this.subscription && msg.type === "result" && msg.success === false) {
      this.fail(String(msg.error?.message ?? "Home Assistant closed the Zyvro link."), true)
    }
  }

  // ---- l'état ----

  private scheduleTick(delay = TICK_MS): void {
    if (this.tick) clearTimeout(this.tick)
    this.tick = setTimeout(() => void this.publish(), delay)
  }

  /** Recalculer l'état maintenant (une session ouverte ou fermée) plutôt qu'au prochain passage. */
  poke(): void {
    if (this.phase === "connected") this.scheduleTick(150)
  }

  private async publish(): Promise<void> {
    this.tick = null
    if (!this.socket || this.phase !== "connected") return
    try {
      const sessions = await this.snapshot()
      const projects = this.host.projects()
      const body = JSON.stringify({ projects, sessions })
      const now = Date.now()
      if (body !== this.lastSent || now - this.lastSentAt > RESEND_MS) {
        this.send({ type: "zyvro/state", projects, sessions })
        this.lastSent = body
        this.lastSentAt = now
        if (sessions.length !== this.sentCount) {
          this.sentCount = sessions.length
          this.changed()
        }
      }
    } catch (err) {
      console.warn(`[homeassistant] state failed: ${(err as Error).message}`)
    }
    if (this.socket && this.phase === "connected") this.scheduleTick()
  }

  private async snapshot(): Promise<HaSession[]> {
    const agents = await this.host.agents()
    const alive = new Set(agents.map((a) => a.record.id))
    for (const key of this.cache.keys()) if (!alive.has(key)) this.cache.delete(key)
    return agents.map((agent) => {
      const { record } = agent
      const read = this.readState(record)
      return haSession({
        record,
        project: agent.project,
        state: agentState({ kind: record.kind, phase: read.phase, hasTranscript: read.file !== null, quietMs: agent.quietMs, background: read.background }),
        turns: read.turns,
        updatedAt: read.mtime || null,
        background: read.background,
      })
    })
  }

  private readState(record: AgentShellRecord): Cached {
    const empty: Cached = { file: null, size: 0, mtime: 0, phase: null, background: 0, turns: [], checked: Date.now() }
    if (!record.sessionId || !readsTranscript(record.kind)) return empty
    let cached = this.cache.get(record.id)
    // Le chemin d'un journal de codex se cherche dans toute l'arborescence : on
    // ne le recherche pas à chaque passage tant qu'il n'existe pas.
    if (!cached?.file) {
      if (cached && Date.now() - cached.checked < 10_000) return cached
      const found = transcriptFile(record.kind, record.sessionId)
      cached = { ...empty, file: found }
      this.cache.set(record.id, cached)
      if (!found) return cached
    }
    try {
      const info = statSync(cached.file as string)
      if (info.size === cached.size && info.mtimeMs === cached.mtime) return cached
      const raw = transcriptTail(cached.file as string, TAIL_BYTES)
      const next: Cached = {
        file: cached.file,
        size: info.size,
        mtime: info.mtimeMs,
        phase: transcriptPhase(record.kind, raw),
        background: pendingBackground(record.kind, raw),
        turns: parseTranscript(record.kind, raw).slice(-40),
        checked: Date.now(),
      }
      this.cache.set(record.id, next)
      return next
    } catch {
      this.cache.delete(record.id)
      return empty
    }
  }

  // ---- les commandes ----

  private knownProjects(): { path: string; name: string }[] {
    return [...this.host.projects(), ...this.host.recent().map(({ path: p, name }) => ({ path: p, name }))]
  }

  private project(query: string): string {
    const found = matchProject(query, this.knownProjects())
    if ("error" in found) throw new Error(found.error)
    return found.project.path
  }

  /** Attendre qu'une session apparaisse dans les onglets (lancée par la fenêtre). */
  private async appeared(test: (agent: HaLiveAgent) => boolean, ms = 20_000): Promise<HaLiveAgent | null> {
    const until = Date.now() + ms
    while (Date.now() < until) {
      const found = (await this.host.agents()).find(test)
      if (found) return found
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    return null
  }

  private async runProjects(
    command: Exclude<HaCommand, { command: "prompt" | "stop" | "read" | "browser" }>
  ): Promise<Record<string, unknown>> {
    switch (command.command) {
      case "projects": {
        const open = this.host.projects()
        const openPaths = new Set(open.map((p) => p.path))
        return {
          // Un dossier disparu vaut « pas de dossier » : l'assistant s'en sert
          // pour savoir s'il peut créer.
          new_projects_folder: await usableFolder(this.stored.newProjectsFolder),
          open,
          recent: this.host
            .recent()
            .filter((p) => !openPaths.has(p.path))
            .slice(0, 20)
            .map((p) => ({ path: p.path, name: p.name, opened_at: p.openedAt })),
        }
      }
      case "open_project": {
        const project = this.project(command.args.project)
        await this.host.open({ what: "project", project })
        return { opened: project }
      }
      case "create_project": {
        const { path: project, name, git } = await createProjectFolder({
          folder: this.stored.newProjectsFolder,
          name: command.args.name,
          git: command.args.git,
          known: this.knownProjects().map((p) => p.path),
        })
        // Le même chemin qu'`open_project` : c'est l'ouverture par la fenêtre
        // qui range le dossier dans les récents, et `start_session` peut alors
        // le nommer. Si elle échoue, le dossier reste : on le dit, sinon un
        // second essai répondrait « existe déjà » sans qu'on sache pourquoi.
        try {
          await this.host.open({ what: "project", project })
        } catch (err) {
          throw new Error(`Created ${project}, but Studio could not open it: ${(err as Error).message} Ask the user to open that folder in Zyvro Studio.`)
        }
        return { created: project, name, git, opened: true }
      }
      case "history": {
        const project = this.project(command.args.project)
        const live = new Set((await this.host.agents()).map((a) => a.record.id))
        const sessions = (await this.host.records(project))
          .filter((r) => !live.has(r.id))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, 15)
          .map((r) => ({
            session_id: r.id,
            name: recordTitle(r),
            harness: r.kind,
            model: r.model,
            first_prompt: r.prompt.slice(0, 200),
            updated_at: r.updatedAt,
          }))
        return { project, closed_sessions: sessions }
      }
      case "start_session": {
        const project = this.project(command.args.project)
        const { files, ...rest } = command.args
        // Les fichiers d'abord : la première consigne parle d'eux.
        const saved = await saveAttachments(project, files)
        const prompt = promptWithAttachments(rest.prompt, saved)
        const before = new Set((await this.host.agents()).map((a) => a.record.id))
        await this.host.open({ what: "session", ...rest, prompt, project })
        const started = await this.appeared((a) => a.project === project && !before.has(a.record.id))
        const attached = saved.length ? { attachments: saved } : {}
        return started
          ? { session_id: started.record.id, name: recordTitle(started.record), harness: started.record.kind, project, ...attached }
          : { started: true, project, ...attached, note: "Studio opened the agent; it will appear in the session list in a moment." }
      }
      case "resume_session": {
        const id = command.args.session_id
        const already = (await this.host.agents()).find((a) => a.record.id === id)
        if (already) return { session_id: id, name: recordTitle(already.record), already_open: true }
        for (const known of this.knownProjects()) {
          const record = (await this.host.records(known.path)).find((r) => r.id === id)
          if (!record) continue
          await this.host.open({ what: "resume", project: known.path, harness: record.kind, record: id })
          const back = await this.appeared((a) => a.record.id === id)
          return { session_id: id, name: recordTitle(record), project: known.path, resumed: back !== null }
        }
        throw new Error("No closed session with that id in the open or recent projects. Use zyvro_list_closed_sessions first.")
      }
    }
  }

  private async run(command: HaCommand): Promise<void> {
    const reply = (ok: boolean, payload: { result?: unknown; error?: string }): void => {
      if (this.socket) this.send({ type: "zyvro/reply", cmd_id: command.cmd_id, ok, ...payload })
    }
    try {
      if (command.command === "browser") {
        // Le projet nomme la fenêtre de Studio ; sans lui, celle au premier
        // plan. Résolu parmi les projets connus, comme les autres commandes.
        const project = command.args.project ? this.project(command.args.project) : null
        reply(true, { result: await this.host.browser(command.args, project) })
        return
      }
      if (command.command !== "prompt" && command.command !== "stop" && command.command !== "read") {
        reply(true, { result: await this.runProjects(command) })
        this.poke()
        return
      }
      const agents = await this.host.agents()
      const agent = agents.find((a) => a.record.id === command.args.session_id)
      if (!agent) throw new Error("That agent session is not open in Zyvro Studio anymore.")
      if (command.command === "read") {
        const raw = agent.record.sessionId ? readTranscript(agent.record.kind, agent.record.sessionId) : null
        const turns = raw ? recentTurns(agent.record.kind, raw, command.args.turns, command.args.max_chars) : []
        reply(true, { result: { turns } })
        return
      }
      if (command.command === "stop") {
        // Échap : claude et codex interrompent le tour en cours et gardent la
        // session. Jamais Ctrl-C, qui ferme claude au second appui.
        agent.write("\x1b")
        reply(true, { result: { stopped: true } })
        this.poke()
        return
      }
      // prompt
      const state = agentState({
        kind: agent.record.kind,
        phase: this.readState(agent.record).phase,
        hasTranscript: this.cache.get(agent.record.id)?.file != null,
        quietMs: agent.quietMs,
      })
      if (state === "waiting") {
        // L'agent attend une réponse à une permission ou une question : ce
        // qu'on taperait choisirait une option à la place de la personne.
        throw new Error("The agent is waiting for an answer on the Mac (a permission or a question). Answer it there first.")
      }
      const saved = await saveAttachments(agent.project, command.args.files)
      agent.write(bracketedPaste(promptWithAttachments(command.args.text, saved)))
      // Entrée un instant après le collage : l'interface du harnais range
      // d'abord le texte collé, puis prend la touche (Terminals.pasteWhenReady).
      setTimeout(() => agent.write("\r"), 400).unref?.()
      reply(true, { result: { sent: true, state_before: state, ...(saved.length ? { attachments: saved } : {}) } })
      this.poke()
    } catch (err) {
      reply(false, { error: (err as Error).message })
    }
  }
}

function studioName(): string {
  try {
    const name = os.hostname().replace(/\.local$/i, "")
    return name ? `Zyvro Studio (${name})` : "Zyvro Studio"
  } catch {
    return "Zyvro Studio"
  }
}

