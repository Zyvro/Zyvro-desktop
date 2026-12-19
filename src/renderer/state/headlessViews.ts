import { useSyncExternalStore } from "react"

// Les vues de navigateur sans tête, telles que le processus principal les tient.
//
// Elles n'ont ni onglet ni fenêtre : le seul endroit où la personne les voit,
// c'est la barre latérale. L'état vient donc du principal, qui le pousse à
// chaque changement (une vue ouverte ou fermée, un titre, une adresse) : un
// magasin de module lu par useSyncExternalStore, abonné au premier lecteur —
// pas d'effet, même motif que Settings › Home Assistant.

export type HeadlessView = { view: string; title: string; url: string }

const none: HeadlessView[] = []
let current: HeadlessView[] = none
const listeners = new Set<() => void>()
let wired = false

function emit(next: HeadlessView[]): void {
  current = next.length === 0 ? none : next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!wired) {
    wired = true
    window.zyvro.browser.onHeadless(emit)
    void window.zyvro.browser.headless().then(emit)
  }
  return () => {
    listeners.delete(listener)
  }
}

const getViews = (): HeadlessView[] => current

export function useHeadlessViews(): HeadlessView[] {
  return useSyncExternalStore(subscribe, getViews)
}
