import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { queryClient } from "~/lib/queryClient"
import type { BrowserImportResult, BrowserProfileInfo } from "../../shared/browserImport"

// Settings › Browser : recopier dans le navigateur de Studio les connexions
// d'un profil Chrome, Brave, Arc, Edge… (main/browserImport). Les agents qui
// ouvrent une page, depuis Studio ou Home Assistant, arrivent alors connectés
// aux sites habituels, sans que la personne se reconnecte site par site.
//
// La liste des profils vient du principal (TanStack Query) ; l'import ne se
// lance qu'au clic, c'est lui qui fait poser la question du Trousseau.

const KEY = ["browser-import"]
// La corbeille porte un autre nom sous Windows.
const TRASH = navigator.userAgent.includes("Windows") ? "Recycle Bin" : "Trash"
const bouton =
  "h-8 shrink-0 rounded-md border border-white/10 px-3 text-[12px] hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50"

function cleanError(err: unknown): string {
  return err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err)
}

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return new Date(at).toLocaleDateString()
}

function summary(r: BrowserImportResult): string {
  const skipped = r.skipped.expired + r.skipped.partitioned + r.skipped.undecryptable + r.skipped.refused
  const passwords = r.passwords ? ` and ${r.passwords.imported.toLocaleString()} password${r.passwords.imported === 1 ? "" : "s"}` : ""
  return (
    `${r.imported.toLocaleString()} cookies${passwords} from ${r.browserName} · ${r.profileName}, for ${r.sitesCount} site${r.sitesCount === 1 ? "" : "s"}` +
    (r.sites.length ? ` (only ${r.sites.join(", ")})` : "") +
    (skipped ? `. ${skipped.toLocaleString()} left out (expired, tied to another site or unreadable).` : ".")
  )
}

function reloadedNote(count: number): string {
  return count > 0 ? ` ${count} open page${count === 1 ? " was" : "s were"} reloaded.` : ""
}

export function SettingsBrowser(): JSX.Element | null {
  const { data: status } = useQuery({ queryKey: KEY, queryFn: () => window.zyvro.browserImport.status() })
  const [sites, setSites] = useState("")
  const [withPasswords, setWithPasswords] = useState(false)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [done, setDone] = useState<BrowserImportResult | null>(null)
  const [cleared, setCleared] = useState<number | null>(null)
  const [csv, setCsv] = useState<{ imported: number; skipped: number; file: string; trashed: boolean } | null>(null)
  if (!status) return null

  const run = async (p: BrowserProfileInfo, siteList: string, passwords: boolean): Promise<void> => {
    setBusy(`${p.browser}/${p.profile}`)
    setError("")
    setDone(null)
    setCleared(null)
    try {
      setDone(await window.zyvro.browserImport.run(p.browser, p.profile, siteList, passwords))
      await queryClient.invalidateQueries({ queryKey: KEY })
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy("")
    }
  }

  const clear = async (): Promise<void> => {
    setBusy("clear")
    setError("")
    setDone(null)
    try {
      setCleared(await window.zyvro.browserImport.clear())
      await queryClient.invalidateQueries({ queryKey: KEY })
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy("")
    }
  }

  const importCsv = async (): Promise<void> => {
    setBusy("csv")
    setError("")
    setCsv(null)
    try {
      const result = await window.zyvro.browserImport.passwordsCsv()
      if (result) setCsv({ ...result, trashed: false })
      await queryClient.invalidateQueries({ queryKey: KEY })
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy("")
    }
  }

  const trashCsv = async (): Promise<void> => {
    setBusy("trash")
    setError("")
    try {
      await window.zyvro.browserImport.trashCsv()
      setCsv((c) => (c ? { ...c, trashed: true } : c))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy("")
    }
  }

  const forget = async (): Promise<void> => {
    setBusy("forget")
    setError("")
    try {
      await window.zyvro.browserImport.forgetPasswords()
      await queryClient.invalidateQueries({ queryKey: KEY })
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy("")
    }
  }

  const last = status.last
  const lastProfile = last && status.profiles.find((p) => p.browser === last.browser && p.profile === last.profile)
  const byBrowser = new Map<string, BrowserProfileInfo[]>()
  for (const p of status.profiles) byBrowser.set(p.browserName, [...(byBrowser.get(p.browserName) ?? []), p])

  return (
    <>
      <h2 className="mt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Import sign-ins</h2>
      <p className="mt-2 text-[12px] text-muted-foreground">
        Copy the sign-ins (cookies) of a Chrome, Brave, Arc, Edge or Vivaldi profile into Studio's browser. The Browser tab and
        your agents, here or from Home Assistant, then open your usual sites already signed in. Passwords, history and
        extensions are not copied. It is a copy, not a sync: when a site signs you out, import again.
      </p>

      {!status.supported ? (
        <p className="mt-4 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3 text-[12px] text-muted-foreground">{status.reason}</p>
      ) : (
        <>
          <label className="mt-5 block text-[13px] font-medium" htmlFor="browser-import-sites">
            Only these sites
          </label>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            Optional. Separate with commas, e.g. <span className="text-foreground">github.com, notion.so</span>. Subdomains are
            included. Empty: every site of the profile.
          </p>
          <input
            id="browser-import-sites"
            value={sites}
            onChange={(e) => setSites(e.target.value)}
            placeholder="All sites"
            spellCheck={false}
            className="mt-2 h-8 w-full rounded-md border border-white/10 bg-white/[0.03] px-2 text-[13px] outline-none focus:border-primary/50"
          />

          <label className="mt-4 flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={withPasswords}
              onChange={(e) => setWithPasswords(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-[hsl(var(--primary))]"
            />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium">Passwords too</span>
              <span className="block text-[12px] text-muted-foreground">
                So agents can sign in when a site asks. Studio keeps them encrypted in the Keychain and types them itself, only
                on the site they were saved for: agents ask “sign in” and never see a password.
              </span>
            </span>
          </label>

          {status.profiles.length === 0 && (
            <p className="mt-4 text-[12px] text-muted-foreground">No Chrome, Brave, Arc, Edge, Vivaldi, Chromium or Opera profile found on this Mac.</p>
          )}
          {[...byBrowser].map(([browserName, profiles]) => (
            <div key={browserName} className="mt-5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{browserName}</p>
              {profiles.map((p) => {
                const id = `${p.browser}/${p.profile}`
                return (
                  <div key={id} className="flex items-center justify-between gap-4 border-b border-white/[0.06] py-3">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] text-foreground">{p.name}</p>
                      {p.account && <p className="truncate text-[12px] text-muted-foreground">{p.account}</p>}
                    </div>
                    <button type="button" className={bouton} disabled={busy !== ""} onClick={() => void run(p, sites, withPasswords)}>
                      {busy === id ? (
                        <span className="flex items-center gap-1.5">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Importing…
                        </span>
                      ) : (
                        "Import"
                      )}
                    </button>
                  </div>
                )
              })}
            </div>
          ))}
          {busy !== "" && busy !== "clear" && (
            <p className="mt-3 text-[12px] text-amber-300">
              macOS may ask whether Zyvro Studio can use the browser's “Safe Storage” key: click Allow (or Always Allow).
            </p>
          )}
        </>
      )}

      {error && <p className="mt-3 text-[12px] text-red-400">{error}</p>}
      {done && (
        <p className="mt-3 text-[12px] text-emerald-300">
          Imported {summary(done)}
          {reloadedNote(done.reloaded ?? 0)}
        </p>
      )}
      {cleared !== null && (
        <p className="mt-3 text-[12px] text-emerald-300">
          Studio's browser is signed out of every site.{reloadedNote(cleared)}
        </p>
      )}

      {last && !done && (
        <div className="mt-6 flex items-center justify-between gap-4 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
          <p className="min-w-0 text-[12px] text-muted-foreground">
            <span className="text-foreground">Last import, {ago(last.at)}:</span> {summary(last)}
          </p>
          {lastProfile && (
            <button
              type="button"
              className={cn(bouton, "border-primary/40 text-primary")}
              disabled={busy !== ""}
              onClick={() => void run(lastProfile, last.sites.join(", "), last.passwords !== undefined)}
            >
              Import again
            </button>
          )}
        </div>
      )}

      <h2 className="mt-10 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Passwords from a file</h2>
      <div className="flex items-start justify-between gap-6 border-b border-white/[0.06] py-4">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-foreground">Import a password export (CSV)</p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            Optional, and the only way on Windows. In Chrome: Password Manager › Settings › Export passwords (Edge, Brave,
            Firefox, Safari and Bitwarden exports work too). Studio keeps the passwords encrypted for agents to sign in with,
            only on the site each one belongs to; they never see them. The file holds every password in clear: delete it after.
          </p>
        </div>
        <button type="button" className={bouton} disabled={busy !== ""} onClick={() => void importCsv()}>
          {busy === "csv" ? "Importing…" : "Choose file…"}
        </button>
      </div>
      {csv && (
        <div className="mt-3 flex items-center justify-between gap-4 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
          <p className="min-w-0 text-[12px] text-emerald-300">
            Imported {csv.imported.toLocaleString()} password{csv.imported === 1 ? "" : "s"} from {csv.file}
            {csv.skipped ? ` (${csv.skipped.toLocaleString()} line${csv.skipped === 1 ? "" : "s"} without a web address or a password left out)` : ""}.
            {csv.trashed ? ` The file is in the ${TRASH}: empty it to be sure.` : ""}
          </p>
          {!csv.trashed && (
            <button type="button" className={cn(bouton, "border-amber-400/40 text-amber-300")} disabled={busy !== ""} onClick={() => void trashCsv()}>
              {busy === "trash" ? "Moving…" : `Move the file to the ${TRASH}`}
            </button>
          )}
        </div>
      )}

      <h2 className="mt-10 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Browser data</h2>
      {status.passwords.count > 0 && (
        <div className="flex items-start justify-between gap-6 border-b border-white/[0.06] py-4">
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-foreground">Saved passwords</p>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
              {status.passwords.count.toLocaleString()} for {status.passwords.sites.toLocaleString()} site
              {status.passwords.sites === 1 ? "" : "s"}, encrypted. Agents can sign in with them; they never see them.
            </p>
          </div>
          <button type="button" className={bouton} disabled={busy !== ""} onClick={() => void forget()}>
            {busy === "forget" ? "Forgetting…" : "Forget"}
          </button>
        </div>
      )}
      <div className="flex items-start justify-between gap-6 border-b border-white/[0.06] py-4">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-foreground">Sign out everywhere</p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            Erase the cookies, storage and cache of Studio's browser: imported sign-ins and the ones made in the Browser tab.
          </p>
        </div>
        <button type="button" className={bouton} disabled={busy !== ""} onClick={() => void clear()}>
          {busy === "clear" ? "Erasing…" : "Sign out"}
        </button>
      </div>
    </>
  )
}
