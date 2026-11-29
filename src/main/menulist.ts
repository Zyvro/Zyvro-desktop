import type { Menu, MenuItem } from "electron"
import type { MenuNode } from "../shared/menuTree"

// Le menu de l'application, mis à plat pour la palette de commandes (⌘⇧P).
//
// La palette ne tient pas sa propre liste : elle lit celle du menu. Deux
// listes, c'est une commande qui existe dans l'une et pas dans l'autre, et un
// raccourci affiché dans la palette qui n'est plus celui du menu. Ici il n'y a
// qu'une vérité, et la palette en est une autre façon de s'en servir.

export type MenuCommand = {
  /** Le chemin dans le menu, qui sert d'identifiant : « File › Save ». */
  id: string
  label: string
  /** Le chemin des menus parents, pour la palette : « File », « View ». */
  group: string
  /** Tel qu'Electron l'écrit, « CmdOrCtrl+Shift+P » ; le rendu le met en forme. */
  accelerator: string
}

const SEP = " › "

// Les rôles qui n'ont rien à faire dans une palette : ils agissent sur ce qui
// a le focus, et le focus, au moment où l'on choisit dans la palette, c'est la
// palette. « Copy » y copierait la requête.
const HORS_PALETTE = new Set([
  "undo",
  "redo",
  "cut",
  "copy",
  "paste",
  "pasteandmatchstyle",
  "selectall",
  "delete",
  "services",
  "startspeaking",
  "stopspeaking",
])

function labelOf(item: MenuItem): string {
  return (item.label || "").replace(/&/g, "").trim()
}

// acceleratorOf : le raccourci de l'entrée. Celui des rôles d'Electron (Undo, Copy,
// Reload…) n'est pas toujours écrit dans l'entrée : Electron le tire de sa table des rôles
// au moment de dessiner le menu natif, par `getDefaultRoleAccelerator` — non documentée,
// donc demandée prudemment.
function acceleratorOf(item: MenuItem): string {
  if (typeof item.accelerator === "string" && item.accelerator) return item.accelerator
  const parDefaut = (item as unknown as { getDefaultRoleAccelerator?: () => unknown }).getDefaultRoleAccelerator
  const a = typeof parDefaut === "function" ? parDefaut.call(item) : undefined
  return typeof a === "string" ? a : ""
}

export function flattenMenu(menu: Menu | null): MenuCommand[] {
  const out: MenuCommand[] = []
  const walk = (items: MenuItem[], parents: string[]) => {
    for (const item of items) {
      if (item.type === "separator" || !item.visible) continue
      const label = labelOf(item)
      if (item.submenu) {
        walk(item.submenu.items, label ? [...parents, label] : parents)
        continue
      }
      if (!label || !item.enabled) continue
      if (item.role && HORS_PALETTE.has(String(item.role).toLowerCase())) continue
      out.push({
        id: [...parents, label].join(SEP),
        label,
        group: parents.join(SEP),
        accelerator: acceleratorOf(item),
      })
    }
  }
  if (menu) walk(menu.items, [])
  return out
}

// findMenuItem : l'entrée qu'un identifiant désigne, ou null.
export function findMenuItem(menu: Menu | null, id: string): MenuItem | null {
  if (!menu) return null
  const parts = id.split(SEP)
  let items = menu.items
  let found: MenuItem | null = null
  for (let i = 0; i < parts.length; i++) {
    found = items.find((item) => item.type !== "separator" && labelOf(item) === parts[i]) ?? null
    if (!found) return null
    if (i < parts.length - 1) {
      if (!found.submenu) return null
      items = found.submenu.items
    }
  }
  return found && !found.submenu && found.enabled ? found : null
}

// ---- l'arbre, pour la barre de menus de Windows ---------------------------------------

const TYPES = new Set<MenuNode["type"]>(["normal", "separator", "submenu", "checkbox", "radio"])

// menuTree : le menu tel qu'on le voit — sans les entrées cachées (le second « Zoom In »,
// qui ne sert qu'au raccourci), et sans séparateur en tête, en fin ou en double.
export function menuTree(menu: Menu | null): MenuNode[] {
  const walk = (items: MenuItem[], parent: number[]): MenuNode[] => {
    const out: MenuNode[] = []
    items.forEach((item, i) => {
      if (!item.visible) return
      const at = [...parent, i]
      if (item.type === "separator") {
        if (out.length > 0 && out[out.length - 1].type !== "separator") {
          out.push({ at, type: "separator", label: "", sublabel: "", accelerator: "", enabled: false, checked: false, submenu: [] })
        }
        return
      }
      const submenu = item.submenu ? walk(item.submenu.items, at) : []
      const label = labelOf(item)
      if (!label) return
      out.push({
        at,
        type: item.submenu ? "submenu" : TYPES.has(item.type as MenuNode["type"]) ? (item.type as MenuNode["type"]) : "normal",
        label,
        sublabel: typeof item.sublabel === "string" ? item.sublabel : "",
        accelerator: item.submenu ? "" : acceleratorOf(item),
        enabled: item.enabled,
        checked: Boolean(item.checked),
        submenu,
      })
    })
    while (out.length > 0 && out[out.length - 1].type === "separator") out.pop()
    return out
  }
  return menu ? walk(menu.items, []) : []
}

// findMenuItemAt : l'entrée à cette position, si elle porte toujours ce nom.
//
// Le menu est refait quand une fenêtre prend le focus (les fichiers récents suivent le
// projet au premier plan) : entre l'ouverture d'un menu et le clic, une position peut
// avoir changé de sens. Le nom vérifie qu'on fait bien ce que la personne a choisi.
export function findMenuItemAt(menu: Menu | null, at: number[], label: string): MenuItem | null {
  if (!menu || at.length === 0) return null
  let items = menu.items
  let found: MenuItem | null = null
  for (let i = 0; i < at.length; i++) {
    found = items[at[i]] ?? null
    if (!found || found.type === "separator" || !found.visible) return null
    if (i < at.length - 1) {
      if (!found.submenu) return null
      items = found.submenu.items
    }
  }
  return found && !found.submenu && found.enabled && labelOf(found) === label ? found : null
}
