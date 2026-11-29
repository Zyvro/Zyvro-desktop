import { useSyncExternalStore, type KeyboardEvent } from "react"
import * as Menu from "@radix-ui/react-dropdown-menu"
import { Check, ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"
import type { MenuNode } from "../../shared/menuTree"
import { formatAccelerator } from "../../shared/fuzzy"
import logo from "../../../resources/tray/tray@2x.png"

// La barre de menus de Windows, dans la barre de titre, comme celle de VS Code.
//
// Sous Windows la barre de titre native est cachée (shared/windowChrome), et avec elle la
// barre de menus Win32 qui s'empilait au-dessus de la nôtre. Les menus viennent ici : le
// logo, puis File, Edit, View, Go, Window. macOS garde son menu en haut de l'écran, Linux
// sa barre native ; ce composant n'est monté que sous Windows (TitleBar).
//
// Les menus ne sont pas recopiés : c'est le menu du processus principal, lu en arbre à
// chaque ouverture (les fichiers récents changent), et l'entrée choisie est faite par lui
// — rôles d'Electron compris. Les raccourcis, eux, restent ceux du menu natif, que la
// fenêtre garde même sans barre pour l'afficher.
//
// Ce que fait la barre native, et qu'il faut refaire :
//
// - **survoler un titre quand un menu est ouvert ouvre le sien** ;
// - **← et → passent d'un menu au voisin**, ou d'un titre à l'autre ;
// - **Alt seul donne le clavier à la barre**, Alt+lettre ouvre un menu (F, E, V, G, W),
//   les lettres soulignées tant qu'Alt est tenu — sauf dans un terminal, où Alt+F
//   appartient au shell (« forward-word »), comme `terminal.integrated.allowMnemonics` ;
// - **le focus revient où il était** : Edit › Copy copie la sélection de l'éditeur, pas le
//   menu, et Échap rend le clavier à ce qu'on tapait.
//
// Pas d'effet : l'état vit dans ce module et les écouteurs du clavier sont posés une
// fois, à l'import, comme le reste de l'app.

type State = {
  menus: MenuNode[]
  /** Le menu ouvert, par sa position dans la barre. */
  open: number | null
  /** Les lettres soulignées : Alt tenu, ou la barre au clavier. */
  mnemonics: boolean
}

let state: State = { menus: [], open: null, mnemonics: false }
const listeners = new Set<() => void>()

function set(next: Partial<State>): void {
  state = { ...state, ...next }
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function snapshot(): State {
  return state
}

// Relire le menu : à l'import pour les titres, et à chaque ouverture pour le contenu.
function refresh(): void {
  void window.zyvro.menu
    .tree()
    .then((menus) => set({ menus }))
    .catch(() => {})
}

// ---- le focus ------------------------------------------------------------------------

/** Ce qui avait le clavier avant la barre, pour le lui rendre. */
let avant: HTMLElement | null = null
/** L'entrée choisie, faite une fois le menu fermé et le focus rendu. */
let choisie: MenuNode | null = null

const BARRE = "[data-zy-menubar]"

function dansLaBarre(el: Element | null): boolean {
  return Boolean(el?.closest(`${BARRE}, [data-zy-menubar-content]`))
}

function dansUnTerminal(el: EventTarget | null): boolean {
  return el instanceof Element && Boolean(el.closest(".xterm"))
}

// Depuis la barre elle-même (Alt, puis ↓ sur un titre), ce qu'on retient est déjà retenu.
function retenirFocus(): void {
  const actif = document.activeElement
  if (dansLaBarre(actif)) return
  avant = actif instanceof HTMLElement && actif !== document.body ? actif : null
}

function rendreFocus(): void {
  const el = avant
  avant = null
  if (el && el.isConnected) el.focus({ preventScroll: true })
  else (document.activeElement as HTMLElement | null)?.blur?.()
}

function titres(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`${BARRE} [data-zy-menu-title]`))
}

function ouvrir(index: number): void {
  if (state.open === null) retenirFocus()
  refresh()
  set({ open: index })
}

function fermer(): void {
  set({ open: null, mnemonics: false })
}

// Le menu vient de se fermer. S'il en remplace un autre (survol, ←/→), rien à rendre :
// le suivant prend le focus. Sinon le clavier revient où il était, et c'est alors
// seulement que l'entrée choisie est faite — Copy agit sur ce qui a le focus.
function apresFermeture(): void {
  if (state.open !== null) return
  const entree = choisie
  choisie = null
  rendreFocus()
  if (entree) void window.zyvro.menu.runAt(entree.at, entree.label)
}

// ---- Alt -----------------------------------------------------------------------------

function lettre(node: MenuNode): string {
  return node.label.charAt(0).toLowerCase()
}

let altSeul = false

if (window.zyvro?.platform === "win32") {
  refresh()
  // En phase de bouillonnement : un éditeur ou un terminal qui garde Alt+lettre pour lui
  // l'arrête avant qu'il arrive ici.
  window.addEventListener("keydown", (e) => {
    if (e.key === "Alt") {
      if (!e.repeat) altSeul = !e.ctrlKey && !e.shiftKey && !e.metaKey
      // Pas pour Ctrl+Alt+S : les lettres ne s'allument que pour Alt seul.
      if (altSeul && !state.mnemonics) set({ mnemonics: true })
      return
    }
    altSeul = false
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented || dansUnTerminal(e.target)) return
    const i = state.menus.findIndex((m) => lettre(m) === e.key.toLowerCase())
    if (i < 0) return
    e.preventDefault()
    ouvrir(i)
  })
  window.addEventListener("keyup", (e) => {
    if (e.key !== "Alt") return
    const seul = altSeul
    altSeul = false
    if (!seul || state.open !== null) {
      if (!dansLaBarre(document.activeElement)) set({ mnemonics: false })
      return
    }
    // Alt seul, relâché : la barre prend le clavier, ou le rend si elle l'avait.
    // Le système ouvrirait sinon le menu de la fenêtre à la prochaine touche.
    e.preventDefault()
    if (dansLaBarre(document.activeElement)) {
      set({ mnemonics: false })
      rendreFocus()
      return
    }
    retenirFocus()
    titres()[0]?.focus()
    set({ mnemonics: true })
  })
  window.addEventListener("mousedown", (e) => {
    altSeul = false
    if (state.mnemonics && state.open === null && !dansLaBarre(e.target as Element)) set({ mnemonics: false })
  })
  // Une autre fenêtre au premier plan : un menu natif se refermerait, celui-ci aussi.
  window.addEventListener("blur", () => {
    altSeul = false
    if (state.open !== null) {
      choisie = null
      fermer()
    } else if (state.mnemonics) set({ mnemonics: false })
  })
}

// ---- le dessin -----------------------------------------------------------------------

const item =
  "flex cursor-default select-none items-center gap-2 rounded px-2 py-1 text-[13px] outline-none data-[highlighted]:bg-white/[0.09] data-[disabled]:opacity-40"
const panel =
  "panel zy-scroll z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-[240px] overflow-y-auto p-1 shadow-[0_8px_32px_rgba(0,0,0,0.6)]"

function Entrees({ nodes, platform }: { nodes: MenuNode[]; platform: string }) {
  return (
    <>
      {nodes.map((node) => {
        const key = node.at.join(".")
        if (node.type === "separator") return <Menu.Separator key={key} className="my-1 h-px bg-white/[0.08]" />
        if (node.type === "submenu") {
          return (
            <Menu.Sub key={key}>
              <Menu.SubTrigger className={cn(item, "pl-[30px]")} disabled={!node.enabled || node.submenu.length === 0}>
                <span className="flex-1 truncate">{node.label}</span>
                <ChevronRight className="h-3.5 w-3.5 opacity-60" />
              </Menu.SubTrigger>
              <Menu.Portal>
                <Menu.SubContent data-zy-menubar-content className={panel} sideOffset={6} alignOffset={-5}>
                  <Entrees nodes={node.submenu} platform={platform} />
                </Menu.SubContent>
              </Menu.Portal>
            </Menu.Sub>
          )
        }
        return (
          <Menu.Item
            key={key}
            className={item}
            disabled={!node.enabled}
            title={node.sublabel || undefined}
            onSelect={() => {
              choisie = node
            }}
          >
            <Check className={cn("h-3.5 w-3.5 shrink-0", node.checked ? "opacity-90" : "opacity-0")} />
            <span className="shrink-0">{node.label}</span>
            {node.sublabel && <span className="min-w-0 truncate text-[12px] text-muted-foreground">{node.sublabel}</span>}
            <span className="min-w-6 flex-1" />
            {node.accelerator && (
              <span className="shrink-0 text-[12px] text-muted-foreground">{formatAccelerator(node.accelerator, platform)}</span>
            )}
          </Menu.Item>
        )
      })}
    </>
  )
}

function Titre({ node, mnemonics }: { node: MenuNode; mnemonics: boolean }) {
  if (!mnemonics) return <>{node.label}</>
  return (
    <>
      <span className="underline underline-offset-2">{node.label.charAt(0)}</span>
      {node.label.slice(1)}
    </>
  )
}

export function MenuBar() {
  const { menus, open, mnemonics } = useSyncExternalStore(subscribe, snapshot, snapshot)
  const platform = window.zyvro.platform

  // Le clavier sur les titres : ← et → de l'un à l'autre, une lettre ouvre son menu,
  // Échap rend le clavier. ↓, Entrée et Espace ouvrent : Radix s'en charge.
  const surTitres = (e: KeyboardEvent<HTMLElement>) => {
    if (state.open !== null) return
    const liste = titres()
    const i = liste.indexOf(document.activeElement as HTMLElement)
    if (i < 0) return
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault()
      liste[(i + (e.key === "ArrowRight" ? 1 : liste.length - 1)) % liste.length]?.focus()
    } else if (e.key === "Escape") {
      e.preventDefault()
      set({ mnemonics: false })
      rendreFocus()
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      const j = menus.findIndex((m) => lettre(m) === e.key.toLowerCase())
      if (j >= 0) {
        e.preventDefault()
        ouvrir(j)
      }
    }
  }

  // Dans un menu ouvert : ← et → passent au menu voisin. Pas depuis un sous-menu, où ←
  // le referme, ni sur une entrée qui en ouvre un, où → l'ouvre.
  const dansMenu = (index: number) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return
    const cible = e.target as HTMLElement
    if (!e.currentTarget.contains(cible)) return
    if (e.key === "ArrowRight" && cible.getAttribute("aria-haspopup") === "menu") return
    e.preventDefault()
    ouvrir((index + (e.key === "ArrowRight" ? 1 : menus.length - 1)) % menus.length)
  }

  return (
    <div className="flex h-full shrink-0 items-center">
      {/* Le logo, où Windows met l'icône de l'application. */}
      <img src={logo} alt="" draggable={false} className="mx-1.5 h-4 w-4 shrink-0" />
      <nav
        data-zy-menubar
        role="menubar"
        className="zy-nodrag flex items-center"
        onKeyDown={surTitres}
        onBlur={(e) => {
          // Tab hors de la barre : les lettres soulignées s'éteignent avec elle.
          if (state.open === null && !dansLaBarre(e.relatedTarget as Element | null)) set({ mnemonics: false })
        }}
      >
        {menus.map((node, index) => (
          <Menu.Root
            key={node.at.join(".")}
            modal={false}
            open={open === index}
            onOpenChange={(on) => {
              if (on) ouvrir(index)
              else if (state.open === index) fermer()
            }}
          >
            <Menu.Trigger
              data-zy-menu-title
              role="menuitem"
              className={cn(
                "flex h-7 items-center rounded-md px-2 text-[13px] text-foreground/80 outline-none",
                "hover:bg-white/[0.06] hover:text-foreground focus-visible:bg-white/[0.09] focus-visible:text-foreground",
                "data-[state=open]:bg-white/[0.09] data-[state=open]:text-foreground"
              )}
              onPointerEnter={() => {
                if (state.open !== null && state.open !== index) ouvrir(index)
              }}
            >
              <Titre node={node} mnemonics={mnemonics} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content
                data-zy-menubar-content
                align="start"
                sideOffset={4}
                className={panel}
                onKeyDown={dansMenu(index)}
                onCloseAutoFocus={(e) => {
                  e.preventDefault()
                  apresFermeture()
                }}
              >
                <Entrees nodes={node.submenu} platform={platform} />
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        ))}
      </nav>
    </div>
  )
}
