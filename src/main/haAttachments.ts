// Les fichiers joints envoyés par Home Assistant, rangés dans le projet de la
// session. Sans Electron, pour que scripts/check-ha-attachments.mjs l'exécute
// sur de vrais dossiers. Le pourquoi est dans src/shared/homeassistant.ts
// (« les fichiers joints »).

import { randomUUID } from "node:crypto"
import { promises as fsp } from "node:fs"
import path from "node:path"
import { ATTACHMENTS_DIR, attachmentsFolder, type HaAttachment } from "../shared/homeassistant"

/**
 * Ranger les fichiers envoyés par Home Assistant dans le projet, et rendre
 * leurs chemins relatifs au projet. Le dossier `.zyvro/attachments` reçoit un
 * `.gitignore` qui ignore tout : un fichier envoyé depuis le téléphone n'a rien
 * à faire dans le prochain commit de l'agent.
 *
 * Les noms ont été nettoyés par `parseAttachments` (un seul segment, pas de
 * `..`) ; on vérifie quand même que chaque chemin final reste dans le dossier
 * de l'envoi, après résolution des liens symboliques du projet.
 */
export async function saveAttachments(project: string, files: HaAttachment[], now = new Date()): Promise<string[]> {
  if (files.length === 0) return []
  const root = await fsp.realpath(project)
  const base = path.join(root, ATTACHMENTS_DIR)
  await fsp.mkdir(base, { recursive: true })
  const realBase = await fsp.realpath(base)
  if (!realBase.startsWith(root + path.sep)) throw new Error("The project's .zyvro/attachments folder points outside the project.")
  const ignore = path.join(realBase, ".gitignore")
  await fsp.writeFile(ignore, "*\n", { flag: "wx" }).catch(() => {})
  const rel = attachmentsFolder(now, randomUUID())
  const dir = path.join(root, rel)
  await fsp.mkdir(dir)
  const saved: string[] = []
  for (const file of files) {
    const target = path.join(dir, file.name)
    if (path.dirname(target) !== dir) throw new Error(`Bad attachment name: ${file.name}`)
    await fsp.writeFile(target, Buffer.from(file.data, "base64"), { flag: "wx", mode: 0o600 })
    saved.push(`${rel}/${file.name}`)
  }
  return saved
}

