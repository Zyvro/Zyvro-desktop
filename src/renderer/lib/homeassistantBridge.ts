import { askAgent } from "~/state/openRequests"
import { launcherSpec } from "~/state/launcher"
import { getSettings } from "~/state/settings"
import { useWorkspace } from "~/state/workspace"
import type { HaOpenRequest } from "../../shared/homeassistant"
import { openProject } from "./project"

// Ce que Home Assistant demande à cette fenêtre (main/homeassistant, par ipc.ts) :
// ouvrir un projet, y lancer un agent, ou en reprendre un. On passe par les
// mêmes chemins qu'un clic — File › Open Recent, le lanceur du panneau Shell —
// pour que ce qui s'ouvre soit exactement ce qu'on aurait ouvert soi-même :
// le moteur du projet, l'onglet, la permission choisie dans la barre de droite.
//
// La permission n'est jamais celle de Home Assistant : c'est celle du lanceur,
// réglée sur le Mac. Un assistant vocal ne peut pas lancer un agent en YOLO si
// la personne ne l'a pas choisi.

window.zyvro.homeAssistant.onOpen((request) => {
  void handle(request)
})

async function handle(request: HaOpenRequest): Promise<void> {
  try {
    const opened = await openProject(request.project)
    if (!opened) throw new Error(useWorkspace.getState().openError || `Could not open ${request.project}.`)
    if (request.what === "session") {
      const base = launcherSpec(request.prompt)
      const kind = request.harness ?? base.kind
      const same = kind === base.kind
      useWorkspace.getState().setPanel("terminal", true)
      askAgent({
        ...base,
        kind,
        model: request.model ?? (same ? base.model : (getSettings().agent.defaultModels[kind] ?? null)),
        effort: same ? base.effort : null,
        profileId: same ? base.profileId : null,
        name: request.name,
        prompt: request.prompt,
        // Personne devant l'écran pour valider : la tâche part d'elle-même,
        // comme pour la file de tâches.
        submit: request.prompt !== "",
      })
    } else if (request.what === "resume") {
      useWorkspace.getState().setPanel("terminal", true)
      askAgent({ ...launcherSpec(""), kind: request.harness, resume: request.record })
    }
    await window.zyvro.homeAssistant.opened(request.id, null)
  } catch (err) {
    await window.zyvro.homeAssistant.opened(request.id, err instanceof Error ? err.message : String(err))
  }
}
