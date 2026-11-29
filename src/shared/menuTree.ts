// Le menu de l'application en arbre, tel que la barre de menus de Windows le dessine
// (panels/MenuBar). Sous Windows la barre native est cachée avec la barre de titre : les
// menus sont dessinés par le rendu, mais ils restent ceux du processus principal — lus à
// chaque ouverture, et chaque entrée choisie y est faite par le menu lui-même.
//
// Le type seul, ici : le rendu et le preload ne peuvent pas importer un module du
// processus principal (main/menulist construit l'arbre).

export type MenuNode = {
  /**
   * La position de l'entrée, indice par indice depuis la racine du menu. C'est elle qui la
   * désigne, pas son nom : deux fichiers récents peuvent s'appeler `index.ts`.
   */
  at: number[]
  type: "normal" | "separator" | "submenu" | "checkbox" | "radio"
  /** Sans les `&` de Windows. */
  label: string
  /** Le chemin d'un projet récent, le dossier d'un fichier récent. */
  sublabel: string
  /** Tel qu'Electron l'écrit, « CmdOrCtrl+Shift+P » ; le rendu le met en forme. */
  accelerator: string
  enabled: boolean
  checked: boolean
  submenu: MenuNode[]
}
