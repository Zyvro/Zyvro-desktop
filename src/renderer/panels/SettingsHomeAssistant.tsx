import { useState, useSyncExternalStore, type ReactNode } from "react"
import { cn } from "@/lib/utils"
import type { HaStatus } from "../../shared/homeassistant"

// Settings › Home Assistant : relier Studio à Home Assistant, quand on le veut.
//
// C'est Studio qui se connecte à Home Assistant, jamais l'inverse (voir
// shared/homeassistant) : rien n'écoute sur le Mac. Ici on donne les adresses
// (la locale, et Nabu Casa pour quand le Mac n'est pas à la maison), on se
// connecte avec son compte Home Assistant, et on allume ou éteint le lien.
//
// L'état vient du principal, qui le pousse à chaque changement : un magasin
// de module lu par useSyncExternalStore, abonné au premier lecteur.

let current: HaStatus | null = null
const listeners = new Set<() => void>()
let wired = false

function emit(next: HaStatus): void {
  current = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!wired) {
    wired = true
    window.zyvro.homeAssistant.onChanged(emit)
    void window.zyvro.homeAssistant.status().then(emit)
  }
  return () => {
    listeners.delete(listener)
  }
}

const getStatus = (): HaStatus | null => current

const champ = "h-8 w-full rounded-md border border-white/10 bg-white/[0.03] px-2 text-[13px] outline-none focus:border-primary/50"
const bouton =
  "h-8 shrink-0 rounded-md border border-white/10 px-3 text-[12px] hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50"

function Ligne({ titre, aide, children }: { titre: string; aide: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-white/[0.06] py-4">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-foreground">{titre}</p>
        <div className="mt-0.5 text-[12px] text-muted-foreground">{aide}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

const PHASES: Record<HaStatus["phase"], { label: string; dot: string }> = {
  off: { label: "Not connected", dot: "bg-white/25" },
  connecting: { label: "Connecting…", dot: "bg-amber-400" },
  connected: { label: "Connected", dot: "bg-emerald-400" },
  error: { label: "Problem", dot: "bg-red-400" },
}

export function SettingsHomeAssistant(): JSX.Element | null {
  const status = useSyncExternalStore(subscribe, getStatus)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [token, setToken] = useState("")
  if (!status) return null

  const act = async (what: string, run: () => Promise<HaStatus>): Promise<void> => {
    setBusy(what)
    setError("")
    try {
      emit(await run())
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err))
    } finally {
      setBusy("")
    }
  }

  const [local = "", remote = ""] = status.urls
  const saveUrls = (nextLocal: string, nextRemote: string): void => {
    if (nextLocal.trim() === local && nextRemote.trim() === remote) return
    void act("urls", () => window.zyvro.homeAssistant.configure({ urls: [nextLocal, nextRemote].filter((u) => u.trim()) }))
  }
  const phase = PHASES[status.phase]

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
        <span className={cn("h-2 w-2 shrink-0 rounded-full", phase.dot)} aria-hidden />
        <span className="min-w-0 flex-1 text-[12px] text-muted-foreground">
          <span className="text-foreground">{phase.label}</span>
          {status.phase === "connected" && status.via && (
            <>
              {" "}
              through {status.via}
              {status.haVersion ? ` (Home Assistant ${status.haVersion})` : ""} · {status.sessions} agent session
              {status.sessions === 1 ? "" : "s"} shared
            </>
          )}
          {status.message && <span className="block">{status.message}</span>}
        </span>
        {status.enabled ? (
          <button type="button" className={bouton} disabled={busy !== ""} onClick={() => void act("connect", () => window.zyvro.homeAssistant.disconnect())}>
            Disconnect
          </button>
        ) : (
          <button
            type="button"
            className={cn(bouton, "border-primary/40 text-primary")}
            disabled={busy !== "" || !status.credential || status.urls.length === 0}
            onClick={() => void act("connect", () => window.zyvro.homeAssistant.connect())}
          >
            Connect
          </button>
        )}
      </div>
      {error && <p className="mt-2 text-[12px] text-red-400">{error}</p>}

      <h2 className="mt-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Addresses</h2>
      {/* Gardées au départ du champ : une adresse à moitié tapée ne doit pas
          être essayée. `key` remet le champ à ce qui a été retenu. */}
      <Ligne titre="Local address" aide="Tried first, e.g. http://192.168.1.95:8123 or http://homeassistant.local:8123.">
        <input
          key={`l-${local}`}
          className={cn(champ, "w-72")}
          defaultValue={local}
          placeholder="http://homeassistant.local:8123"
          onBlur={(e) => saveUrls(e.target.value, remote)}
        />
      </Ligne>
      <Ligne titre="Remote address" aide="Used when the local one does not answer: your Nabu Casa address (https://….ui.nabu.casa), for when the Mac is away from home.">
        <input
          key={`r-${remote}`}
          className={cn(champ, "w-72")}
          defaultValue={remote}
          placeholder="https://xxxx.ui.nabu.casa"
          onBlur={(e) => saveUrls(local, e.target.value)}
        />
      </Ligne>

      <h2 className="mt-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Account</h2>
      {status.credential ? (
        <Ligne
          titre={status.credential === "oauth" ? "Signed in with your Home Assistant account" : "Using a long-lived access token"}
          aide="Signing out disconnects and revokes Studio's access in Home Assistant."
        >
          <button type="button" className={bouton} disabled={busy !== ""} onClick={() => void act("logout", () => window.zyvro.homeAssistant.logout())}>
            Sign out
          </button>
        </Ligne>
      ) : (
        <>
          <Ligne titre="Sign in" aide="Opens your Home Assistant's own sign-in page. Studio keeps a refresh token, encrypted in the system keychain.">
            <button
              type="button"
              className={bouton}
              disabled={busy !== "" || status.urls.length === 0}
              onClick={() => void act("login", () => window.zyvro.homeAssistant.login(status.urls[0]))}
            >
              {busy === "login" ? "Waiting for sign-in…" : "Sign in with Home Assistant"}
            </button>
          </Ligne>
          <Ligne titre="Or use an access token" aide="Created in Home Assistant › your profile › Security › Long-lived access tokens.">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void act("token", () => window.zyvro.homeAssistant.useToken(token)).then(() => setToken(""))
              }}
            >
              <input type="password" className={cn(champ, "w-56")} value={token} onChange={(e) => setToken(e.target.value)} placeholder="eyJhbGciOi…" />
              <button type="submit" className={bouton} disabled={busy !== "" || token.trim().length < 20}>
                Save
              </button>
            </form>
          </Ligne>
        </>
      )}

      <h2 className="mt-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Behaviour</h2>
      <Ligne titre="Connect when Studio starts" aide="Off: the link only goes up when you press Connect.">
        <input
          type="checkbox"
          className="h-4 w-4 accent-sky-400"
          checked={status.autoConnect}
          onChange={(e) => void act("auto", () => window.zyvro.homeAssistant.configure({ autoConnect: e.target.checked }))}
        />
      </Ligne>

      <h2 className="mt-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">New projects</h2>
      <Ligne
        titre="Folder for new projects"
        aide={
          <>
            The Home Assistant assistant can create new projects only inside this folder. Off while no folder is chosen.
            <span className="mt-1 block break-all text-foreground">{status.newProjectsFolder ?? "No folder chosen"}</span>
          </>
        }
      >
        <div className="flex gap-2">
          <button
            type="button"
            className={bouton}
            disabled={busy !== ""}
            onClick={() => void act("folder", () => window.zyvro.homeAssistant.chooseProjectsFolder())}
          >
            Choose folder…
          </button>
          {status.newProjectsFolder && (
            <button
              type="button"
              className={bouton}
              disabled={busy !== ""}
              onClick={() => void act("folder", () => window.zyvro.homeAssistant.clearProjectsFolder())}
            >
              Clear
            </button>
          )}
        </div>
      </Ligne>

      <h2 className="mt-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">What Home Assistant gets</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-[12px] leading-relaxed text-muted-foreground">
        <li>One sensor per open agent tab (working, waiting for you, idle) with its last messages, and events when a turn ends or an agent waits.</li>
        <li>
          Actions <code>zyvro.prompt</code>, <code>zyvro.stop</code> and <code>zyvro.read</code>, and a “Zyvro Studio” LLM API to tick in your voice
          assistant's settings so it can list, read and instruct your agents.
        </li>
        <li>
          An agent that waits for a permission or a question is never answered from Home Assistant: you answer it on the Mac.
        </li>
        <li>
          Needs the Zyvro Studio integration in Home Assistant (github.com/Zyvro/Zyvro-homeassistant), added in Settings › Devices &amp; services, and an
          administrator account.
        </li>
      </ul>
    </>
  )
}
