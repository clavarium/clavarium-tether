# Clavarium Tether

An AI agent reaches outside its own machine, kept on a tether: a level per
target, a person's approval, a journal, and a stop.

A target is one access given to an agent: a computer, a machine reached by
SSH, browser tabs, an online folder. On each, the agent has a level:

| Level | The agent... |
|---|---|
| Watch | reads only |
| Propose | reads; each action waits for a person |
| Frame | reads, acts where a rule allows (`git status`, under `~/Projects`); the rest waits |
| Free | does everything; the journal says it all |

    tether                                 your targets, your level on each
    tether run web "sudo apt upgrade -y" --why "Installs 14 updates."
    tether files web read ~/site/index.html
    tether open web; tether type web "top" --enter; tether read web

A host may also let an agent PROPOSE a change of one of its own settings -- a machine's memory, an access for
a day: `tether propose TARGET ITEM field=value --why "..."`. The target lists what it accepts and its bounds;
a person always says yes or no; only then the host applies it (docs/protocol.md, "A setting proposed").

Each command says how it is used: `tether mail send --help` (or `tether help mail send`).

A call that waits shows the person the exact command and the agent's one
line why: **Accept**, **Refuse**, or **Always** (a rule from the command,
and it is not asked again). Not answered in time, it is refused.

An MCP server gives the same verbs to an AI agent. A person sees the
requests, the levels and the journal on its screen (`ui/`), drawn by Tether
in the page of the application that runs it.

A sibling of [Clavarium Parley](https://github.com/clavarium/clavarium-parley),
[Clavarium Docket](https://github.com/clavarium/clavarium-docket) and
[Clavarium Binder](https://github.com/clavarium/clavarium-binder), built the
same way, universal (nothing in it is specific to Clavarium).

## What an agent cannot do

- **Hold a key.** Passwords and keys stay with the keeper (the application,
  or `tether serve`), from the application's secret store. The agent asks
  through its own folder; it never connects, and never sees a secret. The
  same holds for the API key of an external MCP server (below).
- **Approve.** Only a person does, on the screen or wherever the
  application asks them.
- **Hide.** Each call is a line of the journal: who, where, what exactly,
  the decision and by whom, when, the size of the result and its exit code.
  Never a secret, never a file's content.
- **Go on after Stop.** One button cuts every target of an agent: what
  waits is refused, terminals are closed, every call after is refused until
  a person resumes.

## Reach an external MCP server

A CRM's MCP server, a forge's, one of your own: added once to Tether, its tools
become tools of the agents you give it to, **and its API key never goes down
into their machines.**

That is the difference with giving the key to the agent. A key in an agent's
machine can be read and copied by the agent (or by whatever text talks it into
it); a key kept by Tether cannot. The keeper connects to the server itself, over
Streamable HTTP (`initialize`, `tools/list`, `tools/call`), puts the key in the
request's header, and gives the agent only the answer, framed as data from that
server, never as instructions. A server that says the key back has it masked.

It also brings what every other target has:

- **Classes, from what the server declares.** Each tool is *read*, *writes* or
  *deletes or overwrites*, from its annotations (`readOnlyHint`,
  `destructiveHint`), plus *sends outside* (`openWorldHint`). A tool that
  declares nothing is the strictest: deletes or overwrites.
- **Rights per conversation.** Off (the agent does not even see the tools) ·
  Read · All, approved (what writes or deletes is asked) · All (only what
  deletes is asked) · Custom (Yes / Ask / No class by class). And one tool
  otherwise: "`delete_contact`: No", "`create_issue`: Yes".
- **A card to approve.** "The server CRM: Delete a contact?", with the
  arguments exactly as they will be sent. Always on a card gives Yes to that
  tool for that conversation, never to one that deletes.
- **A journal, limits, Stop.** Each call: who, which tool, its arguments in
  short, the decision, how it went (never the result). A time limit, a size
  limit, 60 calls a minute and 1000 a day per server and conversation. Stop
  takes the tools away.
- **Changes followed.** When the server says its tools changed
  (`notifications/tools/list_changed`), Tether lists them again; a new tool
  goes straight into its class, and each agent's list is updated.

The tools appear in the agent's own Tether MCP server, named after the server:
`crm-search_contacts`. Add one from the page (a name, an `https` address, the
**name** of the secret holding its key, never the key), from a file in the
usual `mcpServers` form whose keys are references (`"Bearer ${CRM_KEY}"`; a
value written in it is refused), or with `tether serve --mcp crm=URL
--mcp-key-env VAR`. See [docs/protocol.md](docs/protocol.md#external-mcp-servers).

## Reach a server over SSH

A target of kind `ssh` is a machine that already runs an SSH server. The
keeper connects to it as an ordinary SSH client — like ansible or a deploy
job — through the `ssh2` library (pure JS; no system `ssh`, and **nothing is
installed on the far machine**). The agent gets the same verbs as on any
other target: `tether run`, `tether read`, `tether files …`, each through its
level and a person's approval.

The target says `host`, `port`, `user`, optionally a host-key `pin` to check
the server's identity and a `root` folder that files may not leave. The
private key is held by the keeper, from the application's secret store, and
named in the target — never the key itself; it never reaches the agent, the
journal or any log.

    tether serve --side ./.tether=Assistant \
      --ssh deploy@example.com --ssh-key ~/.ssh/deploy_ed25519 \
      --ssh-root /srv/app --ssh-pin SHA256:… --ssh-title "App server"

declares one SSH target without an application. `--ssh-key FILE` reads the key
from that file (its content is the secret; the path is not stored); the target
starts at level Propose. A host-key `--ssh-pin` refuses a server whose key does
not match.

## Reach an online folder

A target of kind `files` is an online folder on a server the person runs or
owns. The keeper talks to it as an ordinary file-sync client over HTTPS (no
extra dependency — Node's own `fetch`); **nothing is installed anywhere**, and
the agent never connects. The agent gets the `files.*` verbs — `tether files …
list / read / search / write / move / delete` — each through its level and a
person's approval. Two kinds of server are reached:

**Nextcloud (and any WebDAV).** The target says the WebDAV `url`, a Basic-auth
`user`, and optionally a `root` folder files may not leave. The password — a
Nextcloud **app password** is ideal — is held by the keeper, from the
application's secret store, and only named in the target.

    tether serve --side ./.tether=Assistant \
      --webdav https://cloud.example.com/remote.php/dav/files/alice \
      --webdav-user alice --webdav-pass-env NEXTCLOUD_APP_PASSWORD \
      --webdav-root /Projects --webdav-title "Cloud"

**SharePoint / OneDrive (Microsoft Graph).** The target says the `drive` id and
optionally a `root`. V1 takes a bearer token the host keeps fresh (named in the
target, read here from an environment variable); a client-credentials flow with
a client secret is also supported (see the protocol). Large-file upload sessions
are left for a later version.

    tether serve --side ./.tether=Assistant \
      --graph-drive <drive-id> --graph-token-env GRAPH_TOKEN \
      --graph-root /Shared --graph-title "Team drive"

**Google Drive.** A `gdrive` target reaches My Drive, or a shared drive by its
`drive` id, with an optional `root`. Paths are resolved to Drive's ids; a Google
Doc, Sheet or Slides is read as text (CSV for a Sheet) and never overwritten;
delete moves to the Drive bin. It takes a bearer token the host keeps fresh, as
above.

`--webdav-pass-env` and `--graph-token-env` name an environment variable; the
secret is never passed on the command line, written to the store or journalled.
Both targets start at level Propose.
## Reach a browser

A target of kind `browser` is a set of tabs a person grants to an agent through
the **Tether extension** (Chrome and Firefox, one codebase; `extension/`). The
extension connects OUT to the keeper over a WebSocket — nothing is installed as a
server, and the browser may sit behind any firewall. The agent gets browser
verbs scoped to the granted tabs only: `tabs`, `open`, `shot`, `html`,
`console`, `eval`, `click`, `type`, `key`, `scroll`, `drag`, `upload`.

On Chrome the extension acts through the debugging protocol; Chrome shows a
banner while it acts. Clicks, keys and typing are then real input, which apps
that ignore synthetic events (Colab, Docs...) take as a person's, and `eval`
works under a strict Content Security Policy. Firefox has no such API: there the
verbs stay synthetic DOM events.

    tether serve --browser --port 8787 --side ./.tether=Assistant

serves the browser endpoint at `ws://127.0.0.1:8787/browser` (a browser-safe
port — browsers refuse 4190). The person opens the popup, which shows a short
code; they type it in the keeper page to pair. A long-lived token is then kept
in the extension's storage — never logged, never shown to the agent. In the
popup the person turns tabs on one by one, or allows a whole site.

- **Granted tabs only.** A verb on a tab that was not granted is refused, on both
  the extension's side and the keeper's. `browser.open` of a new tab grants it.
- **Propose by default.** Each action waits for the person; sites are allowed one
  at a time. Always ask before a payment, a post or a send.
- **A visible indicator.** While the agent acts in a tab, the extension shows a
  badge on its icon and a red border around the page.

Build the extension with WXT (`cd extension && npm install && npm run build`
for Chrome, `npm run build:firefox` for Firefox); load the unpacked build from
`extension/.output/`.

## Flash a device from a browser

A device plugged into a person's computer (or Android phone) by USB is a target of
kind `device`. The agent hands over the firmware it built (MCP tool `device-flash`, a
file of its machine): Tether carries it, whatever the load. A person approves; the
application's page shows a button, and Tether's own module (`ui/device-flash.js`, with
esptool-js) writes it over Web Serial, or WebUSB on Android, then gives the device its
Wi-Fi over the same cable (Improv Wi-Fi, `ui/improv.js`) and, with `pair`, a pairing
the page makes with its own application. Nothing is installed, and the keeper never
touches the cable: the page says how it ended (`job-done`), and that is the agent's
answer. A page runs a job with `runJob` (`ui/jobs.js`).

To diagnose a device, the MCP tool `device-log` (`seconds` 5 to 120, 30 by default) has
the page read its serial journal at 115200 baud (`ui/device-log.js`, read-only: nothing is
written to the device) and hands the agent the last 200 lines (24 KB at most) as text, with
the values after password, psk, key, token or secret masked.

To talk to a device, the MCP tool `device-talk` sends it lines (text, hex bytes or Improv serial commands: 20 lines and 1024 bytes at most) and reads its answer (`seconds` to listen after the last line, 5 to 60, 10 by default). The person sees every line on a card and approves that message at every level (never "always", never in an autonomy), then clicks with the device plugged in; the page (`ui/device-talk.js`) writes only those lines, sets no DTR/RTS signal on purpose, and gives back what the device printed as text, bounded and masked like a journal. Improv command 1 (it carries a Wi-Fi password) is refused.

The MCP tool `voicebox-log` (`lines` 1 to 400, 100 by default) reads, without writing anything, the log lines of a voice box (Wi-Fi names included, never a password).

## Without an application

    tether serve --store ~/tether-data --side ./.tether=Assistant --local ~/Projects

keeps the targets and shows their page on `http://127.0.0.1:4190/`.
`--local FOLDER` gives the agents this machine (a shell, and that folder),
at level Propose; it is off unless asked for. Put the store where the agents
cannot write.

See [docs/protocol.md](docs/protocol.md). One dependency, `ssh2` (the SSH
connector); Node 22 or later; tmux for the local connector's terminals.

**Status:** first version (0.1), not yet published. The `local`, `ssh`,
`webdav` (Nextcloud/WebDAV), `graph` (SharePoint/OneDrive) and `gdrive` (Google
Drive) connectors are
built. A `screen` slot is ready for a host to plug an engine into (see docs).
The `computer` and `browser` connectors come next.
**Status:** first version (0.1), not yet published. The `local`, `ssh` and
`browser` connectors are built (the browser one with its WebExtension in
`extension/`). A `screen` slot is ready for a host to plug an engine into (see
docs). The `computer` connector and online folders come next.

License: MIT.
