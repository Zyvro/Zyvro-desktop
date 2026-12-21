import { BROWSER_RELEASE_URL } from "../../shared/browserImport"

// Les pages des onglets Browser de cette fenêtre, et leur départ.
//
// Retirer une <webview> du DOM détruit sa page sans jouer `beforeunload` ni
// `pagehide` (vérifié sous Electron 44, 22/12/2026). Discord n'écrit son jeton
// dans le localStorage qu'à ce moment-là : fermer l'onglet après s'être
// connecté perdait la connexion. Tout ce qui retire un onglet Browser — la
// croix, ⌘W, « Close All », changer ou fermer de projet — fait donc d'abord
// partir sa page vers BROWSER_RELEASE_URL, et ne le retire qu'ensuite.
//
// Le registre est tenu par BrowserTab (sa ref à rappel) ; il n'appelle jamais
// `window` au chargement, pour que les vérifications sous Node puissent
// importer le magasin qui s'en sert.

type Page = Electron.WebviewTag

const pages = new Map<string, Page>()
const leaving = new Map<string, Promise<void>>()
// Une page qu'on a déjà fait partir ne repart pas : si le délai a expiré avant
// la fin, son adresse est encore l'ancienne, et la redemander bouclerait.
const released = new WeakSet<Page>()

export function trackPage(tabId: string, page: Page): void {
  pages.set(tabId, page)
  released.delete(page)
}

export function untrackPage(tabId: string, page: Page): void {
  if (pages.get(tabId) === page) pages.delete(tabId)
}

function isLive(page: Page): boolean {
  if (released.has(page)) return false
  try {
    const url = page.getURL()
    return url !== "" && !url.startsWith("about:blank")
  } catch {
    // Avant `dom-ready`, la vue ne répond pas : il n'y a encore rien à garder.
    return false
  }
}

/**
 * Fait partir la page d'un onglet Browser. Rend `null` quand il n'y a rien à
 * attendre (pas un onglet Browser, page vide, déjà partie) : l'appelant ferme
 * alors tout de suite, sans détour asynchrone.
 */
export function releasePage(tabId: string, ms = 1500): Promise<void> | null {
  const pending = leaving.get(tabId)
  if (pending) return pending
  const page = pages.get(tabId)
  if (!page || !isLive(page)) return null
  released.add(page)
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    page
      .loadURL(BROWSER_RELEASE_URL)
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer)
        resolve()
      })
  }).then(() => {
    leaving.delete(tabId)
  })
  leaving.set(tabId, done)
  return done
}

/** Fait partir les pages nommées, ou toutes celles de la fenêtre. */
export async function releasePages(tabIds?: string[]): Promise<void> {
  const ids = tabIds ?? [...pages.keys()]
  await Promise.all(ids.map((id) => releasePage(id)).filter((p) => p !== null))
}

/**
 * La fermeture de la fenêtre a été annulée (fichiers non enregistrés) après que
 * le principal a fait partir les pages : elles reviennent où elles étaient.
 */
export function restorePages(): void {
  for (const page of pages.values()) {
    try {
      if (page.getURL() === BROWSER_RELEASE_URL && page.canGoBack()) page.goBack()
      released.delete(page)
    } catch {
      // Une vue pas encore prête n'a rien perdu.
    }
  }
}
