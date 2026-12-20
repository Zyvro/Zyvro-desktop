// La session du navigateur de Studio : les onglets Browser (attribut
// `partition` de la <webview>, renderer) et les vues sans tête (main/browser)
// la partagent, et l'import des connexions y écrit. Ici, dans shared, parce
// que les deux côtés doivent écrire exactement la même chaîne.
export const BROWSER_PARTITION = "persist:zyvro-browser"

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
