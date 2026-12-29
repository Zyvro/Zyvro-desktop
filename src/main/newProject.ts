import { promises as fsp } from "node:fs"
import path from "node:path"
import { projectFolderName } from "../shared/homeassistant"
import { init } from "./git"

// Créer le dossier d'un projet demandé par Home Assistant (`create_project`).
//
// À part de main/homeassistant, sans Electron : ce qui touche au disque se
// vérifie ainsi sur de vrais dossiers (scripts/check-ha-new-projects.mjs).
//
// Jusqu'ici l'assistant n'atteignait que les projets ouverts ou récents. Créer
// est le premier geste qui écrit un dossier à sa demande : il n'est possible
// que dans celui que la personne a choisi sur le Mac, un seul niveau dessous,
// et il n'écrit rien d'autre que ce dossier (et son dépôt git).

const CHOOSE = "Ask the user to choose one."

/** Le dossier configuré s'il existe encore, sinon null. */
export async function usableFolder(folder: string | null): Promise<string | null> {
  if (!folder) return null
  const info = await fsp.stat(folder).catch(() => null)
  return info?.isDirectory() ? folder : null
}

export async function createProjectFolder(input: {
  folder: string | null
  name: string
  git: boolean
  /** Les chemins des projets ouverts et récents, pour dire quoi faire d'un nom pris. */
  known: string[]
}): Promise<{ path: string; name: string; git: boolean }> {
  if (!input.folder) throw new Error(`No folder for new projects is set in Zyvro Studio (Settings › Home Assistant). ${CHOOSE}`)
  if (!(await usableFolder(input.folder))) {
    throw new Error(`The folder for new projects set in Zyvro Studio no longer exists (${input.folder}). Ask the user to choose another one (Settings › Home Assistant).`)
  }
  const name = projectFolderName(input.name)
  if (!name) throw new Error("That project name leaves no usable folder name. Give a plain name, without slashes or leading dots.")

  const parent = await fsp.realpath(input.folder)
  const target = path.join(parent, name)
  // lstat, pas stat : un lien symbolique cassé occupe le nom lui aussi.
  if (await fsp.lstat(target).catch(() => null)) throw await taken(target, name, input.known)
  try {
    // Jamais récursif : le parent existe, et on ne crée que ce niveau.
    await fsp.mkdir(target)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw await taken(target, name, input.known)
    throw new Error(`Could not create ${target}: ${(err as Error).message}`)
  }
  // Ce qui a été créé est-il bien là où on le croit ? Un lien glissé entre
  // les deux appels enverrait l'agent travailler hors du dossier choisi.
  const real = await fsp.realpath(target)
  if (path.dirname(real) !== parent) {
    // rmdir ne retire qu'un dossier vide : rien d'existant ne peut partir.
    await fsp.rmdir(target).catch(() => {})
    throw new Error(`Refused: ${target} does not resolve inside the folder for new projects.`)
  }

  let git = false
  if (input.git) {
    // Sans git (ou git en échec), le projet existe quand même : la réponse le
    // dit par `git: false` plutôt que d'annuler la création.
    git = await init(real).then(
      () => true,
      () => false
    )
  }
  return { path: real, name, git }
}

/** Le refus d'un nom déjà pris, avec la suite quand c'est un projet connu. */
async function taken(target: string, name: string, known: string[]): Promise<Error> {
  const same = async (p: string): Promise<string> => fsp.realpath(p).catch(() => p)
  const wanted = await same(target)
  for (const project of known) {
    if ((await same(project)) === wanted) {
      return new Error(`"${name}" already exists and is a known project: use open_project with "${project}" instead.`)
    }
  }
  return new Error(`"${name}" already exists (${target}). Pick another name, or ask the user to open that folder in Zyvro Studio.`)
}
