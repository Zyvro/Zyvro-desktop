Zyvro Studio is a desktop workspace for Zyvro workflows: a file tree, an editor,
a terminal, source control, and an agent panel, with the graph editor opening in
a tab beside the code it acts on.

**This is an alpha.** It is built from three public repositories, and the
parts that touch a store are new. The macOS app is signed and notarized; the
Windows installer is not signed yet. Read the warning below before the first
launch on Windows.

## Why it exists

A ChatGPT or Claude subscription is not an API credential, and no hosted server
can use one. But the `claude` and `codex` command line tools on your own machine
are already signed in, so Zyvro Studio runs them as text providers. Your
subscription drives a workflow, and no credential ever reaches Zyvro.

Everything runs locally. Workflows live as files under `.zyvro/` in the folder
you open, so they version alongside your code. The only traffic that leaves your
machine is the model call itself, and it goes straight to the provider.

## First launch

**macOS.** Take the `.dmg` for your machine — `arm64` for Apple Silicon, the
other for Intel — open it and drag the app to Applications. A `.zip` of the same
build is there too, for anyone who would rather not mount an image.

alpha.2 shipped without a `.dmg` at all, on a note in the build workflow saying
`hdiutil` failed on the build machines. It does not; the run that note came from
had already failed for an unrelated reason, and the last error in the log was
read as the cause. The `.dmg` is back.

Since alpha.78 the app is signed with a Developer ID and notarized by Apple: it
opens like any other downloaded app. Coming from alpha.76 or older, grant the
screen-recording and accessibility permissions once more after updating (see
alpha.77 below); later updates keep them.

**Windows.** The installer is not signed, so SmartScreen shows "Windows
protected your PC". Choose **More info**, then **Run anyway**.

That warning is accurate: Windows cannot tell you this installer came from us
rather than from someone who intercepted it. Every file's SHA-256 is at the
bottom of this page, and checking it is the only verification available there
until the Windows certificate is in place.

```sh
shasum -a 256 ~/Downloads/Zyvro*        # macOS
certutil -hashfile Zyvro*.exe SHA256    # Windows
```

## New in alpha.114

**Whole messages in Home Assistant's Zyvro panel.** The panel showed an agent's
answers cut short. It now reads the open conversation with full messages, up
to 50,000 characters each. The assistant still gets the short version, which
keeps its context small.

## New in alpha.113

**Files from Home Assistant reach the agent.** An instruction sent from Home
Assistant can now carry files (up to 10, 20 MB each). Studio saves them in the
session's project under `.zyvro/attachments/` (ignored by git) and gives the
agent their paths.

**Home Assistant can create projects, in a folder you choose.** Settings ›
Home Assistant › New projects: pick a folder, and the assistant can create a new
project inside it (git init included), open it and start an agent on it.
Nothing outside that folder; off until you choose one.

## New in alpha.112

**Your files show up without Internet.** Opened offline, Studio showed an empty
file explorer (and no git status or agent shells) until the Wi-Fi came back,
when everything appeared at once. Studio was waiting for a network it does not
need: reading your project is local. It now works the same online or offline.

## New in alpha.111

**Home Assistant reconnects after it restarts.** When Home Assistant restarts,
its connection opens a few seconds before the Zyvro integration is loaded.
Studio took that moment for "the integration is not installed" and stopped
trying, so it stayed disconnected until you noticed. It now keeps retrying, and
connects as soon as the integration is there.

## New in alpha.110

**Sites stay signed in after you close their tab.** Some sites, Discord among
them, only save your sign-in when the page is left. Closing a Browser tab,
switching or closing a project, closing the window or quitting Studio destroyed
the page without letting it do that, so Discord asked you to sign in again
every time. Each page now leaves properly before it goes away.

## New in alpha.109

**Import passwords from a CSV export, on macOS and Windows.** Settings ›
Browser › "Passwords from a file" reads the export of Chrome's Password
Manager (Settings › Export passwords), and those of Edge, Brave, Firefox,
Safari or Bitwarden. It is optional on macOS and the only way on Windows,
where Chrome locks its own files. The passwords are kept encrypted (Keychain
on macOS, your Windows session on Windows) for agents to sign in with, on the
site each belongs to, without ever seeing them. Studio then offers to move the
file, which holds every password in clear, to the Trash.

## New in alpha.108

**Agents can sign in without seeing your passwords.** In Settings › Browser,
tick "Passwords too" when importing a Chrome profile: Studio keeps them
encrypted in the Keychain. When a site asks to sign in, an agent (in Studio,
or MiMo from Home Assistant) asks Studio to log in; Studio finds the fields
and types the username and password itself, only on the site they were saved
for. The agent is told which account was used, never the password: the page
reading hides password fields, and running JavaScript or taking a screenshot
where the password could be read is refused. "Forget" erases them.

## New in alpha.107

**Imported sign-ins now work in the Browser tab.** The Browser tab was running
in the app's own session instead of the browser's, so it never saw the
sign-ins imported from Chrome: Amazon, YouTube and Google asked you to sign
in, while pages opened by agents in the background were fine. The tab now
uses the browser session, and the sign-ins you had made by hand in the tab
are moved there once, at the first launch. After an import or "Sign out",
the pages already open reload.

## New in alpha.106

**Bring your sign-ins to Studio's browser.** Settings › Browser lists the
Chrome, Brave, Arc, Edge, Vivaldi, Chromium and Opera profiles on your Mac.
Import one, for every site or only the ones you name, and the Browser tab and
your agents (from Studio or Home Assistant) open your usual sites already
signed in. Only cookies are copied, never passwords or history; macOS asks
first whether Studio may read the browser's key from the Keychain. "Sign out"
erases everything Studio's browser holds. macOS only: Chrome on Windows locks
its cookies to itself.

## New in alpha.105

**Agent states in Home Assistant match what you see.** An agent that launched
sub-agents or commands in the background and ended its turn now counts as
working until they report back, with the number of background tasks shown;
before, it read as idle while they ran. A session whose conversation was
compacted no longer reads as working forever: the compaction summary is not a
request.

## New in alpha.104

**Browser screenshots no longer hang.** A tab that is not on screen (another tab
in front, or the Studio window minimized) draws nothing, and Chromium waited
forever for a frame: Home Assistant gave up after 60 s with "did not answer in
time". Screenshots now give up after 6 s and say why, and Home Assistant's
assistant opens its pages headless, which keep drawing with Studio minimized or
the screen off. While Studio is linked to Home Assistant, the Mac no longer goes
to sleep on its own; the screen still turns off as usual.

## New in alpha.103

**Mouse aim matches what the agent sees.** Browser screenshots now come at the
page's own scale (one image pixel per CSS pixel, instead of twice that on a
Retina screen) and say the page size, so a position read on a screenshot is
where the mouse clicks. An agent that read positions on another image can pass
`image_width` and Studio converts them. Screenshots can draw a grid labelled in
page coordinates (`grid: true`), which Home Assistant's *look* uses so its
vision model answers with positions the mouse understands: games and other
canvas pages become playable.

## New in alpha.102

**Headless browser views.** Studio's browser can now open pages that never
show on screen: agents (and Home Assistant) drive them like any browser tab,
and the sidebar's *Browser* section lists them with a *headless* badge, a close
button and *Show in a tab* to bring one into view.

**Mouse and tab control.** Agents get `zyvro_browser_mouse` (move, click,
double and right click, drag, wheel at page coordinates) and
`zyvro_browser_tabs` (list, focus, close); `zyvro_browser_open` takes
`headless: true`.

**Home Assistant drives the browser.** With the updated integration, your
assistant can open a page (headless or in a tab), read it, click, type, use the
mouse, switch tabs and take screenshots. Its tools are now grouped into skills
it loads only when needed, so a small model keeps its context for the
conversation. Running JavaScript in the page is not available from Home
Assistant.

## New in alpha.101

**Home Assistant can open projects and start agents.** With the Zyvro Studio
integration updated, your assistant can list your open and recent projects,
open one, start a new agent in it (Claude, Codex… with a first instruction if
you give one), and resume an earlier session of a project. Studio does exactly
what the same clicks would: the project opens in a tab, the agent in the Shell
panel. A new agent always uses the permission level you chose in Studio, and
only projects already open or in *Open Recent* can be opened.

## New in alpha.100

**Home Assistant no longer sees finished agents as waiting.** A background-task
notification that Claude Code writes after a turn ends was read as a new
request, so an idle session showed as *waiting for you* and the assistant
refused to write to it. Such notifications no longer count, and *waiting* now
means what it says: the agent stopped on a tool call (a permission, a question)
and its screen froze.

## New in alpha.99

**Signing in to Home Assistant no longer leaves Studio black.** The sign-in
window opened as a child of the Studio window; on macOS, with Studio in full
screen, closing it left Studio unpainted until a restart. It is now a window of
its own, and Studio is redrawn and focused when you come back.

## New in alpha.98

**Home Assistant can see and instruct your agents.** *Settings › Home
Assistant*: enter your local address and your Nabu Casa one, sign in with your
Home Assistant account, press *Connect*. Studio connects to Home Assistant, never
the other way: nothing listens on your Mac, and the link only exists while you
turn it on. Home Assistant then gets a sensor per agent tab (working, waiting for
you, idle, with its last messages), events when a turn ends or an agent waits,
the actions `zyvro.prompt`, `zyvro.stop` and `zyvro.read`, and a "Zyvro Studio"
LLM API to tick in your voice assistant so it can list, read and instruct your
agents. An agent waiting on a permission or a question is never answered from
Home Assistant. Needs the integration from
[Zyvro-homeassistant](https://github.com/Zyvro/Zyvro-homeassistant).

**Resume an agent session from its ID.** The agent launcher has a *Resume…*
button: paste the session ID that `claude --resume` or `codex resume` take, and
the session opens in a tab with Zyvro's model, permission and tools, instead of
typing the command in a plain shell.

## New in alpha.97

**On Windows, a frameless window like VS Code.** The native title bar and the
Win32 menu bar that stacked above Zyvro's own bar are gone. *File*, *Edit*,
*View*, *Go* and *Window* now sit in the title bar, with their usual shortcuts:
hover or ←/→ to move between menus, Alt to reach the bar, Alt+letter to open a
menu (not while typing in a terminal). Minimize, maximize and close stay the
system's own buttons, so Snap Layouts, the red close button and rounded corners
still work. They match the bar's colour and height, and follow the zoom.
macOS and Linux are unchanged. Contributed by Convicts42.

## New in alpha.96

**Each harness shows its own icon.** In *Harness Providers*, the agent
menu and the session list, every harness now has its real mark instead of a
coloured letter. Claude Code, Qwen Code, MiMo Code, Gemini CLI, Copilot CLI,
OpenCode, Cline and Cursor CLI use the Simple Icons drawings (CC0). The others
use their publisher's own icon.

**Harness Providers has its own page.** The coding-agent harnesses are no
longer mixed with the model providers and their keys. They have their own
*Harness Providers* page, opened from its own button in the activity bar.
*Providers* is back to the model providers.

## New in alpha.95

**Every coding agent on the market, as harness providers.** *Providers ›
Harnesses* lists the command-line coding agents Zyvro can open in the Shell,
each with an on/off switch, whether it is installed, and an *Install* button.
Besides Claude Code, Codex, Qwen Code and MiMo Code, the list has:

- Gemini CLI, Copilot CLI, OpenCode, Aider, Amp and Crush
- iFlow CLI, Auggie, Kilo Code, Cline, Qoder CLI and Continue CLI
- Grok CLI, Cursor CLI, Goose, Droid and OpenHands

Claude Code, Codex and Qwen Code are on by default. Turn others on and they
appear in the Shell's agent menu and in the launcher. Turn one off and it
leaves the menus; its open sessions keep running. The new harnesses run with
their own account and settings. Your task, the project memory and the skills
are pasted in when the agent is ready. *Full access* uses each one's own
"allow all" option, read from its `--help`. The chat panel still drives the
four it reads (Claude Code, Codex, Qwen Code, MiMo Code).

**The agent bar stays with the Shell.** With the files sidebar on the right,
the agent bar (plugins, project logo) was stuck at the window edge, separated
from the Shell by the whole sidebar. It now sits next to the Shell. *Layout ›
Agent bar* puts it back at the window edge if you prefer.

## New in alpha.94

**The hover outline follows a panel you drag.** While resizing a panel, the
thin outline around the zone under the cursor stayed at the old size until
you let go. It now follows the panel as you drag.

## New in alpha.93

**Pick your project memory file.** Project memory no longer forces a
`ZYVRO.md` at the root. In the memory dialog, choose a file the project
already has (`CLAUDE.md`, `AGENTS.md`, `QWEN.md`, `GEMINI.md`, Copilot
instructions, the README), or any file of the project with *Choose a file…*.
Every new agent session receives that file. *Create / Update with an agent*
writes to it. The choice is kept per project, outside the repository.

## New in alpha.92

**Choose where things go.** A new *Layout* button in the title bar moves the
files sidebar (explorer, search, source control) to the left or the right.
It can also show your projects as tabs at the top, as before, or as a
*Projects* panel on the left or the right. The panel gives each project its
full name and the folder that holds it, so two `api` folders no longer look
the same. It lists recent projects underneath, opened with one click, and
offers a filter once the list grows. Middle-click a project to close it. Your
choice is remembered.

**Your projects come back.** Quitting and reopening Zyvro now reopens every
project that was open, in the same order, on the one you were looking at.
Their agents come back with them.

**Fixes**
- On macOS, a full-screen Zyvro window could leave its space, land on the
  desktop without its close/minimize/zoom buttons and refuse to go full screen
  again. Taking a screenshot with Zyvro's capture tool briefly switched the
  whole app's process type, which macOS answers by pulling full-screen windows
  out of their space. The capture no longer does that. The window also asks
  for its buttons back whenever it regains focus or leaves full screen.
- Closing a project tab that was not the active one closed the active
  project instead.

## New in alpha.91

**Agent sessions name themselves.** An agent opened without a task was called
"claude · opus" in its tab and in the session list. The first real request you
type into it now becomes its name. Slash commands, menu choices and one-word
answers don't count. A name you chose is never replaced. Double-click an
agent's tab to rename it; the session list's *Rename* still works too.

## New in alpha.90

**Updates install again on Windows.** Installing an update failed with
"Could not start the updater: helper exited (0)", and the app offered the same
update at the next launch. The helper that installs the update after Zyvro
closes was started in a way that made PowerShell exit before running a line.
It now starts, survives Zyvro closing and installs the update; a new check runs
the real script with Windows PowerShell on every build.

If you are on alpha.87 to alpha.89 on Windows, that version cannot update itself:
install this one once with `Zyvro.Studio.Setup.0.1.0-alpha.90.exe`. Your
settings and sessions are kept. Updates install by themselves from then on.

## New in alpha.89

Fixes from a review of alpha.88.

**Source Control in a project inside a larger repository.** When the open
project is a subfolder of a repository, *Discard All* on 500 files or more
targeted the whole repository, so files outside the project could be lost.
Discard now touches only the files it lists, always, and refuses a nested Git
repository instead of deleting it. Stage, unstage and diff now work from such a
subfolder; before, they looked for the wrong paths. The panel ignores clicks
while it still shows the previous repository after you switch.

**Background agents.**
- Closing an agent tab while the agent is still starting now stops it. Before,
  it kept running in the background and came back at the next launch.
- With *Keep agents running when Zyvro quits* turned off, an agent started
  while it was on is reattached instead of being started a second time on the
  same conversation.
- Switching an agent's model no longer reattaches to the old process while it
  is exiting. An agent that ignores the stop signal is killed after 2.5 s.
- Background hosts left by an older version now exit once their agents finish.
  A host that is only slow to answer is no longer forgotten.
- The background host's socket now lives in a folder only your account can
  open.
- A very large system prompt (project memory plus a large skills catalog) is
  sent with the first task instead of on the command line, where it could stop
  the agent from starting.

**Terminal scrolling.** While a shell or an agent prints continuously, the
mouse wheel and the scrollbar now hold where you scrolled; before, the terminal
pulled the view back to the bottom on every new line. Scrolling back down to
the end re-attaches the view to the bottom.

## New in alpha.88

**Zyvro Studio is now a workspace for native agents.** The graph workflow
editor, the workflows list, the store and the persistent tmux/screen shells are
gone from the desktop app. Workflows live on zyv.ro. Agents that must outlive the
window run in the background host introduced in alpha.87. Plugins installed
earlier from the store can still be removed in Settings › Plugins. Signing in
(only needed to publish a screen capture) moved to Settings › General.

**The bar's plugins reach the agent you are using.** A plugin action, such as
updating the project memory or an action of an installed plugin, is pasted into
the live agent that has focus and sent; with no live agent, it opens one.
Turning *Advanced skills* on while an agent runs sends it the skills catalog.
codex and qwen now receive the project memory, the skills catalog and the
profile instructions even when they start without a task (codex through
`developer_instructions`, qwen through `--append-system-prompt`).

**Git with 20,000 changes.** Opening the Source Control panel on a repository
with 20,000 changed files took 2.8 s and then froze the window for 3.5 s on
every refresh. It now shows the first 300 rows of each group with a *Show more*
button, and refreshes a large status every 15 s instead of 3. Stage All went
from 7 s to 0.5 s and Discard All from 16 s to 1.1 s. On Windows, staging
thousands of files no longer exceeds the command-line limit.

## New in alpha.87

**Agents keep working while Zyvro is closed or updating.** Agents no longer run
inside the app: a small background host owns them. Quitting Zyvro, or restarting it
for an update, only detaches from them, so you no longer have to wait for every
agent to finish before updating. When Zyvro opens again it reattaches to the same
processes and replays their screen; nothing has to be resumed. Closing an agent's
tab, or switching its model, still stops it. After an update, agents started by the
previous version stay with their host until they finish, and new ones go to the new
version's. An agent that reaches its model through Zyvro's gateway keeps it while
the app restarts. The project's MCP tools do not survive a restart yet. To have
agents stop with the app instead, turn off Settings › Agents › *Keep agents running
when Zyvro quits*. macOS only for now: on Windows, agents still stop with the app.

**Every open agent comes back.** At startup, all the agents that were open in a
project reopen. Before, only six did, without saying so, and switching projects
during startup could leave one project with none.

**The Shell no longer jumps to the top.** When an agent redrew its whole screen, or
a hidden tab was shown again, the terminal could scroll back to the very top while
you were reading the prompt. If you were at the bottom, it now stays there. Only
scrolling up yourself (wheel, scrollbar, Shift+Page Up) leaves the bottom.

**YOLO from a profile.** An agent opened from a profile or the bot menu now gets the
permission chosen in the right-hand bar. In YOLO mode claude starts with
`--permission-mode=bypassPermissions --allow-dangerously-skip-permissions`; before,
it started with no permission flag.

**MiMo with a 1M context in claude.** A `mimo/…[1m]` model works in claude. Claude
strips the `[1m]` before sending the request, and the gateway answered "unknown
model"; it now accepts both forms.

## New in alpha.86

**Qwen Code no longer flickers in the Shell.** Qwen redraws its screen by erasing it
line by line and rewriting it, wrapping each frame in the "synchronized output"
mode so a terminal only paints the finished frame. The terminal Studio uses did not
understand that mode and painted the half-erased screen, so every line blinked like
a strobe. Studio now holds each frame until it is complete. Checked by replaying a
real Qwen Code 0.25 session into the terminal: 14 half-drawn frames before, none
after, and about a third fewer repaints. Claude Code and codex benefit too.

**The window.** On macOS the three window buttons sit to the left of the project
tabs, centred in the bar. The window remembers its size, position, maximised and
full-screen state, and always comes back on a screen that exists — unplug the
monitor it was on and it reopens on the other one.

**Fewer ways to crash.** Several things that could take the whole app down, with
every shell and agent in it, are now contained: sending to a window that is
closing, writing to a shell that just exited, a program that cannot be found, and
an uncaught exception in a timer. A crashed window reloads itself and picks its
shells up again; a render error shows a reload screen instead of a blank window.

**Smaller:** a shell is resized only when its size really changes, and the output of
the shells is batched, which makes busy agents lighter on the app.

## New in alpha.85

**Switch agent.** The arrows button of the Shell tab bar (and the same icon on a
row of the *Agent sessions* list) reopens a session on another model or another
harness, which a harness does not do by itself — least of all from one provider
to another (Opus to an Ollama model, say). Within the same harness, *Continue
this session* stops the agent and resumes the same conversation on the new
model. *Hand over* works for any pair: Zyvro reads the old session's transcript
(claude and codex logs), turns the last exchanges into a briefing and starts a
new agent with it as its first message. Qwen and MiMo keep no log Zyvro can read,
so a hand-over from them carries no history, and to them the briefing is pasted
for you to send with Enter.

**Codex keeps its session when you change model.** Codex writes about 21 KB of
base instructions on the first line of its session log, and Studio read only the
first 16 KB: the session id was never learned and the reopened agent started a
new session. The line is now read whole, any log layout is accepted, and a
session id that was never learned is found again when the session is reopened.
Checked against codex 0.163 and claude with small models: the same log keeps
growing across a model change, with its history.

**Smaller:** the launcher's selectors share one size.

## New in alpha.84

**Shell + Agents replaces the chat column.** An agent is now a shell whose
program is the harness: `claude`, `codex`, `qwen` or `mimo` runs in its own
native interface, in a tab next to your ordinary shells, with everything you
chose turned into native flags — harness, model, effort, permission, the
project's Zyvro tools, skills and your own instructions. The launcher at the top
of the panel picks a configuration (or a saved profile) and *Empty* opens the
agent on its prompt; you type the task in the harness itself.

**Sessions come back.** Zyvro keeps each agent's session id and configuration per
project. Close the app and the agents that were open reopen at the next launch
(up to six, switchable in Settings) with `--resume` / `codex resume`, the same
permission and model. A closed tab stays in the **Agent sessions** list, one click
to resume. Qwen and MiMo do not report a new session's id, so they reopen a new
conversation.

**Layout.** In Dev the Shell sits to the right of the code or under it, your
choice. In AI mode it takes the whole window. A thin bar on the right carries the
agent plugins (permission, skills, task queue, project memory, bug report, store
plugins) and the project logo, which you can move to the top or bottom of the
bar. The task queue now types its prompts into the agent's shell by itself, one
at a time, when every agent has been quiet for a few seconds.

**Gone with the chat:** the context gauge, per-answer token usage, read aloud and
prompt rewriting — the native interface does `/compact` and shows its own
tokens. The chat button "Open in terminal" now opens an agent with the chat's
permission instead of lifting every protection.

**Smaller:** the model menu no longer lists the errors of local servers that are
simply switched off; the launcher's selectors share one size.

## New in alpha.83

**Background tasks survive the end of the agent's turn.** When the agent
started something in the background (a download, a server) and said it would
wait, Studio ended Claude's process with the turn, and the task died with it.
The process now stays alive while a task runs: the turn ends for the panel,
Claude resumes by itself when the task finishes, a message you send in the
meantime goes to the same process, and Stop or closing the window ends it all.

**And you can follow them.** A banner above the conversation lists the running
tasks with their elapsed time, the end of their log (Output) and a Stop button.
The tool row that started a task says "in background", then "finished",
"failed" or "stopped". The conversation tab gets a blue dot, the status bar a
count, and a system notification tells you when a task ends while Studio is in
the background. Claude's resumption is shown as a "Background" event rather
than as a message from you.

## New in alpha.82

**A queued message no longer gets stuck.** A message written just before the
agent's final answer could be announced as queued by Claude and never picked
up. Studio then waited with no time limit: the panel believed the turn was
still running, and the queued message only left when another one woke the
CLI up (35 minutes in the case reported). Studio now closes Claude's input
ten seconds after the answer; the message is either handled in the same
process or sent as an ordinary turn.

**The agent chat has its own text size.** Settings › Agents › Chat text size,
from 10 to 24 px. It scales the conversation and the message box together.

## New in alpha.81

**Generation nodes let you choose their provider.** Generate image, Edit image
and Vision had no provider or model field, although the engine reads both: you
could not pick FLUX, Gemini or an image server on your own machine, nor a model.
They now have them. The LLM and Brain nodes list every text provider the engine
knows, including Qwen Code, Ollama and LM Studio running on this machine, and a
custom endpoint (Brain offered only three before).

## New in alpha.80

**Agent plugins, in the store.** A plugin is a `zyvro-plugin.json` manifest,
actions (ready-made requests, optionally with a question for you) and skills
written in Markdown. It contains no code: it acts only through the agent, at the
permission level you chose. Store › Plugins lists the published plugins, shows
their files and installs or updates them, checking the publisher's signature.
Store › Publish publishes the plugins of a project (`.zyvro/plugins/<name>`),
signed with the same password as packs. The zyv.ro store has a Plugins tab too.

Each plugin gets a button in the chat's right-hand bar. An action that asks a
question opens a small dialog, then starts in a new conversation, after the list
of skills the agent should read first. Settings › Plugins turns plugins on or
off, uninstalls them, and says why a project plugin fails to load. The skills of
enabled plugins join the Advanced skills catalog, and plugins written by the
agent appear at the end of its turn, without a restart.

**Plugin Creator ships with the app.** Describe an idea ("New plugin from an
idea") or pick one to improve, and the agent builds it with five authoring
skills: design, the exact format, writing skills, testing and publishing. It is
not allowed to publish on its own; it tells you how.

**The bar's own tools are plugins too.** Permissions, auto-synthesis, skills,
compaction, the task queue, project memory and the bug report can each be turned
off in Settings › Plugins.

**Queued tasks go into the session.** A task now runs in the conversation it
was added from (or the one on screen if that one was closed), like a message you
typed there, instead of opening a "Task: …" tab of its own; the conversation
keeps its title.

## New in alpha.79

**Switching to AI mode no longer closes your shells.** The terminal panel was
removed from the window whenever it was not shown, in AI mode or when it was
collapsed in Dev mode, and removing it closed every terminal tab: the shell, and
the agent or dev server running in it, died. The panel now stays mounted and is
only hidden; shells, what they run and their scrollback survive the switch. A
test instance answered from the same shell (same PID) before, during and after
Dev → AI → Dev round trips.

**Full screen on macOS: the window buttons and the menu bar should slide down
again.** With a hidden title bar, Electron hides the traffic lights by hiding
the whole title-bar container, which is the one macOS slides down from the top
of the screen in full screen. Electron only restores it when leaving full
screen, so a window that opened straight into a full-screen space kept it
hidden. Zyvro now asks for the buttons when entering full screen and when the
window first shows. This could not be checked on screen from the build machine;
tell us if moving the pointer to the top of the screen still shows nothing.

## New in alpha.78

**Notarized.** The macOS app is now notarized by Apple and the ticket is
stapled to it. A fresh download opens without the "developer cannot be
verified" warning, and no `xattr` command is needed. The build runs under the
hardened runtime that notarization requires; the release refuses to publish
unless Gatekeeper accepts the app as "Notarized Developer ID". In-place updates
carry the stapled ticket with them.

## New in alpha.77

**Signed with a Developer ID, so macOS permissions survive updates.** The app
is signed "Developer ID Application: Jeremy Guyet (SQW729T8BD)". Until now each
build carried an ad-hoc signature of its own, so macOS took every update for a
new app: the screen-recording and accessibility permissions granted to the
previous one stopped applying, and ticking them again in System Settings did
nothing. macOS now ties them to the team, which every release shares.

In-place updates keep the signature: they bring the signed executable and its
seal (`_CodeSignature`) instead of re-signing the app ad hoc. An ad-hoc install
(alpha.76 or older) finds no patch under the new name and downloads the full
signed app once.

**Once, after updating to alpha.77 or later,** grant the permissions again:

```sh
tccutil reset ScreenCapture ro.zyv.studio
tccutil reset Accessibility ro.zyv.studio
```

then reopen Zyvro and accept its requests. Later updates keep them.

**Full screen: no more empty gap or folder icon.** The title bar style changed
to the one Electron supports with a custom traffic-light position, the project
folder is no longer set as the window's document (macOS showed its icon in the
bar it slides down in full screen), and in full screen the title bar gives back
the 86 points it kept for the buttons, as Chrome does.

## New in alpha.76

**Layout fixes in the agent panel and the terminal.**

- The agent header and the row of session tabs span the whole panel again; the
  icon bar starts below them.
- The agent panel reaches the right edge of the window. The site's stylesheet
  reserved a scrollbar gutter on a window that never scrolls, which left an
  11-point empty strip.
- Pointing at the code editor no longer outlines the shell panel too, and a
  capture of the "Editor" zone no longer includes the terminal.
- **The terminal scrollbar can be grabbed again.** The terminal text covered
  its own scrollbar (its container's padding was counted as columns), and with
  thousands of lines the thumb was a few dark pixels. It is now 12 points wide,
  at least 40 points tall, and lighter.
- The hover outline runs along panel borders instead of painting over them.

## New in alpha.75

**`/login` and `/auth` sign in to the agent's CLI.** Typed in the agent box,
they open the selected harness's own sign-in (Claude, Codex, Qwen or MiMo
Code) in a dedicated terminal. The panel and the terminal share the CLI's
credential store; these commands are never sent to a model, queued, or
rewritten.

**Find your sessions.** A session list searches the project's conversations by
title, harness or model, filters the ones running, shows queued messages, and
renaming a session is saved. Agent actions are in the command palette.

**Windows updates are sturdier.** Zyvro waits for the update helper to start
before closing and stays open with the error if it cannot. The helper stops
the remaining Zyvro processes of that installation, swaps the resources (or
runs the full installer in place), restores the previous version on failure,
and relaunches. Diagnostics are written as UTF-8 in the `updates` folder.
Preparing an update shows its progress and cannot run twice; interrupted
downloads are cleaned up.

**Smaller fixes.** Answers to an agent's questions are kept if sending fails or
the project changes; conversation saves are serialized per project; an image
can be sent alone; IME composition is respected; Quick Open navigates while
loading; a slow auto-synthesis keeps drafts edited in the meantime and sends
nothing if you changed session or project.

## New in alpha.74

**An icon bar beside the agent.** Permissions, auto-synthesis, skills,
compaction and bug report move from the row under the prompt to a thin
vertical bar on the right of the panel: icons only, with the state in the
tooltip, so the width goes to the conversation.

**Task queue (calendar icon).** Each project can queue prompts for the agent,
kept in `.zyvro/tasks.json`: run now, sequential order, a date and time, and a
repeat (hourly, daily, weekdays, weekly). A task only starts when the agent is
free, one at a time; a task due during a turn waits for it to end. Each runs in
its own conversation, without taking the tab you are reading. A missed
schedule (the app was closed) runs once, not once per missed day.

**Project memory (brain icon).** `ZYVRO.md` at the project root is given to
every new agent turn, whatever the harness. The icon shows whether it is
missing, up to date or stale (20 commits since it was written, or two weeks
with at least one commit). Click to read and edit it, open it in the editor,
or start an agent that explores the repository and writes or updates it.

## New in alpha.73

**Each project has an icon, and the agent box says where the prompt goes.** A
generated icon (two letters on a colour of the folder's own) or an image you
choose, cropped square and stored as `.zyvro/icon.png`. It appears in the
project tabs and under the agent's prompt with the project name: with several
projects open, you see which one the next prompt goes to.

## New in alpha.72

**Ctrl+C with queued messages stops the turn and sends the next one.** Before,
it stopped the agent and put the queued messages back in the box.

## New in alpha.71

**A bug button.** In the agent panel, it opens a window to describe what went
wrong and sends the report with the complete state of the app: open
conversations, what the main process holds for each agent turn, and the errors
recorded since the last report (secrets are redacted). It turns red when an

**Stop always unsticks a turn.** A conversation could stay on "Writing…" with no
way to stop it; Stop now releases it in every case, and records the incident
for the next bug report.

## New in alpha.70

**"Continue in terminal" works again.** The terminal button of the agent panel
typed a command into the active shell. With no shell open ("No shell open."),
the command waited a few seconds and was dropped, so the button did nothing;
with a shell open, it could land in a program already running there. It now
opens the agent in a terminal tab of its own, with the session's model and
the project's tools, and resumes the conversation, for every harness.

**Agents started from Zyvro save their sessions again when Zyvro itself was
started from Claude Code.** Zyvro inherited that Claude Code session's markers
and passed them on, so a Claude opened in its terminal reported "saving is
off" and could not be resumed. Zyvro now drops those markers at startup.

## New in alpha.69

**Stop works even when an agent gets stuck.** Stopping a turn releases the
conversation and terminates the agent's process group, escalating if a process
ignores the first signal. A final Claude or Codex result ends the displayed
turn without waiting indefinitely for the CLI to exit. Stopping also prevents
the next queued prompt from being sent automatically.

**Claude keeps your integrations.** Zyvro's MCP servers are added alongside
your existing configuration. The panel and terminal helper no longer exclude
your personal MCP servers. Claude's saved Chrome opt-in is explicitly passed
to print-mode sessions, so an already configured Claude in Chrome connection
is available there too. Native skills and plugins remain enabled independently
of Zyvro's Advanced skills switch; their tools still follow your permissions.

**Questions are answered in the chat.** Claude and Codex can display forms with
choices and free-text answers. Submit sends the answers back to the agent;
Skip lets it continue without them. Codex requests withdrawn by the server
are removed from the panel.

**Response timing stays visible.** Replies show elapsed time while running and
their duration and completion time afterwards, including when reopening a
saved conversation.

Validation: the full local typecheck/check suite and macOS packaging passed.
Regression tests cover a CLI that ignores termination, its child process, a CLI
that lingers after its final result, queued-prompt cancellation, and the saved
Chrome preference. Native skills, plugin skills and the Chrome connection were
also checked against the installed Claude CLI without sending a model prompt.

## New in alpha.68

**Talk to Claude and Codex while they work.** A message sent while Claude or
Codex is working no longer waits for the end of the turn. It goes into the
running turn, as in their own terminals: the agent reads it at its next step,
usually right after the tool it is running, and changes course. The queue
shows "sending into this turn…" until the agent takes it; the message then
appears in the conversation where the agent read it, and the answer continues
below it.

Limits, measured on the real tools:

- The agent reads the message at its next step, not in the middle of a
  command. Commands it already started together, in the same step, finish
  first.
- If the agent has nothing left to run, the message is answered right after
  its current answer, in the same turn. Nothing is lost.
- Messages with images, and `/` commands, still wait for the end of the turn,
  as before. So do messages to Qwen and MiMo.
- If the turn ends before the message can go in, it simply stays in the queue
  and is sent next, as before.

Codex now runs through its app server (`codex app-server`) instead of
`codex exec`, because that is what lets a message reach a running turn: with
`codex exec`, a queued message is taken at the end of the turn and never
answered. Installations without the app server keep using `codex exec`.

## New in alpha.67

**Advanced skills.** A **Skills** button in the agent panel lets the agent pick
relevant skills by itself in a conversation. Before each prompt, Zyvro reads a
fresh catalog of the skills found in the agent's project and user folders, in
shared `.agents/skills` folders and in downloaded packs, and the agent reads a
skill only when it needs it. Settings has a new **Skills & packs** page to turn
skills and packs on or off, and to download a pack from a public GitHub
repository. Downloaded packs start inactive and run nothing when downloaded.

**Settings are grouped by topic.** General, Editor, Agents, Permissions, Skills
& packs, Appearance and Capture. The Agents page sets the default agent and
model for new chats.

**Screen capture on macOS asks for permission only when it is really missing.**
macOS can report the permission as refused even after it was granted, so the
app now judges by the capture itself, and pressing Escape no longer shows the
permission dialog.

## New in alpha.65

**Videos and sounds open in a player.** Opening an .mp4, .mov, .webm, .mp3,
.wav, .m4a, .flac or .ogg file from the tree used to show "binary file". It
now plays in the editor area, with the usual controls: play, seek, volume,
speed and full screen. Large files start right away and you can jump anywhere
in them, because they are read in pieces rather than loaded whole. Formats the
player cannot decode, such as AVI, say so and open in your system player in
one click.

**Agent answers can be read aloud.** Hover an answer and a speaker button
appears at the right of the harness name, away from the tool rows. It reads
the answer with your system's voice, without the Markdown syntax and skipping
code blocks, in French or English depending on the answer. Click it again to
stop. Nothing leaves your machine.

## New in alpha.64

**Ctrl+C stops the agent.** While an agent is working, Ctrl+C in its prompt box
stops it, as in its own terminal, and puts the queued messages back in the
box. With text selected, Ctrl+C still copies it, as it does on Windows and
Linux; on a Mac, copying stays ⌘C. The Stop button shows the shortcut.

## New in alpha.63

**Closing a conversation asks first.** The cross on a conversation tab deleted
its transcript, the prompt being written, its queued messages and its attached
images in one click, with no way back; a click next to the intended tab was
enough. It now asks first, naming what would be lost. An empty session still
closes in one click.

## New in alpha.62

**The search panel keeps your search.** Switching to the file tree or to Git
closed the search panel, and the search text, the replacement, the filters and
the results went with it. Coming back now shows the panel as you left it, with
the results refreshed, and each project keeps its own search.

## New in alpha.61

**The commit message is kept.** The message box of the Git panel lost what was
typed in it as soon as you switched to another panel, changed repository or
restarted the app. Each repository now keeps its own message until you commit.

## New in alpha.60

**Attached images survive a restart.** An image pasted or dropped into the
prompt box is kept on disk, but its chip lived only in the panel: restarting
the app removed it, and nothing pointed at the image any more. The images
waiting in the prompt box, and those of queued messages, now come back with
the prompt.

## New in alpha.59

**Queued messages are not lost on restart.** A message sent while the agent is
still working waits in a queue. Closing or reloading the window threw that
queue away, text included. The queue still does not send itself on the next
launch, but its text now comes back into the session's prompt box, as Stop
already did.

**Several windows no longer erase each other's prompts.** Every window rewrote
all the drafts it had read at launch, so the last one to save erased the
drafts typed in the others; the prompt history was overwritten the same way.
Each window now writes only its own drafts, rereads the history before adding
to it, and picks up what the other windows write.

## New in alpha.58

**The last words typed before closing are kept.** The prompt is saved a quarter
of a second after you stop typing. Closing the window or reloading inside that
quarter of a second lost what you had just typed; it is now written as the
window goes away.

## New in alpha.57

**Each new session keeps its own prompt.** In alpha.56 every new, empty
session of a project shared the prompt kept for after a restart: opening a
second one showed the first one's text, and clearing it cleared both. Only one
new session holds it now; the others start empty.

**A prompt that comes back has its full height.** Closing and reopening the
agent panel, or switching session, brought a five-line prompt back in a
one-line box. It now opens at the height of its text.

**Esc leaves the prompt history.** After going up through past prompts with ↑,
**Esc** takes you straight back to what you were writing.

**Closing a session takes its draft with it**, instead of keeping it in storage
forever.

## New in alpha.56

**A new session's prompt survives a restart too.** A session you have not sent
anything in yet gets a fresh identity every time Zyvro starts, so what you had
typed in it was not found again after quitting. It is now also kept per folder,
and the new session of the same project picks it up — until you change it.

## New in alpha.55

**Your prompt is never lost, and your past prompts come back.** What you type in
the agent panel is kept per session, outside the panel: closing the panel,
switching between AI and Dev, changing session or project, even restarting the
app no longer throws it away — and each session keeps its own. Press **↑** in an
empty prompt to bring back what you sent before, **↓** to come back down to
what you were writing.

**Themes for the agent chat, and your own working indicator.** Settings ›
Agent chat has six themes — Zyvro, Claude, Codex, Ocean, Dracula, Mono — each
shown as a live preview, and six styles for what turns while the agent writes
(sparkle, Claude-style glyphs, braille spinner, dots, orb, equalizer), plus
**your own image**: upload a PNG, GIF, WebP or SVG and pick how it moves.

**Settings in a file.** All settings are also saved as JSON in
`settings.json` in Zyvro's folder — Settings › Configuration file shows where,
and has **Export…**, **Import…**, **Show in folder** and **Reset all**. Edits
made to the file by hand are picked up the next time Zyvro starts.

**Providers moved, Settings has its button.** Providers now sits at the bottom
of the activity bar, and the button below it opens Settings.

**Windows: sending to an agent works.** On Windows, pressing Enter or Send could
do nothing at all. Two causes are fixed: with no project open the message was
silently dropped (the agent now works in the home folder, as intended), and
agents installed with npm (`claude.cmd`, `codex.cmd`, `qwen.cmd`) were started
through cmd.exe, which cut the agent's multi-line instructions at the first
line break. They now start directly, with no console window flashing.

**Screen capture from Settings.** Settings › Screen capture has **Capture area**
and **Record area** buttons and says whether the capture icon is there — on
Windows 11 a new notification-area icon starts hidden behind **^** next to the
clock.

**Persistent shells across projects.** With several projects in one window,
opening a persistent shell in each could mix their tabs in development and
attach the same shell twice; a closed project could bring back dead tabs when
reopened; and opening a session already open attached a second client. All
three are fixed.

**Context and /compact.** The context meter follows the model that actually
ran, and `/compact` replaces the thread with the harness's summary, as in its
own interface.

## New in alpha.54

**Screen capture from the menu bar.** A Zyvro icon now sits in the macOS menu
bar and the Windows notification area. **Capture Area** (⌘⇧2 / Ctrl+Shift+2)
takes a screenshot of the part of the screen you select — on macOS with the
system's own crosshair. **Record Area** (⌘⌥⇧2 / Ctrl+Alt+Shift+2, press again to
stop) records up to one minute of it. A small window then offers to copy the
image, save it, or **Publish Online**: a public link, already in your clipboard,
that works for 24 hours. A recording is published as a video with a GIF beside
it to download.

Settings › Screen capture changes the shortcuts, can keep a copy of every
capture in a folder of your choice, and can start Zyvro Studio at login so the
icon is always there (off unless you turn it on). Publishing needs you to be
signed in. On Windows, closing the last window now leaves Zyvro Studio in the
notification area; choose **Quit** from the icon's menu to close it.

macOS asks once for permission to record the screen. Because the app is not
signed with a Developer ID, it may ask again after an update.

The capture is yours alone: the agent panel's tools never see it.

## New in alpha.53

**Images in the chat open full size.** Click any image in the agent panel — one
a tool read, one you attached, or one waiting to be sent — and it opens at full
size over the window. Below it: **Show in folder** (for an image a Read tool
opened, that is the original file in your project), **Open** in your default
image app, and **Download**, a real Save As dialog that starts in Downloads.

**Choosing a harness is a menu.** The four words *claude codex qwen mimo* are
now one menu with each harness's logo and real name — Claude Code, Codex, Qwen
Code, MiMo Code — who makes it, and a note when it is not installed yet.

## New in alpha.52

**The agent chat in colour.** Each harness has its own colour — Claude orange,
Codex green, Qwen violet, MiMo Xiaomi orange — on its name and dot. Tool lines
are coloured by kind (reads blue, edits amber, commands green, searches
violet, web cyan) with a status dot that pulses while the tool runs, turns
green when it is done and red when it failed. A diff in a tool's output reads
in green and red, a command shows its `$` prompt, and code blocks are
highlighted with the editor's own tokenizer, in the same colours as your files.
Inline code, headings, bold text and bullets are coloured too.

**You can see the agent working.** While an agent is producing, the end of its
message shows a spinning star, a shimmering verb that says what it is doing —
*Thinking* before the first word, the tool it is running, *Writing* — and three
bouncing dots. The animations stop if your system asks for reduced motion.

**Each project has its own chat.** With several projects in one window,
switching to a project that had no conversation yet kept showing the previous
project's chat, and what you typed went into that project's thread. A new
project now starts on an empty chat, a turn running in a background project
keeps writing to its own thread, and in-flight turns are reattached only to the
project they belong to.

## New in alpha.51

**Recycle the context before a long task.** A recycle icon in the agent input
shows how much of the model's window the conversation occupies — a percentage
when the window is known, a token count when it is not, never a made-up number.
One click runs `/compact` on the harness so a long feature starts on a clean
slate instead of hitting auto-compact halfway through.

**Shells stay closed.** Opening a project no longer restores dead shells with
yesterday's scrollback. Persistent sessions (tmux/screen) stay in the sidebar
list only — you open them when you want them, and closing a project detaches
them rather than reopening them behind your back.

**Collapsible sections.** Browser, Persistent shells and Workflows fold away
with a count badge, so you can see whether anything is inside without opening
them.

**The shell panel takes the full height.** It is no longer capped at 640 px;
drag it wherever you want on the window.

**A faint outline marks the zone under the cursor** — Editor, Terminal, Agent,
Explorer — so you always know which field of view you are in.

## New in alpha.50

**Several projects in one window.** Each project you open gets its own tab in
the title bar, and switching between them no longer closes anything: every
project keeps its own local engine, its open files, its shells and its agent
conversations — a turn still running in a project you switched away from keeps
going and is there when you come back. Closing a project's tab closes only that
project; dropping a folder on the window adds it as a tab.

**The + opens a new Zyvro.** The **+** next to the project tabs used to go
straight to a folder picker. It now opens a fresh Zyvro in the same window —
the welcome screen, where you create, open or clone a project — while the
projects you already have stay open in the title bar.

**`npm run dev` no longer kills the terminal that starts it**, and runs beside
an installed Zyvro Studio instead of quitting.

## New in alpha.49

**MiMo Code installs from the app, on Windows too.** When MiMo Code is missing,
the agent panel's **Install** button now downloads it itself — Xiaomi's own
release for your machine (Windows x64, macOS, Linux; the "baseline" build on
processors without AVX2), unpacked into `~/.mimocode/bin`, where Xiaomi's
installer puts it. It used to tell you to run `curl … | bash`, which a Windows
machine cannot do. It runs in a terminal tab so you can see the download, it
checks that the installed binary starts and reports the right version, and the
panel picks MiMo Code up as soon as it is there, without a restart. Sign in
once with `mimo providers login`.

## New in alpha.48

**The mimo harness is MiMo Code.** Choosing *mimo* in the agent panel now runs
Xiaomi's own MiMo Code CLI — the `mimo` you installed and signed in — instead
of Codex pointed at the MiMo API. No key is asked for: it uses your MiMo
account, its models (`mimo models`, so `mimo/mimo-auto`,
`xiaomi/mimo-v2.6-pro`, …) are the ones in the model picker, and the session
picks up where it left off. Its tools show the way the other harnesses' do —
*Read note.txt*, *Ran echo hi* — and what each turn cost appears under the
answer. Zyvro's own tools reach it over MCP, through its environment. *Read
only* runs MiMo Code's `plan` agent; *YOLO* approves everything. Both terminal
buttons open it in full-auto mode (`--dangerously-skip-permissions --trust`).
If it is missing, the Install button runs Xiaomi's installer in a terminal tab.

The MiMo API key from alpha.45 still works: its models appear as `mimo/…` in
the claude, codex and qwen model menus, and text nodes can use it.

## New in alpha.47

**MiMo Code, signed in on your machine.** If you use Xiaomi's MiMo Code CLI,
Providers now has *MiMo Code (local CLI)*: text nodes run through the `mimo`
you already installed and signed in, the way the Claude and Codex CLIs do — no
key is pasted into Zyvro. It runs MiMo Code's read-only `plan` agent, so a node
answers without touching your files, and the prompt goes over stdin, never the
command line. Leave the node's model empty for MiMo Code's default, or name one
such as `xiaomi/mimo-v2.6-pro`. MiMo Code is found even when the app was opened
from the Dock and does not see the PATH your `.zshrc` sets. To install it:
`curl -fsSL https://mimo.xiaomi.com/install | bash`, then `mimo providers login`.

A text node's **Provider** menu now offers both MiMo entries — the API from
alpha.45 and the local CLI. The API one was missing from that menu until now.

## New in alpha.46

**Install a missing agent from the app.** When the harness a session uses is
not on your machine — claude, codex, qwen, or mimo, which runs on codex — the
agent panel says so above the message box, before you send anything, with an
**Install** button. It opens a terminal tab that runs `npm install -g` for
that tool, so you see what npm does and can answer it if it asks for anything;
the notice goes away by itself once the install finishes, and the model list
fills in without a restart. Missing harnesses are dimmed in the harness picker,
and the `claude` and `codex` items in the status bar install it when clicked.
Without npm, the button takes you to the Node.js download instead.

## New in alpha.45

**Xiaomi MiMo, as a provider and as an agent.** Providers has a new entry,
*Xiaomi MiMo*: paste a MiMo API key (`sk-…`), or a Token Plan key (`tp-…` /
`ttp-…`) together with the Token Plan address,
`https://token-plan-cn.xiaomimimo.com/v1`. Text nodes and the Brain can then
run on `mimo-v2.6-pro`, and the agent menus offer `mimo/mimo-v2.6-pro` to
claude, codex and qwen.

The agent panel also has a fourth harness, **mimo**. MiMo has no command line
tool of its own: Xiaomi documents Codex pointed at its API, and that is what
this is — the `codex` already on your machine, aimed at MiMo for that session
only, with `~/.codex/config.toml` left untouched. The key reaches codex through
its environment, never its command line. Without a MiMo key the harness says so
and does not fall back to your OpenAI account. Both terminal buttons open it in
full-auto mode, like the other harnesses, and pick the conversation back up.

## New in alpha.44

**Several repositories in one project.** A project handed to agents is often a
folder holding several repositories side by side — a backend, a frontend, the
desktop app. Source Control now lists the project and every folder directly
inside it that has its own `.git`, with its branch, what it has to push or pull
and how many files changed. Click one and the panel works on it: stage, commit,
push, branches, stashes. The editor's git margin, the Timeline and a commit's
diff follow the repository the file actually belongs to.

**Agents open in the terminal without asking.** Both terminal buttons — the one
in the agent panel header and *Open … in a terminal* — now launch the agent in
full-auto mode: `claude --permission-mode=bypassPermissions
--allow-dangerously-skip-permissions`, and `codex -c
model_reasoning_effort="high" --dangerously-bypass-approvals-and-sandbox`. The
agent runs commands and edits files anywhere the shell can reach, without a
prompt; turns in the agent panel keep the permission you chose there.

## New in alpha.43

**Compare two files.** Right-click a file in the Explorer and choose **Select for
Compare**, then right-click another and choose **Compare with Selected**. The
two open side by side in a diff tab, the first one on the left. The tab follows
both files if you rename or move them.

## New in alpha.42

**The Markdown preview reads like a document.** ⇧⌘V now renders a README the
way GitHub does:

- Headings are sized as document headings, and every heading has the anchor
  GitHub gives it, so `[see](#install)` scrolls to it.
- Images show, whether they are project files (PNG, JPEG, GIF, WebP, SVG),
  web images or badges, including the centered `<img>` logo many READMEs open
  with.
- Links to files open them: a relative link to a Markdown file opens its
  preview, and one to any other file opens it in the editor.
- Nested lists, task lists with their checkboxes, aligned tables, reference
  links (`[text][ref]`), `<br>` and line breaks all display as expected.

Raw HTML is still never injected into the window: the preview builds its own
elements.

## New in alpha.41

**Split terminals come back split.** Shells you had side by side in one
terminal tab now reopen side by side, in the same tab order, when you reopen
the project or restart the app. Before, each restored shell came back in a tab
of its own.

## New in alpha.40

**Right-click the tabs of the right-hand editor group.** Close, Close Others,
Close to the Right, Close All, Copy Path, Copy Relative Path and Reveal now work
there too. Closing on the right only closes that view: the file stays open on
the left, so nothing asks you to save. On the left, **Split Right** shows a file
or a preview beside the editor without dragging it.

## New in alpha.39

**Filter the file tree.** Press ⌥⌘F (Ctrl+Alt+F on Windows) in the Explorer, or
click its new filter button, and type part of a file name. The tree then shows
every matching file in the whole project, not only the folders you have opened,
together with the folders that lead to each one. Include a `/` to match on the
path instead (`app/page`). ↓ moves into the results, Enter opens the first one,
and Escape brings back the normal tree. It is also in the command palette as
"Filter Files in Explorer".

## New in alpha.38

**Auto-synthesize in the agent chat.** A new ✦ button beside the permissions
picker rewrites what you type before it goes to the agent, so the request says
more clearly what you want:

- **Translate to English.** The same request in English, with nothing added.
  Models tend to do better in English, and many projects mix languages.
- **Improve.** A clearer request in your own language: the goal first, then the
  context you gave, the constraints, and how to tell it is done.
- **Improve in English.** Both at once.
- **Structured task.** Goal, Context, Requirements, Done when, for a job you hand
  over in full.

The rewrite never invents requirements or adds scope, and keeps code, paths,
names, commands and error messages exactly as you wrote them. By default the
rewritten request comes back into the box for you to read: press Enter again to
send it, or **Undo** to get your own text back. Turn on **Send automatically**
and it goes straight to the agent. **Rewrite the box now** shows what a mode
does before you send. It uses the `claude` or `codex` already on your machine, in
a one-shot call with no tools.

## New in alpha.37

**Timeline**, at the bottom of the Explorer next to the Outline, as in VS Code: the
commits that touched the file you are looking at, newest first, with their age.
Renames are followed. Click a commit to see, side by side, what it changed in
that file. The history stays in view while you look at a diff, so you can step
through it. Collapsed by default; click its title to open it.

## New in alpha.36

**Outline**, at the bottom of the Explorer, as in VS Code: the symbols of the file
you are looking at (classes with their methods and properties, functions,
interfaces, types), or the headings of a Markdown file. Click one to go to it. The
symbol under your cursor is highlighted, and the list keeps up as you type. It is
collapsed by default, since it takes room from the file tree; click its title to
open it, and it stays open.

## New in alpha.35

**Go to Definition across files.** F12, or ⌘-click (Ctrl-click) on a name
imported from another file, opens that file at the definition with the name
selected, as in VS Code. Find All References (⇧F12) and hover types also take
the whole project into account, and imports of your own files are no longer
reported as missing. The editor reads the project's TypeScript and JavaScript
sources, up to 1,500 files and leaving out `node_modules` and build folders,
and reads them again when files change. An open tab always counts over its
copy on disk, unsaved changes included.

## New in alpha.34

**Files changed on disk show up in their tabs**: by the agent, by git (a
checkout, a pull), by another program. As in VS Code:

- If you have not modified the tab, it takes the new text on its own. That is
  a normal edit, so ⌘Z brings back what you had.
- If you have, your text is kept, and a banner says the file changed on disk.
  **⌘S now checks the disk before writing.** If the file changed since you
  opened it, it asks whether to **Overwrite** it with your version or **Use
  Disk Version** and drop your changes. Before, saving silently wrote over the
  agent's work. Auto save never overwrites; it waits for you to decide.

## Fixed in alpha.34

- **The cursor jumped back to the top of the file after every save.** Saving
  rebuilt the editor. It no longer does.
- **Reopening a file you had closed showed its old text** if something changed
  it in between. It is read again.

## New in alpha.33

**Side-by-side editors, finished.** When the right-hand group has focus, a file
you open from the tree, Go to File or Open Recent opens there, as in VS Code's
active group. A tab dragged from the right onto the left editor moves back to the
left.

**Split terminals can be resized.** Drag the line between two shells.

## New in alpha.32

**Click a git mark in the editor's margin to see what was there before**, as in
VS Code. A panel opens under the change with the text from the last commit,
and **Revert** puts it back. Revert is a normal edit: ⌘Z undoes it, and nothing
is saved until you save. Click the mark again, press Escape or start typing to
close the panel.

## New in alpha.31

**Colored bracket pairs and sticky scroll**, on by default as in VS Code. Matching
brackets share a color, one per nesting level, and a guide line in that color
shows the pair you are in. With sticky scroll, the lines that open the functions
and blocks you are scrolling through stay at the top of the editor. Both can be
turned off in Settings.

**The window zoom is remembered.** View › Zoom In / Zoom Out / Actual Size
(⌘= ⌘- ⌘0), and ⌘-scroll: the app reopens at the size you left it at.

## Fixed in alpha.30

**Updating from alpha.24 to alpha.29 failed** with "The update package is not
shaped like this app", and then "ENOTEMPTY: directory not empty" when you tried
again. Inside Electron, the file system treats every `app.asar` file as a folder.
That is how the app reads its own code, but it meant the updater could not see
the `app.asar` in the package it had just unpacked, and could not delete it
afterwards. The updater now reads the disk as it really is. A new check runs it
inside the real Electron, where the bug showed up, rather than in plain Node,
where it could not.

Versions 24 to 29 cannot install the new small packages. They now download the
full package instead, which they can install, just once. **If you already saw
the error**, delete the leftover folder first, then choose **File › Check for
Updates…**:

```sh
rm -rf ~/Library/Application\ Support/zyvro-desktop/updates
```

Or install this version from the `.dmg` as usual. From alpha.30 on, updates
download only the latest small package, however many versions behind you are.

## Fixed in alpha.29

- **The last change to a workflow could be lost.** The graph editor saves on its
  own about a second after you stop editing. Closing its tab or quitting the app
  within that second cancelled the save. Closing now waits for it to finish,
  usually about a second. If the save fails, the app asks before closing.
- **Closing the folder, or opening another one, threw away unsaved files**
  without asking. It now asks the same question as closing their tabs: Save,
  Don't Save, or Cancel.

## New in alpha.28

**Split the terminal**, as in VS Code: the new button next to **+**, **View › Split
Terminal** (⌃⇧5 / Ctrl+Shift+5), or ⌘\ (Ctrl+\) while you are typing in the
terminal. It opens another shell beside the one you are looking at, in the same
tab, and the tab is named after each of its shells. Click a shell to type in it.
Closing one leaves the others running, with their history.

## New in alpha.27

**Side-by-side editors (⌘\ / Ctrl+\).** View › Split Editor opens the current file in
a second group on the right. It is the same document on both sides, as in VS
Code: what you type on one side appears on the other, and there is a single set
of unsaved changes. Or drag a tab onto the right half of the editor. The right
group has its own tabs. Closing one there (its × or ⌘W) only closes that view;
the file stays open on the left. Drag the divider to resize (double-click resets
it). ⌘S, ⌘W, ⌘F, Go to Line and the status bar act on the side you last clicked,
which is marked by a blue line above its tabs.

## New in alpha.26

**Recent files.** File › Open Recent now lists the files you had open in this
project above the recent projects, as in VS Code, and Go to File (⌘P) offers them
as soon as it opens, even after a restart. Each project keeps its own list. A
deleted file drops off the list, and Clear Recently Opened empties both lists.

## New in alpha.25

**Drop any file from your desktop onto the window to open it**, as in Cursor and
VS Code, even when it is not in the project. It opens in its own tab, you can
edit it, and ⌘S saves it where it lives. Drop several files and each gets a tab.
A file that belongs to the open project opens in the same tab the file tree would
use. **File › Open File…** does the same from a dialog.

A binary file (or one too large, or in an encoding the editor does not read) is
not opened as text straight away, since saving it would damage it. The editor says
so, as Cursor does, and **Open Anyway** opens it regardless. Images still show as
images.

The window can only open files outside the project that you dropped on it or
chose in the dialog. Any other path on your disk is refused, even if something
asks for it by name.

## New in alpha.24

**Updates install themselves.** When a new version is out, click **Update** and
then **Restart to update**. Zyvro Studio closes, installs the new version in place
and opens again. There is no disk image to open and nothing to drag. Only the
part that changed is downloaded: the app's own code and engine, a fraction of the
full package, never Electron again unless Electron itself changed. Skipping
several versions still takes one download. If you cancel the quit because of
unsaved files, nothing is installed, and the update waits for the next time you
quit.

On a Mac this needs the app to be in a folder you can write to, such as
Applications. An app opened straight from Downloads runs from a read-only copy,
and there the disk image still opens as before. On Windows, when Electron changes,
the full installer runs silently in the background.

This version still installs the old way, one last time. From this version on,
updates apply themselves.

## New in alpha.23

**Format Document (⇧⌥F / Shift+Alt+F)** uses the editor's built-in formatters:
TypeScript, JavaScript, JSON, CSS, SCSS, Less and HTML. For other languages it
changes nothing. The new **Format on save** setting (Settings › Files) formats the
file when you save it yourself; auto save never rewrites what you are typing.

## New in alpha.22

**Type to search in the file tree.** With the tree focused, type the start of a
name to jump to it, as in Finder and VS Code. Press the same letter again to move
to the next name that starts with it.

## New in alpha.21

**Breadcrumbs above the editor.** The open file's path, one segment per folder,
with its file icon. Click a folder to open Go to File limited to that folder.

## New in alpha.20

**Problems (⇧⌘M / Ctrl+Shift+M).** The errors and warnings in your open files,
grouped by file, most serious first; click one to go to its line. A counter at the
bottom of the window shows how many there are, as in VS Code. Noise is kept out:
the editor sees one file at a time and not your `node_modules`, so "Cannot find
module" for every package import is left out, and the real mistakes stay visible.

**Go to Symbol in Editor (⇧⌘O / Ctrl+Shift+O)** lists the file's functions,
classes and variables to jump to, and **Go to Line (⌃G)** is in the Go menu and
the command palette.

**TypeScript understands JSX in `.tsx` files.** Each editor now knows the name of
its file, so a React component is no longer full of red underlines on every tag.

## New in alpha.19

**Select several files in the tree**, as in the Finder and VS Code: ⌘-click
(Ctrl-click on Windows) adds or removes one, Shift-click takes everything between.
Drag the selection to move it into a folder, onto the agent's message box, or
onto the terminal, which writes every path. Delete moves the whole selection to
the trash after one question. A plain click still opens a file; building up a
selection does not open ten tabs.

## New in alpha.18

**Zyvro Studio tells you when a newer version is out, and installs it.** A little
after it starts, and every few hours after that, the app asks GitHub for the
latest release. When there is a newer one, an **Update to …** badge appears at the
right of the status bar. It opens a dialog with the version, a link to what
changed, and a download button with a progress bar. The download is checked
against the SHA-256 published with the release, and a file that does not match
is deleted rather than installed. **File › Check for Updates…** asks straight
away. Automatic checks can be turned off in Settings.

Installing: on Windows the installer starts and the app closes so it can replace
its files. On a Mac the disk image opens; drag Zyvro Studio onto the copy in
Applications to replace it. The checksum proves the file arrived whole, not who
made it: the installers are still unsigned, so macOS and Windows warn about them,
as they did for the version you are running.

## New in alpha.17

**Open the agent in the terminal.** A new button at the top of the agent panel
starts the session's CLI (`claude`, `codex` or `qwen`) in the terminal, in its own
full-screen interface, and continues the same conversation you started in the
panel. The terminal opens if it was hidden.

**Clear the terminal** with ⌘K on a Mac, as in Terminal.app and VS Code, or with
**Clear Terminal** from the command palette. Ctrl+K elsewhere is left to the
shell, which uses it to delete to the end of the line.

## Fixed in alpha.17

- **Shells you closed came back.** Closing a restored shell did not remove it
  from what the project reopens, so hiding and showing the terminal, or quitting
  and relaunching, brought it back. Closing a shell with its × now removes it
  for good.
- **Quitting sometimes lost the shells you wanted back, or kept old ones.** The
  shells were saved twice on quit, and whichever write finished last won,
  sometimes an empty list. They are now saved once, and before the app exits.
- **A shell opened in a subfolder was not saved**, and a restored shell's
  history disappeared at the second reopening. Both are kept now.
- **Sending something to a hidden terminal did nothing**: "Open in terminal"
  from the file tree, for example. The text now waits for the shell to start.

## New in alpha.16

**Markdown preview (⇧⌘V / Ctrl+Shift+V)**, as in VS Code, or the **Preview**
button at the top right of any Markdown file. It opens in its own tab and follows
what you type, before you save. The same shortcut takes you back to the text.
HTML inside a Markdown file is shown as text, never run, so a README from
somewhere else cannot put anything into the window.

## New in alpha.15

**Git in the editor's margin.** As in VS Code, the gutter beside the line numbers
shows what changed since the last commit: a green bar for added lines, a blue
bar for modified ones, and a small red triangle where lines were deleted. The
same marks appear along the scrollbar, so you can find your changes in a long
file. They follow your typing and refresh after a commit or a checkout. It works
when the project is a subfolder of a larger repository, and it stays out of Git
Output, which remains a log of what you ran.

## New in alpha.14

**Click a file path in the terminal to open it at that line.** Compiler errors,
failing tests and stack traces all say where to look: `src/app.ts:12:5`,
`src/app.ts(12,5)`, Python's `File "app/main.py", line 12`, the absolute paths
in a Node stack trace. They are now links, underlined when you point at them,
that open the file in the editor with the cursor on the line and column. Only
paths that name a real file in the project become links, so `e.g.` or `v1.2.3`
stay plain text, and web addresses still open in your browser.

## New in alpha.13

**Settings (⌘, / Ctrl+,).** Font size, tab size, spaces or tabs, whether to
follow a file's own indentation, word wrap, the minimap, line numbers (including
relative), and whitespace rendering. Every change applies to the open editors
straight away. They are kept on this computer; a font size is not something you
commit. The page also links to Providers and API keys.

**Auto save**, off by default as in VS Code: after a delay you choose, or when
the editor loses focus (another tab, another panel, another application).

## New in alpha.12

**An icon for every kind of file**, as in VS Code and Cursor: the TypeScript,
React, Go, Python or Docker logo, a green `package.json`, a flask for a test file,
and folders drawn after what they hold (`src`, `components`, `tests`, `docs`,
`.github`). They are in the file tree, on the editor tabs and in Go to File.

The icons are [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme)'s,
the most installed icon theme for both editors, used under its MIT license; the
notice ships with the app in `THIRD-PARTY-NOTICES.md`.

## New in alpha.11

**Git in the file tree.** Changed files are colored and carry their letter at the
right, as in VS Code: **M** modified, **U** untracked, **A** added, **D** deleted,
and conflicts in their own color. A folder that contains changes gets a dot in
the most serious color among them, so you can see where you have been working
without unfolding everything or opening the Git panel. It works when the project
is a subfolder of a larger repository too.

**Tabs behave like VS Code's.** A file you only looked at opens as a preview,
in italics, and the next file you open replaces it. Double-click the tab (or the
file in the tree) to keep it. Editing a file keeps it too, even after you save;
before, a saved file went back to being a preview and the next click in the
tree replaced it. **Drag a tab** to reorder the tab bar.

## New in alpha.10

**The file tree follows what you are looking at.** Open a file from Go to File,
from a search result or from the agent, and the tree unfolds down to it and
points at it, as in VS Code. **Collapse Folders** (the new button in the tree's
header) folds everything back.

**The file tree works from the keyboard.** Click in it, then: up and down move
between rows; right opens a folder, then steps into it; left closes a folder, or
goes up to the parent; Enter opens a file or toggles a folder; **F2** renames;
**Delete** (or ⌘⌫ on a Mac) moves to the trash, after asking.

Moving a file to the trash also closes its tab, unless the tab has unsaved
changes: those stay open, since that text now exists nowhere else.

## New in alpha.9

**Command Palette (⇧⌘P / Ctrl+Shift+P).** Every command in the app's menus, one
fuzzy search away, with its shortcut beside it: type `>` and a few letters
(`>togterm` for Toggle Terminal, `>zoom` for the zoom levels). It is the same
box as Go to File, as in VS Code: delete the `>` to search files instead.

The palette reads the menu itself rather than keeping its own list, so a command
and its shortcut are only ever written in one place.

**The editor in the status bar.** The cursor's line and column (and how much is
selected), the indentation, the line endings and the language of the file in
front of you, at the right of the status bar, as in VS Code. Each one is a
button: the position opens Go to Line, `LF`/`CRLF` switches the file's line
endings, and the indentation lets you choose spaces or tabs and their width.

**Right-click a tab** for Close, Close Others, Close to the Right, Close All,
Copy Path, Copy Relative Path, and Reveal in Finder (File Explorer on Windows).
Closing several modified files asks once for all of them, not once per file.

**A file you edit back to what is saved is no longer "modified".** Type a
character and delete it, or undo all the way: the dot on the tab goes away, as in
VS Code, and closing it no longer asks about changes that are not there.

## New in alpha.8

Drag and drop, the way VS Code and Cursor do it.

- **Drop files and folders from the Finder or Windows Explorer onto the file
  tree** to copy them into the project. Drop on a folder to put them inside it,
  on a file to put them beside it, or on the empty space to put them at the
  root. Nothing is ever overwritten: a name that is taken gets a free one
  (`notes 2.txt`), and the originals stay where they were.
- **Drag a file or folder inside the tree to move it.** Hold Alt (Option on a
  Mac) to copy instead. A collapsed folder opens when you hover over it, so you
  can drop three levels down without letting go. A folder cannot be dropped
  into itself; the tree does not light up when you try.
- **Open tabs follow the file.** Moving or renaming a file that is open in a tab
  keeps the tab, with its unsaved changes. Before, the next save would have
  written the old path back to disk.
- **Drop a folder on the window to open it as the project.** If a project is
  already open, the app asks first and says how many unsaved files would be
  lost.
- **Drop a file from the project onto the editor to open it in a tab.**

**Go to File (⌘P / Ctrl+P).** Type a few letters of a file's name and press
Enter, like in VS Code: `edarea` finds `EditorArea.tsx`, `pan/term` finds
`panels/TerminalPanel.tsx`. With nothing typed it lists your open and recently
closed files. Add `:42` (or `:42:7`) to jump to a line, which is what you copy
from a stack trace.

## Fixed in alpha.8

Four ways to lose work without being asked.

- **⌘S (Ctrl+S) saved every open file, not just the one in front of you.** Every
  editor listened to the menu's Save, and hidden tabs stay mounted, so a file
  opened an hour ago was written back over whatever had changed it since. Save
  now writes the active tab only. **Save All** is its own command, ⌘⌥S
  (Ctrl+Alt+S).
- **Closing a modified tab threw the changes away.** It now asks: Save, Don't
  Save, or Cancel. If saving fails (a full disk, a read-only file), the tab
  stays open with its changes.
- **Closing the window or quitting with unsaved files lost them.** The app now
  asks first, with Save All, Don't Save and Cancel.
- **⌘W closed the whole window**, with the project, its shells and the running
  agent. ⌘W (Ctrl+W) now closes the editor tab, as in every editor. Closing the
  window moves to ⌘⇧W (Ctrl+Shift+W).

Also new: **Reopen Closed Editor** (⌘⇧T / Ctrl+Shift+T) and middle-click to
close a tab.

The Windows installer is back. alpha.7 has none: a test used a fake engine that
Windows cannot start, and the Windows build stopped there.

## New in alpha.6

**A browser, inside the IDE, that the agent drives.** A page with its own
session, in a panel beside the code — so an agent checking its work never
touches the browser where you are signed in to everything. It opens a URL,
reads what is on the page, clicks, types, waits for text to appear, scrolls,
runs an expression, reads the console and the failed requests, and takes a
screenshot. Several pages at once, each named, each with its favicon in the
sidebar.

Right-click and **Inspect**, and Chromium's own developer tools open *under the
page*, on the element you pointed at: Elements with the live DOM, Console,
Network, Application with its cookies and its storage. Not an imitation and not
a second window to lose behind the others — the app is Chromium, so these are
its own tools.

**The agent can write, and you say how much.** Four levels, next to the
message box: read-only, ask before each change, the whole workspace, or
everything. *Ask* shows a card naming the tool and what it would do, with
Allow and Deny — the agent waits for you instead of stalling. The choice is
remembered per project, so a folder you set to one level opens at that level
next time, and the default is the whole workspace: an agent that cannot write
in the project you opened for it is an agent you have to argue with.

**Any agent you start in the terminal gets this project's tools.** Type
`claude` or `codex` in the shell and it comes up already knowing this project's
workflows, because the shell hands it the MCP servers on the way in. The port
and the token change at every start; nobody should have to go looking for them.

**Search and replace, across the project or inside one file.** ⇧⌘F searches
every file in the folder — plain text, whole word, or a regular expression with
`$1` in the replacement — narrowed by the usual globs. Replace one occurrence,
all of them in one file, or all of them everywhere; the button says how many and
in how many files before you touch it. ⌘F stays in the file you are reading. What
gets replaced is what you were shown: each passage is checked against the file
again, and one that moved since the search is skipped rather than overwritten.
Arrow-up in the search box brings back what you searched before.

**Photograph a panel, and hand it to someone.** Click the camera, then the panel
you mean: the app knows where its own panels are, so the image stops at their
edges instead of a rectangle you dragged by hand, and the selection frame is not
in the picture. Then it asks what to do with it — keep it here, or upload it to
your Zyvro account and copy a public link.

**Suggestions in the editor, off until you turn them on.** Grey text at the
cursor, from a model of your choosing, and completing code is treated as its own
job rather than a flavour of text generation: it has its own list of providers,
because a chat model answers a sentence where the editor wants three characters.
A model on your own machine is usually the right one.

**Video nodes.** Text to video, on Veo through the Gemini API or on FLUX 3 Video
at Black Forest Labs, with an image on the input to open the shot. Resolution and
duration are settings on the node rather than a hidden default, because video is
the one thing here billed by the second and the price per second climbs with the
resolution. What one backend cannot do it refuses by name — Veo has no QHD step —
rather than quietly rendering something smaller than you asked for at the price
you asked for.

**Runtime inputs are named where you can see them.** The editor says which nodes
a run can fill by name, so a workflow you drive from the API or from an MCP tool
tells you what it expects instead of failing on a key nobody wrote down.

## Fixed in alpha.6

**The developer tools opened empty.** Elements, Console, Network — the right
panel, all eight tabs, and nothing in any of them. Electron does not bridge its
inspector to a `<webview>`, so the tools were connected to nothing at all. They
are drawn in a native view now, which is the documented path and the one that
works.

**A screenshot photographed its own overlay.** The selection frame and "Click a
panel · Esc to cancel" were in the image: the overlay was dismissed and the
capture taken in the same tick, before the screen had been redrawn.

**And then it left a hole where the devtools were.** `capturePage` renders a
window's HTML, and a native view is drawn on top of it rather than inside — so
photographing the browser panel with the tools open produced a picture that
looked normal and was empty exactly where you wanted to look. The capture now
composes the native views back in.

**Errors arrived with their plumbing.** "Error invoking remote method
'shots:share': Error: Sign in to publish to the store." The sentence was written
to be read; the wrapper in front of it named a channel nobody needs to know, and
made a clear instruction look like a crash.

**A cached run could replay the wrong result.** A workflow driven by node id
rather than by input name folded the old value into its fingerprint, so a second
run with a different input was answered from the cache.

**A Black Forest Labs key you had pasted never reached a run.** The panel said
"Connected" — it reads what is stored — and the run said no key was configured,
because the step that folds a stored key into a run's configuration did not name
this one. Both statements were true and nothing connected them. Image nodes on
your own FLUX key were affected too; only the platform's key, which arrives by
another road, ever worked.

**Smaller things.** The shell greeted you in French in an English app. The agent's
message box overflowed its panel and left no room to type. Store thumbnails were
drawn by a copy of the web app's component instead of the component.

## New in alpha.5

**Models that never leave your machine.** Ollama on this computer, LM Studio,
and any other server speaking the OpenAI chat API are providers now, for text
generation and for vision. They are configured by an address rather than by a
key, so the panel asks for one and fetches the model list from the server
itself — what is installed is your business and changes whenever you pull
something new. Asking a question about an image is the call where sending it
away is the whole cost, and a model on your own machine is the only way not to.

The same for images: any server speaking the OpenAI images API can back an
image node, generation and editing both. Editing used to be Gemini's alone on
the reasoning that it had no equivalent elsewhere. It has.

**Providers are grouped by what they do.** Image generation, vision and text
generation are three headings rather than two, because a provider that draws an
image cannot always read one — and when you have more than one for a job, you
say which is tried first.

**The agent panel.** Several agents at once, each in its own tab with its own
session; the session survives closing the app, so a conversation picks up where
it stopped. A model picker that shows the default it would have used. Images
you attach are handed to the CLI, which can actually open them. And what the
agent is doing is shown as it does it — the file it is reading, the command it
is running — rather than a spinner until it finishes.

**Workflows move between projects.** Import from another project on this
machine, share one by private link, and find everything you have put online
under *My workflows*.

**Images in the chat.** Paste, drop or pick one, and ask about it.

## Fixed in alpha.5

**Every image a run produced showed as broken.** The app loads media from the
engine it started, on a port it only learns at launch, and the address being
built still carried the placeholder port — so generated images, workflow
thumbnails and chat attachments all pointed at nothing. A resolver for exactly
this existed and had no callers: every component used the shared one, which is
the point of sharing them. There is one function now, and a check in the build
that asserts the address it produces is the live port.

**Runs were sent to a backend you never configured.** Each router ended with a
fixed name, so somebody running LM Studio and holding no key at all was told to
go and get a key for a service they had never asked for. A rule that names
something usable is still obeyed; one that names something unusable now gives
way to what you actually have. Two things it was hiding: an installed `claude`
CLI was quietly elected as the default text backend — spending your
subscription because a binary exists is your decision, not ours — and every
install claimed to have an Ollama, because the default address was being counted
as a credential.

## Fixed in alpha.4

**The agent could not find `claude` or `codex`.** Installed from the `.dmg` and
launched from the Finder, the app reported the CLI you use every day as "not on
your PATH" — true, and useless: it was on yours, and the app could not see it.

macOS launches an app from the Finder through launchd, which reads no shell
profile at all: no `.zshrc`, no `.zprofile`. The process starts with the system
default PATH, and everything a package manager or version manager installed is
missing from it. These two CLIs commonly live in `~/.local/bin`, which is
nowhere in that list.

The app now asks your login shell what its PATH is and adopts it, and when a
tool is still missing it asks `npm` and `brew` where they put things rather than
guessing. On Windows it also looks for the extension, because the thing called
`claude` there is `claude.cmd`, which cannot be started without a command
interpreter.

This survived every test for one reason worth admitting: the app was always
launched from a terminal during development, where it inherited the right PATH.
The check that covers it now reproduces the Finder's environment instead.

## New since alpha.1

**Source control.** A Git panel laid out the way editors lay it out: the message
box above the button, staged and unstaged in their own groups, the status letter
in the right-hand column, and the actions on the row you are pointing at. It
talks to the `git` on your machine rather than to a reimplementation, so what it
shows and what a terminal in the same folder shows cannot disagree. Stage,
unstage, discard, commit, branch, stash, tag, remotes, pull, push, and a
side-by-side diff on any changed file. `Show Git Output` keeps every command and
what git said back, which is the honest answer when something fails for a reason
no panel could have phrased.

**Generate a commit message.** A button in the message box reads the staged diff
and writes a subject line, using the `claude` or `codex` already installed on
your machine — one-shot, no tools, no MCP. Nothing goes to a server of ours and
there is no key to add. If neither CLI is installed, the button is not there.

**Two modes.** *Dev* is an editor: tabs, a shell underneath, the agent beside
you. *AI* is the agent: it takes the middle, there is no shell, and nothing is
open. Opening a file is what says you want to read it yourself, so that is when
the agent steps aside to the right.

**Signed packs.** A publisher's key is generated on their own machine and stored
only sealed under their password, which never reaches the server. Installing
verifies the signature, writes the key down the first time, and refuses the day
it changes — the same bargain SSH makes with host keys, and for the same reason.

**A free daily allowance** on the hosted store: ten image runs and ten model
calls a day per account, so a workflow you copy runs before you have added any
credential of your own.

## What is in it

- The graph editor from the web app, hosted in an editor tab
- Read File and Write File nodes that act on the open project
- An agent panel running your own CLI, with this project's Zyvro tools over MCP
- Git, with a diff view, in a panel beside the file tree
- Node packs written in Lua, sandboxed: no filesystem, no network, no processes,
  with a deadline, a memory ceiling and a model-call budget
- A store for nodes and workflows, where installing a workflow pulls the nodes
  it needs

## Known limits

- Image nodes need a Google AI Studio or Black Forest Labs key once the free
  daily allowance is spent
- Video nodes need one of those two keys from the start: there is no free
  allowance for video, and both backends bill by the second
- The app has no self-updater, and the engine now ships inside it rather than
  updating separately: a new engine means a new app
- Nothing in the store is reviewed. Packs are signed now, but a signature says
  who published something, not that it is safe — read a pack's Lua before
  installing it; the app puts that one click from the listing
- Publish to GitHub is not in the Git panel, and neither is an interactive
  rebase or merge: `pull` is fast-forward only rather than leaving a repository
  half-way through something this panel cannot finish
