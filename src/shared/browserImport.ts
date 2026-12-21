// La session du navigateur de Studio : les onglets Browser (attribut
// `partition` de la <webview>, renderer) et les vues sans tête (main/browser)
// la partagent, et l'import des connexions y écrit. Ici, dans shared, parce
// que les deux côtés doivent écrire exactement la même chaîne.
export const BROWSER_PARTITION = "persist:zyvro-browser"

// Où va une page du navigateur juste avant de disparaître (onglet fermé,
// projet quitté, fenêtre fermée, app quittée, vue sans tête fermée).
//
// Chromium ne joue NI `beforeunload` NI `pagehide` quand on détruit une vue :
// ni en retirant la <webview> du DOM, ni en fermant la fenêtre, ni en quittant.
// Seule une navigation les déclenche. Or Discord retire son jeton du
// localStorage tant que l'app tourne et ne l'y réécrit qu'au départ de la page :
// une connexion faite dans Studio était perdue à la fermeture de l'onglet, et
// Discord redemandait de se connecter (22/12/2026). On fait donc partir la page
// vers une page blanche avant de la détruire. Le fragment la distingue d'un
// `about:blank` ordinaire : l'onglet ne doit pas prendre ce départ pour une
// adresse que la personne aurait ouverte.
export const BROWSER_RELEASE_URL = "about:blank#zyvro-release"

// Ce que Settings › Browser montre de l'import des connexions d'un navigateur
// Chromium (main/browserImport, main/chromiumCookies).

export type BrowserProfileInfo = {
  browser: string
  browserName: string
  profile: string
  name: string
  account: string
}

export type BrowserImportResult = {
  browser: string
  browserName: string
  profile: string
  profileName: string
  /** Vide : tous les sites. */
  sites: string[]
  at: number
  imported: number
  /** Le nombre de sites (hôtes) qui ont reçu au moins un cookie. */
  sitesCount: number
  skipped: { expired: number; partitioned: number; undecryptable: number; refused: number }
  /** Les pages ouvertes rechargées pour qu'elles voient les connexions. */
  reloaded?: number
  /** Quand la case « mots de passe aussi » était cochée. */
  passwords?: { imported: number; unreadable: number }
}

export type BrowserImportStatus = {
  supported: boolean
  reason: string
  profiles: BrowserProfileInfo[]
  last: BrowserImportResult | null
  /** Les mots de passe rangés (chiffrés) pour la connexion des agents. */
  passwords: { count: number; sites: number }
}
