// Le module `node:sqlite` de Node 22.5+ (Electron 44 embarque Node 24), que
// @types/node 20 ne décrit pas encore. Seulement ce dont main/chromiumCookies
// se sert : ouvrir une base, préparer une requête, lire toutes les lignes.
declare module "node:sqlite" {
  export class StatementSync {
    all(...params: unknown[]): Record<string, unknown>[]
  }
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean; open?: boolean })
    prepare(sql: string): StatementSync
    close(): void
  }
}
