// La géométrie de la barre de titre, à un seul endroit.
//
// Sur macOS la barre de titre native est cachée (`titleBarStyle: "hidden"`) et les trois
// boutons — fermer, réduire, agrandir — flottent au-dessus de NOTRE barre. Trois
// nombres doivent donc s'accorder, et ils vivaient dans trois fichiers : la hauteur de la
// barre (une classe CSS), la position des boutons (le processus principal) et la place qu'on
// leur garde à gauche des onglets de projet (une autre classe CSS). Qu'un seul bouge et les
// boutons se retrouvent trop hauts, ou sous le premier onglet.
//
// Importé par les deux côtés, il n'importe rien. `scripts/check-window.mjs` vérifie que la
// barre du rendu s'y tient.

/** La hauteur de la barre de titre, en pixels (la classe `h-11`). */
export const TITLEBAR_HEIGHT = 44
/** Le diamètre d'un bouton de macOS. */
export const TRAFFIC_LIGHT_SIZE = 12
/** Ce que les trois boutons occupent : 3 × 12 px et 2 intervalles de 8 px. */
export const TRAFFIC_LIGHTS_WIDTH = 52
/** Où se place leur coin haut gauche : centrés dans la hauteur de la barre. */
export const TRAFFIC_LIGHTS = { x: 16, y: Math.round((TITLEBAR_HEIGHT - TRAFFIC_LIGHT_SIZE) / 2) } as const
/** La place gardée à gauche du premier onglet : les boutons, et de l'air après. */
export const TRAFFIC_LIGHTS_INSET = TRAFFIC_LIGHTS.x + TRAFFIC_LIGHTS_WIDTH + 18

/** La plus petite fenêtre qui garde la barre lisible : les boutons, un onglet, les commandes. */
export const MIN_WINDOW = { width: 900, height: 600 } as const

// ---- Windows ---------------------------------------------------------------------------
//
// Sous Windows la barre native est cachée aussi, et avec elle la barre de menus Win32 :
// les menus passent dans la nôtre, à gauche (panels/MenuBar). Les trois boutons, eux,
// restent ceux du système — `titleBarOverlay` les pose à DROITE, par-dessus notre barre,
// avec ce qui vient avec eux sous Windows 11 : Snap Layouts au survol d'Agrandir, le rouge
// de Fermer, les thèmes à contraste élevé. C'est ce que fait VS Code.
//
// Ils se dessinent sur une couleur qu'on leur donne, pas sur notre barre : elle doit être
// exactement son fond, sinon un rectangle d'une autre teinte se voit en haut à droite. Et
// ils font la hauteur de la barre moins sa bordure du bas, qui continue ainsi sous eux.
// `scripts/check-window.mjs` tient ces nombres avec la barre du rendu et le thème.

/** Le fond de la barre : `--background` (240 7% 5%), en hexadécimal. */
export const TITLEBAR_COLOR = "#0c0c0e"
/** Les symboles des trois boutons : le texte de la barre, un ton sous le blanc. */
export const TITLEBAR_SYMBOL_COLOR = "#d4d4d8"
/** La hauteur des trois boutons : la barre, sans sa bordure du bas. */
export const TITLEBAR_OVERLAY_HEIGHT = TITLEBAR_HEIGHT - 1

/**
 * Les boutons de Windows pour un zoom donné. La barre grandit avec le zoom de la page (ce
 * sont des pixels CSS) ; les boutons, posés par le système, se comptent en pixels de
 * l'écran et doivent la suivre. Le facteur est celui de Chromium : 1,2 ^ niveau.
 */
export function titleBarOverlay(zoomLevel = 0): { color: string; symbolColor: string; height: number } {
  return {
    color: TITLEBAR_COLOR,
    symbolColor: TITLEBAR_SYMBOL_COLOR,
    height: Math.round(TITLEBAR_OVERLAY_HEIGHT * Math.pow(1.2, zoomLevel)),
  }
}
