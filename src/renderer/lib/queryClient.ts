import { QueryClient } from "@tanstack/react-query"

// A module-level instance, as the project's doctrine requires: a QueryClient
// built inside a component is recreated on every render and silently empties
// its own cache. Keeping it here also lets code outside the React tree — the
// menu bridge, the router shims — read and invalidate the same cache.
//
// Retries are off. Every request is a loopback call to a daemon this process
// supervises, so a failure means something is actually wrong and should be
// visible now rather than after four backoffs.
//
// `networkMode: "always"` : par défaut, TanStack Query MET EN PAUSE toute
// requête tant que le système se dit hors ligne (`navigator.onLine`), et la
// relance au retour du réseau. Ici presque tout est local — le disque par
// IPC, le moteur sur 127.0.0.1 — et n'a aucun besoin d'Internet. Ouvert sans
// réseau, Studio montrait un explorateur vide (la liste des fichiers, git,
// les shells, la mémoire du projet étaient « en pause »), et tout réapparaissait
// d'un coup quand le Wi-Fi revenait (28/12/2026). Ce qui va vraiment sur
// Internet échoue alors normalement, et le dit, au lieu d'attendre en silence.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 2000, networkMode: "always" },
    mutations: { networkMode: "always" },
  },
})
