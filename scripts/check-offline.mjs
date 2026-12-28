// Studio sans réseau (28/12/2026).
//
// TanStack Query met en pause toute requête tant que `navigator.onLine` est
// faux. Presque tout ce que Studio demande est local (disque par IPC, moteur
// sur 127.0.0.1) : en mode « online » par défaut, l'explorateur restait vide
// hors ligne et tout réapparaissait au retour du Wi-Fi. Le client doit donc
// garder `networkMode: "always"`, pour les requêtes comme pour les mutations.
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const src = readFileSync(path.join(ROOT, "src/renderer/lib/queryClient.ts"), "utf8")
let failures = 0
const check = (name, ok) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`)
  if (!ok) failures++
}
check("les requêtes tournent hors ligne", /queries:\s*\{[^}]*networkMode:\s*"always"/.test(src))
check("les mutations tournent hors ligne", /mutations:\s*\{[^}]*networkMode:\s*"always"/.test(src))
if (failures) process.exit(1)
console.log("\nhors ligne : tout passe")
