// Home Assistant (shared/homeassistant) : ce qui casse en silence.
//
// 1. **Un état faux.** Un agent annoncé « idle » alors qu'il travaille, et
//    l'automatisation « préviens-moi quand Claude a fini » sonne au milieu du
//    tour. L'état se lit dans le journal du harnais : on le vérifie sur des
//    lignes réelles de claude et de codex.
// 2. **Une touche glissée dans une consigne.** Le texte venu de Home Assistant
//    part dans le pty d'un agent : un Échap l'interromprait, une fin de
//    collage ferait taper la suite. Rien en dessous de l'espace ne passe, sauf
//    les sauts de ligne et les tabulations.
// 3. **Le code OAuth pris à n'importe qui.** Seule notre adresse de retour,
//    avec le `state` envoyé, rend un code.
//
//     node scripts/check-homeassistant.mjs
import { build } from "esbuild"
import { mkdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

const ROOT = path.resolve(import.meta.dirname, "..")
const dir = path.join(ROOT, "node_modules", ".zyvro-homeassistant-check")
mkdirSync(dir, { recursive: true })
await build({
  entryPoints: [path.join(ROOT, "src/shared/homeassistant.ts")],
  outfile: path.join(dir, "h.cjs"),
  bundle: true,
  format: "cjs",
  platform: "node",
  logLevel: "silent",
})
const h = createRequire(import.meta.url)(path.join(dir, "h.cjs"))

let failures = 0
const eq = (name, got, want) => {
  const a = JSON.stringify(got)
  const b = JSON.stringify(want)
  if (a !== b) {
    failures++
    console.error(`✗ ${name}\n    got  ${a}\n    want ${b}`)
  } else console.log(`✓ ${name}`)
}
const lines = (...objs) => objs.map((o) => JSON.stringify(o)).join("\n")

// ---- adresses ----
eq("une adresse nue devient http", h.haBase("192.168.1.95:8123"), "http://192.168.1.95:8123")
eq(
  "la page de connexion de Nabu Casa rend son origine",
  h.haBase("https://abc.ui.nabu.casa/auth/authorize?response_type=code&client_id=x"),
  "https://abc.ui.nabu.casa"
)
eq("ftp refusé", h.haBase("ftp://x"), null)
eq("un mot de passe dans l'adresse est refusé", h.haBase("http://a:b@host"), null)
eq("websocket local", h.haWebsocket("http://192.168.1.95:8123"), "ws://192.168.1.95:8123/api/websocket")
eq("websocket Nabu Casa", h.haWebsocket("https://abc.ui.nabu.casa"), "wss://abc.ui.nabu.casa/api/websocket")
const auth = new URL(h.haAuthorizeUrl("https://abc.ui.nabu.casa", "s1"))
eq("authorize : client et retour sur le même hôte", [new URL(auth.searchParams.get("client_id")).host, new URL(auth.searchParams.get("redirect_uri")).host], ["zyv.ro", "zyv.ro"])

// ---- retour OAuth ----
eq("le code revient", h.haCallbackCode(`${h.HA_REDIRECT_URI}?code=abcdef123456&state=s1`, "s1"), "abcdef123456")
eq("mauvais state : rien", h.haCallbackCode(`${h.HA_REDIRECT_URI}?code=abcdef123456&state=s2`, "s1"), null)
eq("autre chemin : rien", h.haCallbackCode(`${h.HA_REDIRECT_URI}x?code=abcdef123456&state=s1`, "s1"), null)
eq("autre hôte : rien", h.haCallbackCode(`https://evil.example/studio/homeassistant/callback?code=abcdef123456&state=s1`, "s1"), null)

// ---- état d'après le journal de claude ----
const user = (text) => ({ type: "user", message: { role: "user", content: text } })
const toolResult = { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } }
const assistant = (stop, text = "") => ({ type: "assistant", message: { role: "assistant", stop_reason: stop, content: text ? [{ type: "text", text }] : [{ type: "tool_use", name: "Bash", input: {} }] } })
eq("claude : une demande en cours", h.transcriptPhase("claude", lines(user("fais les tests"))), "working")
eq("claude : arrêté sur un appel d'outil", h.transcriptPhase("claude", lines(user("x"), assistant("tool_use"))), "tool")
eq("claude : résultat d'outil", h.transcriptPhase("claude", lines(user("x"), assistant("tool_use"), toolResult)), "working")
eq("claude : fin de tour", h.transcriptPhase("claude", lines(user("x"), assistant("tool_use"), toolResult, assistant("end_turn", "Fini."))), "idle")
eq(
  "claude : turn_duration après la fin",
  h.transcriptPhase("claude", lines(user("x"), assistant("end_turn", "ok"), { type: "system", subtype: "turn_duration" }, { type: "last-prompt" })),
  "idle"
)
eq("claude : interrompu (Échap)", h.transcriptPhase("claude", lines(user("x"), assistant("tool_use"), user("[Request interrupted by user]"))), "idle")
eq("claude : une commande locale ne lance pas de tour", h.transcriptPhase("claude", lines(assistant("end_turn", "ok"), user("<command-name>/clear</command-name>"))), "idle")
eq(
  "**claude : une notification de tâche de fond après la fin ne relance pas le tour**",
  h.transcriptPhase("claude", lines(user("x"), assistant("end_turn", "ok"), { type: "system", subtype: "turn_duration" }, user("<task-notification>\n<task-id>b1</task-id>"))),
  "idle"
)
eq("claude : ni un rappel système", h.transcriptPhase("claude", lines(assistant("end_turn", "ok"), user("<system-reminder>x</system-reminder>"))), "idle")
eq("claude : une vraie demande, si", h.transcriptPhase("claude", lines(assistant("end_turn", "ok"), user("relance les tests"))), "working")

// Compaction : le résumé a la forme d'une demande et n'en est pas une (Rattle,
// 20/12 : « au travail » des heures après la fin).
eq(
  "claude : le résumé d'une compaction ne relance pas de tour",
  h.transcriptPhase("claude", lines(user("x"), assistant("end_turn", "ok"), { type: "system", subtype: "turn_duration" }, { type: "system", subtype: "compact_boundary" }, { type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation" } })),
  "idle"
)

// Tâches de fond : tour fini, sous-agents encore lancés = au travail.
{
  const T = "2026-12-20T13:55:00.000Z"
  const now = Date.parse("2026-12-20T14:00:00.000Z")
  const launched = (r) => ({ type: "user", timestamp: T, message: { role: "user", content: [{ type: "tool_result", content: "ok" }] }, toolUseResult: r })
  const notified = (id, status = "completed") => user(`<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>`)
  const agent = launched({ isAsync: true, status: "async_launched", agentId: "a1" })
  const bash = launched({ backgroundTaskId: "b1" })
  const flow = launched({ status: "async_launched", taskId: "w1", taskType: "local_workflow" })
  eq("fond : un sous-agent lancé compte", h.pendingBackground("claude", lines(agent), now), 1)
  eq("fond : commande + workflow + sous-agent", h.pendingBackground("claude", lines(agent, bash, flow), now), 3)
  eq("fond : la notification le retire, quel que soit son statut", h.pendingBackground("claude", lines(agent, bash, notified("a1"), notified("b1", "failed")), now), 0)
  eq("fond : un sous-agent relancé par message recompte", h.pendingBackground("claude", lines(agent, notified("a1"), launched({ resumedAgentId: "a1" })), now), 1)
  eq("fond : un résultat terminé (pas async) ne compte pas", h.pendingBackground("claude", lines(launched({ status: "completed", agentId: "a2" })), now), 0)
  eq("fond : trop vieux, oublié", h.pendingBackground("claude", lines(agent), now + h.BACKGROUND_MAX_MS), 0)
  eq("fond : codex n'en a pas", h.pendingBackground("codex", lines(agent), now), 0)
  eq("état : tour fini mais fond en cours = au travail", h.agentState({ kind: "claude", phase: "idle", hasTranscript: true, quietMs: 60000, background: 2 }), "working")
  eq("état : tour fini, rien en fond = au repos", h.agentState({ kind: "claude", phase: "idle", hasTranscript: true, quietMs: 60000, background: 0 }), "idle")
}
eq("claude : une sous-tâche ne compte pas", h.transcriptPhase("claude", lines(assistant("end_turn", "ok"), { ...user("x"), isSidechain: true })), "idle")
eq("claude : rien de lisible", h.transcriptPhase("claude", "pas du json\n"), null)

// ---- codex ----
const ev = (type) => ({ type: "event_msg", payload: { type } })
eq("codex : tour en cours", h.transcriptPhase("codex", lines(ev("task_started"), ev("token_count"))), "working")
eq("codex : tour fini", h.transcriptPhase("codex", lines(ev("task_started"), ev("task_complete"))), "idle")
const item = (type) => ({ type: "response_item", payload: { type } })
eq("codex : arrêté sur un appel d'outil", h.transcriptPhase("codex", lines(ev("task_started"), item("function_call"))), "tool")
eq("codex : la sortie revenue, il continue", h.transcriptPhase("codex", lines(ev("task_started"), item("custom_tool_call"), item("custom_tool_call_output"))), "working")
eq("codex : tour interrompu", h.transcriptPhase("codex", lines(ev("task_started"), ev("turn_aborted"))), "idle")

// ---- état annoncé ----
const st = (kind, phase, quietMs, hasTranscript = true) => h.agentState({ kind, phase, hasTranscript, quietMs })
eq("travaille et l'écran bouge : working", st("claude", "working", 500), "working")
eq("arrêté sur un outil, écran figé : waiting", st("claude", "tool", h.WAITING_QUIET_MS + 1), "waiting")
eq("arrêté sur un outil qui tourne encore : working", st("claude", "tool", 500), "working")
eq("**un tour en cours, écran calme, n'est pas une attente**", st("claude", "working", 60_000), "working")
eq("fini : idle même figé", st("claude", "idle", 60_000), "idle")
eq("pas encore de journal : idle", st("claude", null, 0, false), "idle")
eq("harnais illisible : unknown", st("qwen", "working", 0), "unknown")

// ---- derniers messages ----
const turns = [
  { role: "user", text: "premier" },
  { role: "assistant", text: "réponse 1" },
  { role: "user", text: "second" },
  { role: "tool", text: "Bash ls" },
  { role: "assistant", text: "réponse 2" },
]
eq("dernier échange", h.lastExchange(turns), { user: "second", assistant: "réponse 2" })
eq(
  "recentTurns remonte au n-ième message de la personne",
  h.recentTurns("claude", lines(user("a"), assistant("end_turn", "A"), user("b"), assistant("end_turn", "B")), 1).map((t) => t.text),
  ["b", "B"]
)
{
  const long = "x".repeat(4000)
  const raw = lines(user("q"), assistant("end_turn", long))
  eq("recentTurns : 1 500 caractères par défaut (pour l'assistant)", h.recentTurns("claude", raw, 1)[1].text.length, 1500)
  eq("recentTurns : le message entier quand on le demande (panneau)", h.recentTurns("claude", raw, 1, 20000)[1].text, long)
  eq("recentTurns : plafond", h.recentTurns("claude", lines(user("q"), assistant("end_turn", "y".repeat(60000))), 1, 1e9)[1].text.length, h.READ_MAX_CHARS)
}
eq("read sans max_chars : la longueur d'avant", h.parseCommand({ command: "read", cmd_id: "r", args: { session_id: "s-1", turns: 2 } }), {
  command: "read",
  cmd_id: "r",
  args: { session_id: "s-1", turns: 2, max_chars: 1500 },
})
eq("read : max_chars borné", h.parseCommand({ command: "read", cmd_id: "r", args: { session_id: "s-1", max_chars: 1e12 } }).args.max_chars, h.READ_MAX_CHARS)
eq("read : max_chars qui n'est pas un nombre ignoré", h.parseCommand({ command: "read", cmd_id: "r", args: { session_id: "s-1", max_chars: "9999" } }).args.max_chars, 1500)

// ---- consignes ----
eq("Échap, Ctrl-C et fin de collage retirés", h.cleanPrompt("lance\x1b[201~ les\x03 tests\x7f"), "lance[201~ les tests")
eq("sauts de ligne gardés, CR normalisés", h.cleanPrompt("a\r\nb\tc"), "a\nb\tc")
eq("contrôles C1 retirés", h.cleanPrompt("a\u009bb"), "ab")
eq("bornée", h.cleanPrompt("x".repeat(h.MAX_PROMPT + 50)).length, h.MAX_PROMPT)
eq("commande prompt valide", h.parseCommand({ command: "prompt", cmd_id: "abc", args: { session_id: "s-1", text: " go " } }), {
  command: "prompt",
  cmd_id: "abc",
  args: { session_id: "s-1", text: "go", files: [] },
})
eq("prompt vide refusé", h.parseCommand({ command: "prompt", cmd_id: "abc", args: { session_id: "s-1", text: "\x1b\x03" } }), null)
eq("session invalide refusée", h.parseCommand({ command: "stop", cmd_id: "abc", args: { session_id: "../x" } }), null)
eq("commande inconnue refusée", h.parseCommand({ command: "exec", cmd_id: "abc", args: { session_id: "s" } }), null)
// ---- projets et nouvelles sessions ----
const P = [
  { path: "/Users/j/project/Zyvro", name: "Zyvro" },
  { path: "/Users/j/project/golf", name: "golf" },
  { path: "/Users/j/project/golf-assets", name: "golf-assets" },
  { path: "/Users/j/old/Zyvro", name: "Zyvro" },
]
eq("projet par chemin exact", h.matchProject("/Users/j/old/Zyvro", P), { project: P[3] })
eq("projet par nom exact, même s'il en contient un autre", h.matchProject("golf", P), { project: P[1] })
eq("projet par nom, casse ignorée", h.matchProject("GOLF-ASSETS", P), { project: P[2] })
eq("deux projets du même nom : on demande lequel", "error" in h.matchProject("zyvro", P), true)
eq("**un chemin inconnu n'est jamais ouvert**", "error" in h.matchProject("/etc", P), true)
eq(
  "start_session validé",
  h.parseCommand({ command: "start_session", cmd_id: "c1", args: { project: "golf", harness: "Codex", prompt: "go\x1b", name: "a\nb" } }),
  { command: "start_session", cmd_id: "c1", args: { project: "golf", harness: "codex", model: null, prompt: "go", name: "a b", files: [] } }
)
eq("start_session : harnais inconnu refusé", h.parseCommand({ command: "start_session", cmd_id: "c1", args: { project: "golf", harness: "bash" } }), null)
eq("start_session : modèle douteux ignoré", h.parseCommand({ command: "start_session", cmd_id: "c1", args: { project: "golf", model: "x; rm" } }).args.model, null)
eq("open_project sans projet refusé", h.parseCommand({ command: "open_project", cmd_id: "c1", args: {} }), null)
eq("projects sans argument", h.parseCommand({ command: "projects", cmd_id: "c1" }), { command: "projects", cmd_id: "c1", args: {} })
eq("resume_session : id douteux refusé", h.parseCommand({ command: "resume_session", cmd_id: "c1", args: { session_id: "../x" } }), null)

// ---- le navigateur : `browser` ----
// Ce qui vient d'un assistant vocal est relu strictement : un champ de mauvais
// type refuse tout (un clic exécuté à moitié est pire qu'un refus), les nombres
// sont finis et bornés, et `eval` n'existe pas.
{
  const b = (args) => h.parseCommand({ command: "browser", cmd_id: "c1", args })
  // L'ordre des clés ne dit rien : on compare à clés triées.
  const sorted = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sorted(o[k])])) : o)
  const ok = (name, args, want) => eq(name, sorted(b(args)), sorted({ command: "browser", cmd_id: "c1", args: want }))
  const no = (name, args) => eq(name, b(args), null)

  ok("browser list", { action: "list" }, { action: "list" })
  ok("browser open sans tête", { action: "open", url: "https://example.com", headless: true }, { action: "open", url: "https://example.com", headless: true })
  ok("browser open « new »", { action: "open", view: "new" }, { action: "open", view: "new" })
  no("« new » n'est une vue que pour open", { action: "snapshot", view: "new" })
  no("vue mal formée", { action: "snapshot", view: "browser:../x" })
  ok("vue sans tête", { action: "snapshot", view: "headless:2", match: "panier" }, { action: "snapshot", view: "headless:2", match: "panier" })
  no("action inconnue", { action: "eval", text: "alert(1)" })
  no("eval n'existe pas", { action: "eval", expression: "document.cookie" })
  no("action absente", {})
  ok("navigate par adresse", { action: "navigate", url: "http://localhost:3000" }, { action: "navigate", url: "http://localhost:3000" })
  ok("navigate par historique", { action: "navigate", go: "back" }, { action: "navigate", go: "back" })
  no("navigate sans rien", { action: "navigate" })
  no("go inconnu", { action: "navigate", go: "sideways" })
  no("focus demande une vue", { action: "focus" })
  no("close demande une vue", { action: "close" })
  ok("close d'une vue", { action: "close", view: "headless:1" }, { action: "close", view: "headless:1" })
  no("click demande une référence", { action: "click" })
  no("référence douteuse", { action: "click", ref: "e1; alert(1)" })
  ok("click", { action: "click", ref: "e12" }, { action: "click", ref: "e12" })
  ok("type", { action: "type", ref: "e3", text: "bonjour", submit: true }, { action: "type", ref: "e3", text: "bonjour", submit: true })
  eq("type : le saut de ligne n'est pas Entrée", b({ action: "type", ref: "e3", text: "a\nb\x1b" }).args.text, "a b ")
  no("type : submit doit être un booléen", { action: "type", ref: "e3", text: "x", submit: "yes" })
  no("type : texte démesuré", { action: "type", ref: "e3", text: "x".repeat(5000) })
  ok("key avec modificateurs", { action: "key", key: "a", modifiers: ["Control", "shift"] }, { action: "key", key: "a", modifiers: ["control", "shift"] })
  no("modificateur inventé", { action: "key", key: "a", modifiers: ["hyper"] })
  no("key vide", { action: "key", key: "" })
  no("key avec contrôle", { action: "key", key: "\x1b" })
  ok("scroll par pixels", { action: "scroll", dy: 400 }, { action: "scroll", dy: 400 })
  ok("scroll vers un élément", { action: "scroll", ref: "e9" }, { action: "scroll", ref: "e9" })
  no("scroll sans rien", { action: "scroll" })
  no("scroll : NaN refusé", { action: "scroll", dy: NaN })
  no("scroll : Infinity refusé", { action: "scroll", dy: Infinity })
  no("scroll : une chaîne n'est pas un nombre", { action: "scroll", dy: "400" })
  eq("scroll : borné", b({ action: "scroll", dy: 9e9 }).args.dy, 20000)
  ok("mouse click", { action: "mouse", op: "click", x: 10.4, y: 20 }, { action: "mouse", op: "click", x: 10.4, y: 20 })
  no("mouse : op inconnue", { action: "mouse", op: "teleport", x: 1, y: 1 })
  no("mouse : sans coordonnées", { action: "mouse", op: "click" })
  no("mouse : x négatif ramené à 0 mais y absent", { action: "mouse", op: "click", x: -5 })
  eq("mouse : coordonnée négative ramenée à 0", b({ action: "mouse", op: "move", x: -5, y: 1 }).args.x, 0)
  eq("mouse : coordonnée démesurée bornée", b({ action: "mouse", op: "move", x: 1e12, y: 1 }).args.x, 20000)
  no("drag sans arrivée", { action: "mouse", op: "drag", x: 1, y: 1 })
  ok("drag", { action: "mouse", op: "drag", x: 1, y: 2, to_x: 30, to_y: 40 }, { action: "mouse", op: "drag", x: 1, y: 2, to_x: 30, to_y: 40 })
  no("wheel sans delta", { action: "mouse", op: "wheel", x: 1, y: 1 })
  ok("wheel", { action: "mouse", op: "wheel", x: 1, y: 1, dy: 300 }, { action: "mouse", op: "wheel", x: 1, y: 1, dy: 300 })
  ok("screenshot", { action: "screenshot", max_width: 640 }, { action: "screenshot", max_width: 640 })
  eq("screenshot : largeur bornée", b({ action: "screenshot", max_width: 99999 }).args.max_width, 2048)
  no("screenshot : largeur non numérique", { action: "screenshot", max_width: "large" })
  ok("projet nommé", { action: "list", project: "golf" }, { action: "list", project: "golf" })
  no("projet de mauvais type", { action: "list", project: 12 })
  ok("logs", { action: "logs", view: "browser:3" }, { action: "logs", view: "browser:3" })
  eq("browser : cmd_id douteux refusé", h.parseCommand({ command: "browser", cmd_id: "../x", args: { action: "list" } }), null)
}

eq("browser screenshot : grid accepté", h.parseCommand({ command: "browser", cmd_id: "c", args: { action: "screenshot", grid: true } })?.args.grid, true)
eq("browser mouse : image_width accepté et arrondi", h.parseCommand({ command: "browser", cmd_id: "c", args: { action: "mouse", op: "click", x: 1, y: 2, image_width: 1350.4 } })?.args.image_width, 1350)
eq("browser mouse : image_width mal typé refusé", h.parseCommand({ command: "browser", cmd_id: "c", args: { action: "mouse", op: "click", x: 1, y: 2, image_width: "1350" } }), null)

eq("délais de reprise croissants et bornés", [0, 1, 2, 3, 4, 9].map(h.retryDelay), [3000, 5000, 10000, 30000, 60000, 60000])

// ---- la fenêtre de connexion ----
// En enfant de Studio, sa fermeture laissait Studio noir (macOS, plein écran).
{
  const main = readFileSync(path.join(ROOT, "src/main/homeassistant.ts"), "utf8")
  const fenetre = main.slice(main.indexOf("const win = new BrowserWindow("), main.indexOf("const watch = "))
  eq("la fenêtre de connexion n'est pas un enfant de Studio", /\bparent:/.test(fenetre), false)
  eq("ni fermée pendant la navigation qui la prévient", /win\.close\(\)/.test(fenetre), false)
  eq("Studio est redessiné en reprenant la main", /opener\.webContents\.invalidate\(\)/.test(fenetre), true)
}

// ---- la connexion par mot de passe enregistré ----
// `login` ne prend qu'un identifiant : jamais un mot de passe venu de Home
// Assistant, et `submit` reste un booléen.
eq("login sans argument", h.parseBrowserArgs({ action: "login" }), { action: "login" })
eq("login avec un compte", h.parseBrowserArgs({ action: "login", username: "me@x.fr", submit: false, view: "headless:2" }), { action: "login", username: "me@x.fr", view: "headless:2", submit: false })
eq("login : un mot de passe passé n'est pas gardé", Object.keys(h.parseBrowserArgs({ action: "login", password: "x" }) ?? {}), ["action"])
eq("login : identifiant non texte refusé", h.parseBrowserArgs({ action: "login", username: 3 }), null)

if (failures) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log("\nHome Assistant: all checks passed")
