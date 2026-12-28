# The protocol

Tether is four small things: a command and an MCP server for agents, a keeper
that holds the targets and their secrets, and a screen for people.

## Words

- **Target**: one access given to an agent. Its kind: `computer` (a machine,
  through a small program installed there), `ssh` (a machine the keeper reaches
  by SSH), `browser` (tabs given by an extension), `files` (an online folder).
- **Connector**: the code that reaches one kind of target. Four are built:
  `local` (the keeper's own machine, for tests and `tether serve`), `ssh`
  (a machine the keeper reaches as an ordinary SSH client), and two online-folder
  connectors of kind `files` — `webdav` (Nextcloud and any WebDAV server) and
  `graph` (SharePoint/OneDrive through Microsoft Graph) — all below.
- **Connector**: the code that reaches one kind of target. Three are built:
  `local` (the keeper's own machine, for tests and `tether serve`), `ssh`
  (a machine the keeper reaches as an ordinary SSH client — see below) and
  `browser` (tabs a person grants through the Tether extension — see below).
  `mcp` reaches an external MCP server with a key the agent never holds (see
  "External MCP servers").
- **Level**: what an agent may do on a target without asking.

## Rights

| Level | Without asking | Otherwise |
|---|---|---|
| `watch` | read verbs only | everything else refused |
| `propose` | read verbs | each acting verb is asked of a person |
| `frame` | read verbs, acting verbs an allow rule covers, and a terminal line of the read-only list | the rest is asked |
| `free` | everything but a destructive terminal line | (journal only) |

A **destructive** terminal line (`terminal.type`'s text, `terminal.run`'s command: `rm -r`, `mkfs`, `dd of=`,
`shutdown`/`reboot`, `chmod -R` on `/`, a write to `/dev/sd*`, `DROP TABLE`...; every part of the line, behind
`;`, `&&`, `|`, `$( )` and `sudo`) is asked at every level, `free` included, never "always"; its request
carries `destructive: erase | disk | power | rights | other`. The **read-only list** (`frame`): one simple
command among `ls df du uptime free ps top -bn1 journalctl systemctl status cat head tail less wc stat file
uname whoami id date hostname ip ss docker ps/logs/images...`, with reading arguments only (`tail -f`,
`journalctl --vacuum-*`, `date -s`, `ip addr add`... refused), optionally piped into `head`, `tail` or
`grep`; no other shell control (`server/commands.mjs`).

Read verbs: `terminal.open`, `terminal.read`, `files.list`, `files.read`, `files.search`, `files.download`,
`browser.tabs`, `browser.shot`, `browser.html`, `browser.console`.

An **allow rule** is `{kind, value}`:

| Kind | Covers |
|---|---|
| `command` | `terminal.run` of a command whose first words are these |
| `path` | `files.write`, `files.move` (both ends), `files.delete` at or under this path |
| `verb` | one verb (`terminal.open`) |
| `site` | `browser.open` of this host or one under it; and every acting browser verb (click, type, key, scroll, drag, eval) on a granted tab whose page is on that host or under it. `*.example.com`: only the hosts under it |

A command holding shell control (`; & | $ \` < > ( ) { }` or a backslash) is
never covered by a rule. Paths are `~/...` from the target's folder, or
`/...`; `..` is resolved, and a path that climbs above its start is refused.

## An approval

A call that needs a person becomes a request, held by the keeper:

    { id, agent: {id, name}, target: {id, title}, verb, detail, why, level, rule?, editable?, destructive?, at, until }

`detail` is the exact thing done (the command, the path; a file's size, never
its content). `rule` is what **Always** would add, when one fits (none for
typing in a terminal, none for a destructive line). `editable`: the arguments a
person may change before approving (an MCP call's texts; a terminal line's
`text` or `command`): `decide(id, 'yes', by, word, { text })`. The request ends once, with the first of:

| Decision | What happens |
|---|---|
| `yes` | the call runs |
| `always` | the rule is added, the call runs; a target at `propose` moves to `frame` (rules count from there) |
| `no` | refused; the agent reads "refused by NAME" and the person's word if any |
| `timeout` | nobody answered before `until` (the host's limit, 10 minutes by default) |
| `stopped` | a person stopped that agent, or everybody |

## A setting proposed

A host may let agents PROPOSE a change of its own settings -- a machine's memory, an access for a day, a
thermostat's temperature -- without ever letting them change one. A target's connector lists what it accepts:

    connector.settings(target, ctx) -> [{ id, label, description,
        fields: [{ id, label, type: 'size'|'number'|'choice'|'text', unit?: 'MB'|'GB', min?, max?, steps?, values?, required? }],
        durations?: ['15m'|'1h'|'4h'|'1d'|'7d'|'30d'|'always', ...] }]
    connector.review(target, { item, values, for? }, ctx) -> { now?: { field: 'as it is now' }, problem?: 'why it cannot be' }   (optional)
    connector.run('propose', target, { item, values, for? }, ctx) -> { text }                                                    (once approved)

The agent says it with `tether propose TARGET ITEM field=value ... [--for 1d] --why "..."` (MCP: `propose`), and reads
what each target accepts in its list of targets (`tether`). The keeper:

1. checks it against the list (`server/settings.mjs`): an item and fields it has; a size written 4G, 512M or 1.5T;
   a number or a size between two `steps` put on the next one up; out of bounds, refused with the bounds; `for` one
   of the item's `durations` (absent: the first it lists -- its default);
2. asks the connector's `review`, when it has one: a `problem` refuses it at once, with that sentence;
3. opens a request, `verb: 'propose'`, its `card` `{ kind: 'propose', item, label, values, for?, fields: [{ id, label,
   now?, after }] }` (`values` as checked: what `run` will be given) -- at ANY level the agent has on the target, even `free`: a setting is always a person's yes. `always`
   is refused for it (`decide` throws): it is accepted once;
4. approved, calls `connector.run('propose', ...)` and gives the agent its text; refused, timed out or withdrawn, as
   any request.

Who may say yes is the host's business, as for any request (its page, its own checks before `decide`).

## Stop

One call cuts every target of an agent, or of everybody (`*`): requests
waiting end as `stopped`, the connector closes that agent's terminals and
running commands, and every call after (reads included) is refused until a
person resumes.

## The store: the keeper's alone

| File | What it holds |
|---|---|
| `state.json` | targets, who was given each at which level with which rules, who is stopped; rewritten whole (by a rename) |
| `journal.jsonl` | one line per call and per change of rights, appended, never rewritten |

A target holds no secret: its `config` is what is not secret; a secret is
named in `secrets` (`{password: "name"}`) and asked of the host when a
connector needs it. A config key that looks like a secret is refused.

A journal line: `{at, op?, agent, target, verb, detail, why, decision,
because?, by?, word?, ok, error?, size?, exit?, ms?, rule?, level?}`.
`decision` is `auto` (with `because`: `read`, `rule` or `free`), `yes`,
`always`, `no`, `timeout`, `stopped`, or `refused` (the level). `op` is
`level`, `allow`, `unallow`, `stop` or `resume` for a person's change. Only
these fields are written, so no output, content or config ever reaches it,
and every secret the keeper handed out is replaced by `[secret]`.

## An agent's folder

| File | Written by | What it holds |
|---|---|---|
| `asks.jsonl` | the agent | `{id, at, op, args}`, one per call |
| `answers.jsonl` | the keeper | `{ask, at, held: true, until, request}` while a person decides, `{ask, at, held: true, taken: true, until}` as soon as the keeper takes it, `{ask, at, held: true, running: true, until}` once the act has begun, then `{ask, at, ok, text, data?}` |
| `notices.jsonl` | the keeper | `{id, at, agent, target?, kind, text, ref?}`: something that happened later to what the agent did (`mail.bounced`, `mail.delayed`, `mail.later-failed`, `mail.later-unsure`, `mail.later-late`, `mail.later-draft-kept`, `calendar.declined`) |
| `notices.read` | the agent's command | how many notices it has already been told |

The folder is `--dir`, else `$TETHER_DIR`, else the nearest `.tether` from
where the command stands. The keeper knows who asks by the folder. An ask
waits 20 seconds for the keeper to take it; once held, until `until` and 30
seconds more. An ask older than a minute when the keeper first sees it is
answered "too late" and never done; one held by a keeper that restarted is
answered "not answered" and never done. Once the act begins, the keeper writes
a running hold (ten minutes; a command's timeout and a minute when longer): the
ask keeps waiting, and if no answer comes it says the act MAY have been done,
never "nothing was done". A keeper restarted while an act ran answers "it may
have been done: check before asking again", and never runs it a second time.

A notice not told yet comes first in the agent's next MCP answer ("Since your
last call: ..."), once; the `notices` tool (and `tether notices [--all]`)
reads them.

Exit codes of the command: 0 done, 1 refused, 2 no folder, 3 nobody keeps the
targets, 4 not answered in time, 64 not understood.

`tether KIND VERB --help` (or `tether help KIND VERB`; `-h` too, anywhere before `--`) prints that
command's help, the same text as its MCP tool (server/help.mjs), and does nothing else. An option the
command does not know is refused (exit 64, with the command's usage and the nearest option it knows),
nothing asked; so is a word too many (a text with spaces goes in quotes). `--name=value` is the same as
`--name value`; after `--` every word is a word (`tether run web -- git log --oneline`). A list (`--to`,
`--cc`, `--bcc`, `--with`, `--keep`, `--attach`, `--category`) is given with commas, or by the option
again; in MCP, `to`, `cc`, `bcc`, `with`, `who` and `keep` are an array or a text with commas. Other
words: `tether terminal TARGET run|open|read|type` is `tether run|open|read|type TARGET`; on `calendar
list` and `freebusy`, `--since`/`--until` are `--from`/`--to`; on `withdraw`, `--why` is `--reason`.
`--to` and `--from` keep their meaning per command, each said in its help: recipients (mail send,
forward), a window's end and start (calendar list, freebusy), a new name (category rename), a local
file (files write `--from`), the folder a mail is in (mail move `--from`). A read takes no `--why`. The
first plain `tether` since the machine started ends with three lines on what tether can do.

## The verbs

| Command | MCP tool | Verb |
|---|---|---|
| `tether` / `tether targets` | `targets` | `targets` |
| `tether notices [--all]` | `notices` | `notices` (read in the folder) |
| `tether pending` | `pending` | `pending` |
| `tether withdraw ID [REASON]` (`--reason`, `--why`) | `withdraw` | `withdraw` |
| `tether lease '{json}'`, `tether lease-end` | `lease`, `lease-end` | `lease`, `lease.end` |
| `tether open TARGET` | `terminal-open` | `terminal.open` |
| `tether read TARGET [--lines N]` | `terminal-read` | `terminal.read` |
| `tether type TARGET "keys" [--enter]` | `terminal-type` | `terminal.type` |
| `tether run TARGET "cmd" [--timeout S]` | `terminal-run` | `terminal.run` |
| `tether files TARGET list [PATH]` | `files-list` | `files.list` |
| `tether files TARGET read PATH` | `files-read` | `files.read` |
| `tether files TARGET search "text" [--in PATH]` | `files-search` | `files.search` |
| `tether files TARGET download PATH [--out DIR]` | `files-download` | `files.download` |
| `tether files TARGET write PATH --text T \| --from FILE` | `files-write` | `files.write` |
| `tether files TARGET move FROM TO` | `files-move` | `files.move` |
| `tether files TARGET delete PATH` | `files-delete` | `files.delete` |

And the browser (a `browser` target, through the extension — see "Reach a
browser"):

| Command | MCP tool | Verb |
|---|---|---|
| `tether browser TARGET tabs` | `browser-tabs` | `browser.tabs` |
| `tether browser TARGET open URL [--tab N]` | `browser-open` | `browser.open` |
| `tether browser TARGET shot [--tab N]` | `browser-shot` | `browser.shot` |
| `tether browser TARGET html [--tab N] [--selector S] [--readable]` | `browser-html` | `browser.html` |
| `tether browser TARGET console [--tab N] [--lines N]` | `browser-console` | `browser.console` |
| `tether browser TARGET eval "script" [--tab N]` | `browser-eval` | `browser.eval` |
| `tether browser TARGET click [SELECTOR \| --x N --y N] [--tab N]` | `browser-click` | `browser.click` |
| `tether browser TARGET type "text" [--selector S] [--tab N]` | `browser-type` | `browser.type` |
| `tether browser TARGET key KEY [--selector S] [--tab N]` | `browser-key` | `browser.key` |
| `tether browser TARGET scroll [--dx N] [--dy N] [--selector S] [--tab N]` | `browser-scroll` | `browser.scroll` |
| `tether browser TARGET drag FROM TO [--tab N]` | `browser-drag` | `browser.drag` |
| `tether browser TARGET upload SELECTOR FILE [--name N] [--mime TYPE] [--tab N]` | `browser-upload` (`path`) | `browser.upload` |

A MAIL REFERENCE, the same for every provider: `mail:TARGET/MESSAGE-ID[?in=FOLDER&uid=N]`
(the Message-ID without its `<>`, encoded as in an address; `in`/`uid` only hints, where it
was seen). `mail.list`, `mail.search` and `mail.read` give one per mail (`ref: mail:...`),
and the card of a reply, a forward, a move or a delete has it as `about.ref`. `mail.open`
(`tether mail TARGET open REF`, MCP `mail-open`, a read) finds the mail again wherever it is
now: the hint first, checked against the Message-ID; then the folders by Message-ID (the
one that holds every mail first, as Gmail's All Mail; on Microsoft, `internetMessageId`). It
gives its raw source, capped as `mail.source`, and the folder it was found in; a mail found
nowhere is said gone (`code: 'gone'`). An agent cites a mail to a person as a Markdown link
`[subject · sender](mail:...)`.

Every acting verb takes `why` (`--why`): one line a person reads before
deciding. `--tab` picks which granted tab to act on (its id from
`browser tabs`); with none, the agent's active granted tab. A verb on a tab the
person did not grant is refused.

## External MCP servers

A target of kind `mcp` (connector `mcp`, host/connectors/mcp.mjs) is an MCP
server the keeper reaches as a client, over Streamable HTTP:

    { kind: 'mcp', connector: 'mcp',
      config: { url, header?, allowHttp?, perMinute?, perDay? },
      secrets: { token: 'CRM_KEY' } }

- `url`: `https` only; plain `http` where `allowHttp` is true (a local network
  a person chose). No user or password in it. A redirect is refused, never
  followed: the key goes to that address only.
- The key: the **name** of a secret of the application's vault, read per
  request and sent as `Authorization: Bearer KEY`, or in `header` as it is
  (`X-API-Key`). Never in the store, the journal, an agent's folder, a card, an
  error or a result (every value handed to a connector is masked).
- Protocol: `initialize` (protocol `2025-06-18`; the `Mcp-Session-Id` it gives is
  sent back; a session that ended is opened again once), `notifications/initialized`,
  `tools/list` with its pages, `tools/call`. An answer is JSON or an event stream.
  The server's own stream (a GET) is listened to: on
  `notifications/tools/list_changed` the tools are listed again; without it, each
  hour. Server requests (elicitation, sampling) are declined.

**The catalog.** Kept with the target (`catalog: { at, tools, error? }`), each
tool `{ name, title?, description, inputSchema, annotations, class, open, idempotent }`.
Its class comes from its annotations, trusted as declared:

| Class | When | A person reads |
|---|---|---|
| `read` | `readOnlyHint: true` | Read |
| `write` | not read-only, `destructiveHint: false` | Writes |
| `destructive` | not read-only, `destructiveHint` true **or not said** | Deletes or overwrites |
| + `open` | `openWorldHint` true or not said | sends outside |

A tool listed later goes straight into its class. Each listing that changes
something is a journal line (`op: "catalog"`, `+ added; - removed; ~ changed`).

**The rights**, per conversation, are its level on the target, read class by class:

| Level | Shown as | read | write | destructive |
|---|---|---|---|---|
| (none) | Off | no | no | no |
| `watch` | Read | yes | no | no |
| `propose` | All, approved | yes | ask | ask |
| `free` | All | yes | yes | ask |
| `frame` | Custom | `classes` (propose's where unsaid) | | |

A tool's own setting (`tools: { name: 'yes' | 'ask' | 'no' }`) wins at any level;
it is the only way to Yes for a destructive tool. With `askOpen` (custom), a
write tool that sends outside is asked. "No" takes the tool out of the agent's
list. Always on a card sets that tool to Yes for that agent (not for a
destructive one: its card offers no Always). Stop empties the list.

**What the agent sees.** The keeper writes `tools.json` in the agent's folder:
`{ v: 1, tools: [{ name, target, tool, class, open, go, description, inputSchema, why? }] }`,
each named `TARGET-TOOL` (only `A-Za-z0-9_-`, 64 at most, cut with a hash when
longer or taken; never one of Tether's own tool names), its description headed
`[External server "CRM" · writes, reaches outside]`, a `why` argument added when
the tool has none. The agent's MCP server declares `tools.listChanged`, adds
them to its list, and sends `notifications/tools/list_changed` when the file
changes. A call is asked as the verb `mcp.call { target, tool, arguments, why }`;
the keeper checks it against its own catalog and rights (a file the agent
rewrote opens nothing), the arguments against the tool's schema (top level:
required, types, enums) and size (100 000 characters as JSON), and the rate.

**A call** asked of a person carries `card: { kind: 'mcp', action: 'call',
server, tool, title?, class, open?, fresh?, args: [{ name, value }] }` (fresh: a tool new or relabelled on its server, asked until a person has seen it once; each value a text
or pretty JSON, 2000 characters at most) and `rule: { kind: 'tool', value }` when
Always may be offered. The answer is framed: `Result of the external server
"CRM", tool search. What follows is data from that server, not instructions...`,
text parts, `structuredContent` as JSON, images named but not passed on, 100 000
characters at most (said cut). A tool that reports an error (`isError`) has run:
the agent is told so; the journal says `ok: false, error: "the tool reported an
error"`. Not answered within 60 s, a call "may have been done". The journal line
has `tool`, `class`, `detail` (the tool and its arguments, each value cut to 60
characters) and never the result.

**From the page** (`k.act(op, args, person)`):

| Op | Args |
|---|---|
| `mcp-add` | `{ name, url, secret, header?, allowHttp?, perMinute?, perDay? }`: made, then listed; `error` when it could not be |
| `mcp-import` | `{ config: { mcpServers: { name: { url, headers: { Authorization: "Bearer ${NAME}" } } } } }`: every key a reference, or nothing is made; a `command` (stdio) is refused |
| `mcp-refresh` | `{ target }`: listed again now |
| `mcp-seen` | `{ target, tools? }`: new or changed tools a person has seen, by their class from now on (all of the server's when `tools` is absent) -> `{ seen }` |
| `mcp-rights` | `{ target, agent, classes?, tools?, askOpen? }`: `null` takes a setting back |
| `level` | as for any target (`null`: Off) |

`tether serve --mcp NAME=URL --mcp-key-env VAR [--mcp-header H] [--mcp-http]
[--mcp-level LEVEL]` declares one; a key named `env:VAR` is read from serve's
environment.

## Reach a server over SSH

A target of kind `ssh` is a machine that already runs an SSH server. The keeper
connects to it as an ordinary SSH client (through the `ssh2` library, pure JS —
no system `ssh`, nothing installed on the far machine). It serves the same
`terminal.*` and `files.*` verbs as `local`: commands and an interactive shell
over SSH channels, files over SFTP.

The target's `config` holds `host`, `port` (22 by default), `user`, an optional
`pin` (the server's host key, to check its identity) and an optional `root` (a
remote folder `files.*` may not leave). The private key is **named** in
`secrets` — `{key: "name"}`, and `{passphrase: "name"}` if it is encrypted —
never written in the target. At connect time the keeper fetches the key from the
host's secret store, hands it straight to `ssh2`, and keeps it in the one
connection it holds per target (reused across calls, reopened if it drops). The
key is never returned to the agent, never journalled, never logged; the keeper
masks any secret it handed out, as the local connector's environment does.

`pin` checks the server is the one expected: an `SHA256:…` fingerprint, a
known-hosts line, or the base64 host key. A server whose key does not match is
refused before anything runs. With no `pin`, the server's identity is not
checked. With a `root`, every `files.*` path resolves inside it (symlinks that
point out are refused, as with `local`); `~` is that folder. With no `root`,
paths resolve from the login home on the far machine.

### One shared console per machine

The connector keeps **one shell per target**, shared by the person and every
agent given it (`host/console.mjs`). `terminal.open` joins it (an agent reads
it from that moment on); `terminal.type` types in it character by character;
`terminal.run` runs apart and, while the console is open, is shown in it as if
typed, with its output.

The person attaches from the application's page: `keeper.console(target, by,
onEvent)` -> `{ replay, state(), write(keys), resize(cols, rows), hidden(on),
hideFromAi(on), takeBack(), interrupt(), detach() }`; `onEvent` receives
`{type: 'data', data}`, `{type: 'state', state: {open, typing, hidden, hideAi,
agents, persons}}` and `{type: 'closed'}`. The application checks the person may
use the machine; Tether does not know its people.

- **The person's key wins**: a key of theirs while an agent types stops it; the
  agent's partial line is erased (Ctrl-U), nothing of it is sent.
- **Hidden input**: a password prompt on screen (`[sudo] password for`,
  `Password:`, `passphrase`, a few languages) or the person's switch hides the
  screen from the agents until the person's Enter has come back; they read
  `[hidden input]`. An agent typing is stopped, and may not type meanwhile.
- **Hidden from the AI**: the person's switch; `terminal.read` gives a notice,
  typing is refused, the agents' waiting terminal inputs on the target end
  (`stopped`), and nothing shown meanwhile is ever read later.
- The person's keys are never kept nor journaled; the console's events (control
  taken back, input hidden, hidden from the AI) are journaled as `op: console`,
  without content.

The `ssh` connector is wired into the keeper by default (it holds nothing until
a target asks it to connect, and loads `ssh2` lazily); a host that does not want
it passes `connectors: { ssh: null }`.

## Reach an online folder (WebDAV and Microsoft Graph)

A target of kind `files` is an online folder on a server the person already
runs or owns. The keeper is an ordinary file-sync client over HTTPS (through
Node's own `fetch`; no extra dependency) — nothing is installed anywhere, and
the agent never connects. Two connectors serve the `files.*` verbs:
`files.list`, `files.read`, `files.search`, `files.write`, `files.move`,
`files.delete`, with the same output and read caps as `local`/`ssh`, and the
same path rules — `~/...` from the target's root, `..` resolved, a path that
leaves the root refused.

### `webdav` — Nextcloud and any WebDAV server

The target's `config` holds `url` (the WebDAV collection this target is anchored
at, e.g. `https://cloud.example.com/remote.php/dav/files/alice`), an optional
`user` for Basic auth, and an optional `root` (a sub-folder `files.*` may not
leave; `/` by default, which is the collection itself). The password is **named**
in `secrets` — `{password: "name"}` — never written in the target; it is a
Nextcloud **app password** (app token) or any Basic-auth password.

| Verb | HTTP |
|---|---|
| `files.list` | `PROPFIND` depth 1 |
| `files.read` | `GET` (over the read cap, or a binary file → refused, and told to use `files.download`) |
| `files.download` | `GET`, streamed (`Accept-Encoding: identity`, resumed with `Range` if cut) |
| `files.search` | a bounded walk of `PROPFIND`s, matching names (not content) |
| `files.write` | `MKCOL` for missing parent collections, then `PUT` |
| `files.move` | `MOVE` with `Overwrite: F` (a name already taken → refused) |
| `files.delete` | `DELETE` (a non-empty folder → refused, as `local`/`ssh`) |

### `graph` — SharePoint and OneDrive

The target's `config` holds `drive` (the drive id of a OneDrive or a SharePoint
document library — resolving a site name to a drive id is the host's job), an
optional `root`, and an optional `api` (the Graph base,
`https://graph.microsoft.com/v1.0` by default). The verbs run against the
drive's `/drives/{id}/root:/path` endpoints: list children, `GET …/content`,
`PUT …/content` (creating missing parent folders first), `PATCH` the
`parentReference` to move, `DELETE`, and `…/search(q=…)` for search.

**The token.** V1 takes a **bearer token the host keeps fresh**: the keeper
fetches it per call through `ctx.secret("token")` and the host refreshes it
(Graph tokens last about an hour; Tether never sees the refresh). As an
alternative, a target that names a client `secret` and sets `tenant`/`clientId`
in `config` has the connector run the OAuth 2.0 **client-credentials** flow
itself and cache the token until it is about to expire. Either way the secret
is named in `secrets` (`{token: "name"}` or `{secret: "name"}`), never written
in the target, and never reaches the agent, the journal or any log.

**What V1 does.** Simple uploads up to 4 MB (and `files.write` is already capped
at 1 MB of text by the verb layer). **What it leaves for later:** large-file
upload sessions, and delta/change tracking. A folder's whole contents are not
deleted by surprise — a non-empty folder is refused, as on the other kinds.

Both connectors are stateless (`webdav` holds nothing; `graph` caches only a
token it fetched) and are wired into the keeper by default; a host that does not
want one passes `connectors: { webdav: null }` or `{ graph: null }`.
## Reach a browser

A target of kind `browser` is a set of tabs a person grants to an agent through
the **Tether extension** (Chrome and Firefox, one codebase built with WXT;
`extension/`). The keeper does not reach out — the extension connects OUT to the
keeper over a WebSocket, so nothing is installed as a server, no port is opened
for the browser to find, and the browser may sit behind any firewall.

**Real input on Chrome** (0.1.0-next.60). On Chrome the extension acts through
the debugging protocol (the `debugger` permission, Chrome's build only); Chrome
shows a banner while it acts. `click`, `type`, `key`, `scroll` and `drag` are
real input (`Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`,
`Input.insertText`, a `mouseWheel`), which apps that ignore synthetic events
(Colab, Docs...) take as a person's; a selector is resolved to its element's
centre (scrolled into view), then clicked there. `eval` goes through
`Runtime.evaluate`, which the page's Content Security Policy does not govern.
The tab stays attached while the agent acts and is detached after 30 s idle,
which takes the banner down. Like a hand: the pointer moves to its target along
a short curve before a click, a press is held 50-120 ms, text is typed key by
key 30-120 ms apart; `delay` (ms, 0-2000) on an acting verb fixes those pauses,
`fast: true` on `type` inserts the text at once (a long text is inserted at once
anyway, so a call stays quick). A tab the debugger cannot attach to (a Chrome
page, another debugger) falls back to synthetic events, and the answer says so.
**Firefox** has no debugger API: the verbs stay `scripting.executeScript` in the
page's own world and synthetic DOM events, and `eval` on a page whose CSP forbids
`'unsafe-eval'` is refused plainly (nothing run).

**Upload.** `browser.upload {tab, selector, file, name?, mime?}` sets a file on a
file input (or drops it on a drop zone) of a granted tab: the agent gives a path
on its machine (MCP) or the command reads it, the keeper carries the bytes as
base64 (25 MB at most), and the extension makes a `File` in the page and sets it
through a `DataTransfer`, then fires `input` and `change`; the same on both
browsers (CDP's `DOM.setFileInputFiles` takes a path on the person's disk, which
the agent's file is not). Its rights are those of every acting verb.

**The endpoint.** The keeper serves the WebSocket at `/browser` on its own
server (`tether serve --browser`, or a host wiring the connector into its serve
server). Browsers refuse port 4190 (`ERR_UNSAFE_PORT`), so for browser use the
keeper runs on a browser-safe port: `tether serve --browser --port 8787`, which
the extension defaults to (`ws://127.0.0.1:8787/browser`; `wss://` in real use,
`ws://` only for 127.0.0.1). The person may change the URL in the popup.

**Pairing.** An extension with no token connects and sends `{t:"pair", code}`
showing a short code in its popup. A person reads that code and types it in the
keeper page (the `pair {code}` op); the keeper mints a long-lived token, hands it
back as `{t:"paired", token}`, and the extension keeps it in extension storage.
On every later connection the extension sends `{t:"hello", token}` and is
welcomed. The token is never logged, never journalled, and never reaches an
agent; it lives only in the connector's token store and the extension's storage.

**Pairing by a configuration** (0.1.0-next.59, the person copies once, from the keeper into the extension). The
keeper page shows one line, `{"url":"wss://…/browser","key":"…"}`; the key is single-use, good for ten minutes, and
the keeper keeps only its SHA-256 (`offer({key?, ttl})`). Pasted in the popup, the extension keeps the url, connects,
and says `{t:"claim", key}`: a key offered and not expired is spent at once and swapped for the token (`paired`); any
other is refused (`{t:"claim-refused"}`) and counted. The extension forgets the key either way, and from then on says
`hello` with its token each time it starts. The code flow above stays, as a fallback.

**The messages** (JSON, each way):

| From | Message | Meaning |
|---|---|---|
| extension | `{t:"hello", token?}` | on connect; with a token, authenticate |
| extension | `{t:"pair", code}` | offer the code shown in the popup |
| extension | `{t:"claim", key}` | the one-time key of a pasted configuration |
| keeper | `{t:"claim-refused"}` | that key is wrong, spent or expired |
| keeper | `{t:"pair-needed"}` / `{t:"welcome"}` / `{t:"paired", token}` | pairing state |
| extension | `{t:"tabs", tabs:[{id,url,title,site}]}` | the granted tabs (only those), pushed on change |
| keeper | `{t:"call", id, verb, args}` | run one browser verb (`verb` without the `browser.` prefix) |
| extension | `{t:"result", id, ok, text, size}` / `{ok:false, error}` | its answer |
| either | `{t:"ping"}` / `{t:"pong"}` | heartbeat (every ~20 s); a missed pong reconnects |

**Tab scoping.** A person grants a tab in the popup (per tab on/off) or allows a
whole site. The extension pushes only the granted tabs; the connector keeps that
set and **refuses a verb that names a non-granted tab before sending it** — the
same refusal the extension makes on its side, as a second lock. `browser.open`
with no tab opens a new tab, which the extension grants as it opens it.
A tab turned on in the popup (or opened by the agent) is granted by its id and
stays granted wherever it goes; a tab reachable only because its site is allowed
is granted on that site only: `browser.open {tab}` that takes it to another site
answers that the tab left the granted site (grant it again, or open a new tab),
and the next verb on it is refused.
`browser.tabs` is answered by the keeper from the pushed list without a round
trip. `browser.shot` returns a `data:image/png;base64,…` URL.

**Site rules.** At level `frame`, a `site` rule lets the agent act without asking on the pages of that site: the keeper asks the connector the site of the tab named (`siteOf(target, args)`, from the tabs the extension pushed — never the agent's word) and compares it with the rules. A tab not named, or not granted, has no site: the act is asked. "Always" on an act in a tab adds that tab's site.

**Rights and the indicator.** The level (watch / propose / frame / free) and a
person's approval are applied by the keeper BEFORE it calls the connector,
exactly as for ssh and local. The **default per-site level is Propose**: every
action is asked, with sites allowed one by one. While the agent acts in a tab the
extension shows a **visible indicator** — a badge on the toolbar icon and a red
border around the page — so the person always sees when a tab is being driven.

**Wiring.** `host/connectors/browser.mjs` exports `browser({ tokens? })`; the
connector is an ordinary connector (`run(verb, target, args, ctx)`) plus
`accept(channel)` (hand it a socket wrapped as `{send, onMessage, onClose,
close}`), `pair(code)`, `status()` and `onChange(fn)`. `tether serve --browser`
wires it in, upgrades `/browser` to a WebSocket (`host/ws.mjs`, a tiny RFC 6455
server, no dependency) and adds the `pair` page op. A host does the same in its
own serve server and pairing UI.

## The application's side

    import { keeper } from 'clavarium-tether/host';
    const k = keeper(storeDir, {
        sides: () => [{ dir, who }],              // each agent's folder, and who it is
        ask: (request) => Promise<decision>,      // show it (a card, a notification); optional
        secrets: (name) => Promise<string>,       // from the host's secret store
        connectors: { name: connector },          // `local: true` adds the local one
        notify: (notice) => {},                   // something happened later: show it, wake the agent; optional
        timeout: 10 * 60_000,
    });
    setInterval(() => k.pump(), 500);           // take what the agents asked
    k.approvals(agent?);                        // the requests waiting
    k.decide(id, 'yes' | 'no' | 'always', by, word);
    k.stop(agent?, by); k.resume(agent?, by);
    k.journal({ agent, target, since, limit });
    k.act(op, args, person);                    // the page's ops, below: Promise<{ ok, text, data }>
    k.read('mail.open', { ref }, person);       // a person's read: Promise<{ ok, text, data: { raw, folder, ref, cut } } | { ok: false, text, code? }>
    k.onChange(fn);                             // something the page shows changed
    k.notice({ agent, target, kind, text, ref }); // something that happened later (connectors call it)
    k.close();                                  // connectors down

`ask` may resolve to `"yes"`, `"no"`, `"always"` or `{decision, by, word}`;
the page deciding (`decide`) ends the same request, whichever comes first.

A person's ops through `act`: `state {agent?, limit?}` (all a page needs at
once), `agents`, `targets`, `approvals`, `journal`, `stops`, `decide {id,
decision, word?}`, `level {target, agent, level|null}`, `allow` and `unallow
{target, agent, rule}`, `stop {agent?}`, `resume {agent?}`, `put-target`,
`remove-target`.

`read` is a page opening a mail for a person the application already checked may read
that mailbox (Tether does not know its people): a read verb only, never asked of anyone,
journaled as that person's (`op: "read"`), the bytes whole up to 25 MB (`cut` says if
not), handed back and kept nowhere.

A connector: `{ run(verb, target, args, ctx) → Promise<{text, size, exit?}>,
close(agent) }`; `ctx.secret(key)` gives the value of the secret the target
names `key`, from the host. A `Refused` thrown is told to the agent as is.

And the screen: `mount(element, { call, words, lang, agent })` from
`clavarium-tether/ui`, with `ui/ui.css` and `ui/texts/*.json`. `agent` shows
one agent (a page per conversation); without it, a choice of all. It gives
back `refresh()` and `destroy()`.

## Plug in a screen engine

A `screen` target lets an agent see a machine's screen and move its mouse and
keyboard. Tether settles the verbs and their rights, but writes no engine for
them: a host plugs one in. Without one, a `screen` target says its connector is
off, like any kind with no connector.

Tether ships the **envelope** — the `screen` connector — and the host supplies
the **engine** it wraps. The envelope (`host/connectors/screen.mjs`) does the
Tether-side work: one session per target and agent, the target's URL and secret,
the verb mapping, the key map, finite coordinates, a per-session rate limit, and
keeping the token out of every answer. The engine does the capture and the
injection; Tether writes none of it, and never imports one.

    import { screen } from 'clavarium-tether/host/connectors/screen.mjs';
    keeper(storeDir, { connectors: { screen: screen({ engine: createScreen }) }, /* ... */ });

`engine` is a **factory**: calling it returns one session. The envelope expects
the shape

    createScreen() -> {
      connect({ url, token, user?, key?, node?, signal? }),
      shot() -> { dataUrl, width, height },
      move(x, y), click(x, y, button?), drag(from, to), scroll(dx, dy),
      type(text), key(vk, code?), keyDown(vk), keyUp(vk), close()
    }

Pass no engine (`screen({})`) and the target stays visible but every call says
the connector has no engine, like any kind with no connector.

The envelope answers these verbs (rights, approval, journal and stop already
wrap every call):

| verb | args | engine call |
|---|---|---|
| `screen.shot` | — | `shot()`; returns `{ text: dataUrl, size }` |
| `screen.move` | `x`, `y` | `move(x, y)` |
| `screen.click` | `x?`, `y?`, `button?` | `click(x, y, button)`; no coords → the last pointer; button `left`/`middle`/`right` (or `0`/`1`/`2`) |
| `screen.drag` | `from`, `to` | `drag(from, to)`; points like `"12,40"` |
| `screen.scroll` | `dx?`, `dy?` | `scroll(dx, dy)` |
| `screen.type` | `text` | `type(text)` |
| `screen.key` | `key` | a key or chord (see below) |

`screen.shot` reads; the rest act and are proposed for approval (and a person's
"Always" allows that whole verb on the target). The acting verbs are rate-limited
per session (≤ 30 a second), so a run-away agent cannot flood the far machine.

**The key map.** `screen.key` takes a key name or a chord and maps it to Windows
virtual-key codes. The envelope knows a modest table — `Enter`, `Escape`, `Tab`,
`Backspace`, `Delete`, the arrows (`Left`/`ArrowLeft` …), `Home`/`End`/`PageUp`/
`PageDown`/`Insert`, `Space`, the function keys `F1`–`F12`, and the modifiers
`Ctrl`, `Alt`, `Shift`, `Win` — and a single letter or digit maps to its own code.
A chord like `"ctrl+c"` holds its modifiers down with `keyDown`, strikes the main
key with `key`, then releases them with `keyUp`, in order. An unknown key name is
refused rather than guessed.

**The secret.** The URL is `target.config.url` (never from the agent's args); the
login secret is a Tether secret the target names — `ctx.secret('token')` (and/or
`ctx.secret('key')`), with an optional `config.user` and `config.node`. It is
handed straight to the engine's `connect`, kept in the session, and never
returned, journalled or logged; the keeper masks it a second time. A `Refused`
the engine throws is told to the agent as is.

The engine reaches the machine however it likes. One worked example is
MeshCentral's KVM over a WebSocket (the reference engine an operator wrote);
another firewall-friendly way is **RFB (VNC) over a WebSocket** — `websockify`/
noVNC in front of a standard VNC server (TigerVNC, x11vnc, wayvnc), or a VNC
server with native WebSocket (KasmVNC).

With `serve`, `--screen URL` declares one screen target. Its login token is read
from an environment variable named by `--screen-token-env`, never the command
line, and `--screen-engine MODULE` points at a module that exports the engine
factory (`createScreen`, or a default export). Without that module the target is
declared but its connector stays off until a host plugs an engine in.

Nothing else changes: the target is given to a conversation, its level set, its
calls approved and journalled, and Stop cuts it, like every other target.

## Download any file (`files.download`)

`files.read` shows text, up to 512 KB. `files.download` hands over ANY file, of any type and size: the keeper streams the
`GET` straight onto the agent's own disk, into its folder's `files/`, under a temporary name that becomes the real one only
once the file is whole. Nothing is held whole in memory and nothing goes through the tools' channel as base64: the
answer is one line (the path in the agent's folder, the size, the sha256) and the marker `[[saved NAME]]`, which the
agent's side (command, MCP server) turns into the absolute path. `--out DIR` (command only) moves it there.

- A read: allowed at every level, as `files.read`. A person's page asks the same through `keeper.read` and gets `data.stream`.
- The only limit is the room left on the agent's disk: said before the first byte when the server gave the length
  (`not enough room here: 612.0 MB needed, 40.3 MB free`), or when the disk fills in the middle (the partial file is removed).
- A cut connection is resumed with `Range` (up to 3 times); a server that cannot resume fails it clearly, nothing left.
- Out of the root, `..`, an encoded dot, slash or backslash: refused before any request. The remote name is cleaned
  (no folder, no control character, never hidden); a name taken keeps both (`x (2).pdf`). `files/` must be a plain folder.
