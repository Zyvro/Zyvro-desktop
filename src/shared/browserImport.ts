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
}

export type BrowserImportStatus = {
  supported: boolean
  reason: string
  profiles: BrowserProfileInfo[]
  last: BrowserImportResult | null
}
