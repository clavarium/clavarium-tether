/* ONE TEXT PER VERB (13-12, the common convention of parley, docket, binder and tether): each verb's
 * text is said in several places, never written twice -- it is the MCP tool's description (server/mcp.mjs),
 * and, under its usage lines, what `tether KIND VERB --help` prints (bin/cli.mjs). Until 0.1.3 the two had
 * drifted: reply, forward, --bcc, --draft, --at, --online, --out, --comment, --keep were in no help.
 *
 * Each entry, by the verb the keeper knows (mail.send...):
 *   kind      where `tether --help` groups it (general, terminal, files, mail, calendar, contacts, browser, mcp,
 *             serve); none: an MCP tool only, no command
 *   usage     its command lines, as `tether help all` shows them (the first, with `short` beside it)
 *   short     its line in `tether help all` and `tether help KIND`
 *   text      what it does: the MCP tool's description, and the body of `tether KIND VERB --help`
 *   options   EVERY option the command takes for it: 'value', 'flag' (no value) or 'list' (commas, or the
 *             option again: each kept). Anything else that looks like an option is refused (bin/cli.mjs), and
 *             a test checks each one is in its help and has its argument in the MCP tool.
 *   mcp       an option whose MCP argument is not its name in camelCase ('--in': 'path'); null: the command's
 *             alone (--out writes a file here)
 *   max       how many words it takes after its target (Infinity: a text, its words joined); more is refused
 *   also      a line more in its own help; notes: lines under it everywhere; elsewhere: an option it does not
 *             take, said where it belongs
 *   tool      its MCP tool, when it has one
 */
import { NAME } from './name.mjs';

const T = NAME;
const WHY = { '--why': 'value' };
const TAB = { '--tab': 'value' };
const DELAY = { '--delay': 'value' };
const BOX = { '--mailbox': 'value' };
const CAL = { '--calendar': 'value' };
const SENT = { '--cc': 'list', '--bcc': 'list', '--format': 'value', '--draft': 'flag', '--at': 'value', '--no-signature': 'flag', '--attach': 'list', ...WHY };
const SENT_MCP = { '--no-signature': 'signature', '--attach': 'attachments' };
const SENT_USAGE = '[--cc "a@b"] [--bcc "a@b"] [--format text] [--draft | --at 2026-11-02T08:30] [--no-signature] [--attach FILE]';
const SENT_NOTES = ['--cc, --bcc, --attach: commas, or the option again. --format text: sent exactly as written (Markdown by default).', '--draft: kept in Drafts; --at: sent later (until then in Drafts, where deleting it cancels). --no-signature: without the mailbox signature.'];

export const VERBS = {
    /* ---- general ---- */
    targets: {
        kind: 'general', usage: [`${T}`], also: `${T} targets is the same.`,
        short: 'your targets, your level on each, its rules',
        text: 'What you were given: each target, its kind, your level on it and its allow rules.',
        options: {}, max: 0, tool: 'targets',
    },
    pending: {
        kind: 'general', usage: [`${T} pending`],
        short: 'your requests still waiting for a person to approve',
        text: 'Your own requests still waiting for a person to approve (id, what, why). Use it to find one to withdraw.',
        options: {}, max: 0, tool: 'pending',
    },
    notices: {
        kind: 'general', usage: [`${T} notices [--all]`],
        short: 'what happened later to what you did (a mail that came back...)',
        text: 'What happened LATER to what you did: a mail that came back undelivered (or is delayed), a scheduled mail that could not leave or left late, an invitee who declined your event. New ones are also put before the answer of your next call, once. all:true shows the last ones again, read or not.',
        options: { '--all': 'flag' }, max: 0, tool: 'notices',
    },
    withdraw: {
        kind: 'general', usage: [`${T} withdraw ID [reason]`], also: '--reason "..." (or --why "...") is the same as the reason after the ID.',
        short: 'take back a waiting request (it can no longer be approved)',
        text: 'Take back one of your own waiting requests (its id from pending): it leaves the person\'s screen as "withdrawn by the AI" and can no longer be approved. For a request you sent by mistake or that became wrong before it was approved.',
        options: { '--reason': 'value', '--why': 'value' }, mcp: { '--why': 'reason' }, max: Infinity, tool: 'withdraw',
    },
    lease: {
        kind: 'general', usage: [`${T} lease '{"why":"...","minutes":45,"estimate":120,"lines":[{"target":"T","actions":["mail.move"],"scope":"Invoices"}]}'`],
        short: 'ask once for a while of autonomy (what it lists goes without asking)',
        text: 'Ask a person ONCE for a while of autonomy, instead of one approval per action, when you have much to do: why, how long, about how many actions, and the list of what you will do -- each line one target, its actions (verbs like mail.move, or an MCP server\'s tool names) and a scope (a path, the first words of a command, a site, a mail folder, or the addresses and domains a mail may go to). Only what is listed goes without asking, never beyond your level; the rest is asked as before. It ends when its time is up, its actions are spent (the estimate and half again), or with lease-end.',
        options: {}, max: Infinity, tool: 'lease',
    },
    propose: {
        kind: 'general', usage: [`${T} propose TARGET ITEM field=value ... [--for 1h|1d|always] --why "..."`],
        also: `What each target accepts, and its bounds: ${T} (the list of your targets). A size is written 4G, 512M or 1.5T.`,
        short: 'propose a change of one of a target\'s settings: a person approves it',
        text: 'Propose a change of one of the settings a target accepts proposals for (its list: tether, your targets): the item, its fields and their new values, how long when it may be given for a while, and why in one line. You never change it yourself: a person sees a card with what it is now and what it becomes, and says yes or no; approved, it is applied, and you get how it went. A value between two steps is put on the next one up; a value out of bounds is refused, with the bounds.',
        options: { '--for': 'value' }, mcp: { '--for': 'for' }, max: Infinity, tool: 'propose',
    },
    'lease.end': {
        kind: 'general', usage: [`${T} lease-end`],
        short: 'say you are done: the autonomy ends',
        text: 'Say you are done: your autonomy ends now; what follows is asked as before.',
        options: {}, max: 0, tool: 'lease-end',
    },
    /* ---- a machine: the terminal ---- */
    'terminal.run': {
        kind: 'terminal', usage: [`${T} run TARGET "command" [--timeout S]`], also: `${T} terminal TARGET run "command" is the same. A command with its own options: in quotes, or after -- (${T} run web -- ls -la --color).`,
        short: 'run a command: its output and exit code',
        text: 'Run one command on a target and get its output and exit code; while a shared console is open it is shown there too. Depending on your level, a person approves it first: say why.',
        options: { '--timeout': 'value', ...WHY }, max: Infinity, tool: 'terminal-run',
    },
    'terminal.open': {
        kind: 'terminal', usage: [`${T} open TARGET`], also: `${T} terminal TARGET open is the same.`,
        short: 'open a terminal',
        text: 'Open a terminal on a target (a computer or a machine reached by SSH). On a machine it is ONE console shared with the person: they see what you type, and any key of theirs stops you.',
        options: { ...WHY }, max: 0, tool: 'terminal-open',
    },
    'terminal.read': {
        kind: 'terminal', usage: [`${T} read TARGET [--lines N]`], also: `${T} terminal TARGET read is the same.`,
        short: 'read the terminal\'s screen',
        text: 'Read the screen of the terminal you opened on a target, from when you opened it. A password typed by the person shows as [hidden input]; the person may hide the console from you for a while.',
        options: { '--lines': 'value' }, max: 0, tool: 'terminal-read',
    },
    'terminal.type': {
        kind: 'terminal', usage: [`${T} type TARGET "keys" [--enter]`], also: `${T} terminal TARGET type "keys" is the same.`,
        short: 'type in the terminal',
        text: 'Type keys in the terminal you opened on a target (a person may have to approve; a destructive line always is). Never type a password: at a password prompt the person types it.',
        options: { '--enter': 'flag', ...WHY }, max: Infinity, tool: 'terminal-type',
    },
    /* ---- an online folder ---- */
    'files.list': {
        kind: 'files', usage: [`${T} files TARGET list [PATH]`],
        short: 'a folder\'s files',
        text: 'List a folder on a target.',
        options: {}, max: 1, tool: 'files-list',
    },
    'files.read': {
        kind: 'files', usage: [`${T} files TARGET read PATH`],
        short: 'a text file',
        text: 'Read a text file on a target. A binary file or a big one is not shown: download it with files-download.',
        options: {}, max: 1, tool: 'files-read',
    },
    'files.search': {
        kind: 'files', usage: [`${T} files TARGET search "text" [--in PATH]`],
        short: 'files whose name or text holds a word',
        text: 'Find files whose name or text holds a word, under a folder of a target.',
        options: { '--in': 'value' }, mcp: { '--in': 'path' }, max: Infinity, tool: 'files-search',
    },
    'files.download': {
        kind: 'files', usage: [`${T} files TARGET download PATH [--out DIR]`],
        short: 'save any file onto this machine',
        notes: ['--out here: the folder to put it in (moved there from the work folder\'s files/); a file already there is never replaced: the new one is named "name (2).ext"'],
        text: 'Save any file of an online folder (a PDF, an image, an archive, any size) onto your own disk, as it is: it is written straight there, never through this channel. The answer says where it is, its size and its sha256. Read a text file with files-read; use this one for the rest.',
        options: { '--out': 'value' }, mcp: { '--out': null }, max: 1, tool: 'files-download',
    },
    'files.write': {
        kind: 'files', usage: [`${T} files TARGET write PATH --text "..." | --from LOCAL_FILE`],
        short: 'write a text file (made, or replaced)',
        notes: ['--from here: a file of this machine, whose text is written there'],
        text: 'Write a text file on a target (made, or replaced).',
        options: { '--text': 'value', '--from': 'value', ...WHY }, mcp: { '--from': null }, max: 1, tool: 'files-write',
    },
    'files.move': {
        kind: 'files', usage: [`${T} files TARGET move FROM TO`],
        short: 'move or rename a file or folder',
        text: 'Move or rename a file or folder on a target.',
        options: { ...WHY }, max: 2, tool: 'files-move',
    },
    'files.delete': {
        kind: 'files', usage: [`${T} files TARGET delete PATH`],
        short: 'delete a file, or an empty folder',
        text: 'Delete a file, or an empty folder, on a target.',
        options: { ...WHY }, max: 1, tool: 'files-delete',
    },
    /* ---- an external MCP server (by command; in MCP, its tools are among yours) ---- */
    'mcp.tools': {
        kind: 'mcp', usage: [`${T} mcp TARGET`],
        short: 'the tools of an MCP server you were given',
        text: 'The tools of an MCP server you were given, each with its arguments (* required), read in your folder: nothing is asked.',
        options: {}, max: 0,
    },
    'mcp.call': {
        kind: 'mcp', usage: [`${T} mcp TARGET TOOL ['{"arg": 1}']`],
        short: 'call one, its arguments as JSON (asked of a person when your right says so)',
        text: 'Call one tool of an MCP server you were given, its arguments as one JSON object; the keeper checks it against your right on that server, and a person approves first where it says so: say why. Its pictures and sounds are saved in your folder, their paths said.',
        options: { ...WHY }, max: Infinity,
    },
    /* ---- a browser tab a person granted ---- */
    'browser.tabs': {
        kind: 'browser', usage: [`${T} browser TARGET tabs`],
        short: 'the tabs a person granted you',
        text: 'The browser tabs a person granted you (id, title, address).',
        options: {}, max: 0, tool: 'browser-tabs',
    },
    'browser.open': {
        kind: 'browser', usage: [`${T} browser TARGET open URL [--tab N]`],
        short: 'open a URL (a granted tab, or a new one)',
        text: 'Open a web address: in a granted tab (give tab), or a new tab. A person may approve: say why.',
        options: { ...TAB, ...WHY }, max: 1, tool: 'browser-open',
    },
    'browser.shot': {
        kind: 'browser', usage: [`${T} browser TARGET shot [--tab N]`],
        short: 'a screenshot of a granted tab',
        text: 'A screenshot of a granted tab (returned as a data: image URL).',
        options: { ...TAB }, max: 0, tool: 'browser-shot',
    },
    'browser.html': {
        kind: 'browser', usage: [`${T} browser TARGET html [--tab N] [--selector S] [--readable]`],
        short: 'its HTML, one element\'s, or a readable text',
        text: 'The HTML of a granted tab, or of one element (selector), or a readable text extract.',
        options: { ...TAB, '--selector': 'value', '--readable': 'flag' }, max: 0, tool: 'browser-html',
    },
    'browser.console': {
        kind: 'browser', usage: [`${T} browser TARGET console [--tab N] [--lines N]`],
        short: 'its recent console messages',
        text: 'Recent console messages captured in a granted tab.',
        options: { ...TAB, '--lines': 'value' }, max: 0, tool: 'browser-console',
    },
    'browser.eval': {
        kind: 'browser', usage: [`${T} browser TARGET eval "script" [--tab N]`],
        short: 'run a script in it, its result',
        text: 'Run a JavaScript snippet in a granted tab and get its result (on Chrome even under a strict Content Security Policy). A person may approve: say why.',
        options: { ...TAB, ...WHY }, max: Infinity, tool: 'browser-eval',
    },
    'browser.click': {
        kind: 'browser', usage: [`${T} browser TARGET click [SELECTOR | --x N --y N] [--button left|middle|right] [--delay MS] [--tab N]`], also: '--selector S is the same as SELECTOR.',
        short: 'click, by selector or at x,y',
        text: 'Click in a granted tab, by CSS selector or by x,y (on Chrome a real click, the pointer moved there first). A person may approve: say why.',
        options: { ...TAB, '--selector': 'value', '--x': 'value', '--y': 'value', '--button': 'value', ...DELAY, ...WHY }, max: 1, tool: 'browser-click',
    },
    'browser.type': {
        kind: 'browser', usage: [`${T} browser TARGET type "text" [--selector S] [--fast] [--delay MS] [--tab N]`],
        short: 'type text, key by key (--fast: at once)',
        text: 'Type text in a granted tab (into the focused field, or a selector first), key by key on Chrome. A person may approve: say why.',
        options: { ...TAB, '--selector': 'value', '--fast': 'flag', ...DELAY, ...WHY }, max: Infinity, tool: 'browser-type',
    },
    'browser.key': {
        kind: 'browser', usage: [`${T} browser TARGET key KEY [--selector S] [--delay MS] [--tab N]`],
        short: 'press a key or chord (Enter, ctrl+a)',
        text: 'Press a key or chord in a granted tab (Enter, ctrl+a). A person may approve: say why.',
        options: { ...TAB, '--selector': 'value', ...DELAY, ...WHY }, max: 1, tool: 'browser-key',
    },
    'browser.scroll': {
        kind: 'browser', usage: [`${T} browser TARGET scroll [--dx N] [--dy N] [--selector S] [--delay MS] [--tab N]`],
        short: 'scroll the page, or an element',
        text: 'Scroll a granted tab by dx,dy (or an element, by selector). A person may approve: say why.',
        options: { ...TAB, '--dx': 'value', '--dy': 'value', '--selector': 'value', ...DELAY, ...WHY }, max: 0, tool: 'browser-scroll',
    },
    'browser.drag': {
        kind: 'browser', usage: [`${T} browser TARGET drag FROM TO [--delay MS] [--tab N]`],
        short: 'drag from a point or element to another ("x,y" or a selector)',
        text: 'Drag in a granted tab from one point or element to another ("x,y" or a selector). A person may approve: say why.',
        options: { ...TAB, ...DELAY, ...WHY }, max: 2, tool: 'browser-drag',
    },
    'browser.upload': {
        kind: 'browser', usage: [`${T} browser TARGET upload SELECTOR FILE [--name N] [--mime TYPE] [--tab N]`],
        short: 'a file of yours into a file input',
        text: 'Put a file of this machine into a file input of a granted tab (or drop it on a drop zone), as if the person chose it; 25 MB at most. A person may approve: say why.',
        options: { ...TAB, '--name': 'value', '--mime': 'value', ...WHY }, max: 2, tool: 'browser-upload',
    },
    /* ---- a mailbox ---- */
    'mail.list': {
        kind: 'mail', usage: [`${T} mail TARGET list [--mailbox NAME] [--since DATE] [--before DATE]`],
        short: 'recent messages (default: last 30 days)',
        text: 'Recent messages of a mailbox target: who, subject, when — newest first. By default the last 30 days; give since and/or before (ISO date or date-time) to look at any past window, e.g. a given week or month. Each comes with its link: speaking of one to the person, put that link, so they open it with a tap.',
        options: { ...BOX, '--since': 'value', '--before': 'value' }, elsewhere: { '--from': 'a window of mail is --since DATE and --before DATE', '--until': 'the end of a window of mail is --before DATE' }, max: 0, tool: 'mail-list',
    },
    'mail.read': {
        kind: 'mail', usage: [`${T} mail TARGET read UID [--mailbox NAME]`],
        short: 'one message in full',
        text: 'One message in full (headers and body) by its number (uid). An invitation also shows its date. Its link comes first: speaking of it to the person, put that link, so they open it with a tap.',
        options: { ...BOX }, max: 1, tool: 'mail-read',
    },
    'mail.source': {
        kind: 'mail', usage: [`${T} mail TARGET source UID [--mailbox NAME]`],
        short: 'the raw source (every header, both bodies)',
        text: 'The raw source of a message (every header, both text and HTML bodies, attachments inline) — for when the readable view is not enough.',
        options: { ...BOX }, max: 1, tool: 'mail-source',
    },
    'mail.open': {
        kind: 'mail', usage: [`${T} mail TARGET open REF`],
        short: 'a mail by its ref (mail:TARGET/MESSAGE-ID), wherever it is now',
        text: 'A message by its reference (ref: mail:TARGET/MESSAGE-ID, as mail-list, mail-search and mail-read give it), in whatever folder it is now: its raw source, and where it was found. Cite a mail to the person by its ref, as a Markdown link [subject · sender](mail:...), rather than copying its text.',
        options: {}, max: 1, tool: 'mail-open',
    },
    'mail.attachment': {
        kind: 'mail', usage: [`${T} mail TARGET attachment UID NAME|N [--mailbox NAME] [--out DIR]`],
        short: 'download one attachment (base64; --out DIR: saved there)',
        text: "Download one of a message's attachments as base64, by its file name or its 1-based number.",
        options: { ...BOX, '--out': 'value' }, mcp: { '--out': null }, max: Infinity, tool: 'mail-attachment',
    },
    'mail.search': {
        kind: 'mail', usage: [`${T} mail TARGET search "text" [--mailbox NAME]`],
        short: 'messages whose text matches',
        text: 'Messages whose text matches, briefly.',
        options: { ...BOX }, max: Infinity, tool: 'mail-search',
    },
    'mail.move': {
        kind: 'mail', usage: [`${T} mail TARGET move UID MAILBOX [--from FOLDER]`],
        short: 'move a message to a folder (--from: the one it was listed in)',
        notes: ['--from here: the folder the message is in, as listed (INBOX by default)'],
        text: 'Move a message to another folder. A person may approve: say why.',
        options: { '--from': 'value', ...WHY }, elsewhere: { '--mailbox': 'the folder a message is moved from is --from FOLDER; where it goes is the word after its UID' }, max: 2, tool: 'mail-move',
    },
    'mail.flag': {
        kind: 'mail', usage: [`${T} mail TARGET flag UID read|unread|flagged|unflagged [--mailbox NAME]`],
        short: 'mark it read, unread, flagged or unflagged',
        text: 'Mark a message read/unread or flagged/unflagged. A person may approve: say why.',
        options: { ...BOX, ...WHY }, max: 2, tool: 'mail-flag',
    },
    'mail.delete': {
        kind: 'mail', usage: [`${T} mail TARGET delete UID [--mailbox NAME]`],
        short: 'delete a message (to Trash / Deleted Items)',
        text: 'Delete a message by its number (uid): moved to Trash (Deleted Items on Microsoft), where it can be restored; one already in Trash is deleted for good. A person may approve: say why.',
        options: { ...BOX, ...WHY }, max: 1, tool: 'mail-delete',
    },
    'mail.send': {
        kind: 'mail', usage: [`${T} mail TARGET send --to "a@b,c@d" --subject "..." --body "..." ${SENT_USAGE}`],
        short: 'send a message (its body in Markdown)',
        notes: ['--to here: the recipients (commas, or --to again)', ...SENT_NOTES],
        text: 'Send a message from the mailbox. Write the body in Markdown: it leaves as formatted HTML and as plain text (format "text" to send it exactly as written). Cc and Bcc optional; files joined go all, or the send is refused. draft:true keeps it in Drafts instead of sending; at sends it later. The mailbox signature is added. "Sent" means accepted by the mail server: a mail that comes back undelivered is told to you later (notices), and so is a scheduled one that could not leave (Google and classic boxes; the Microsoft Outbox reports its own). A person may approve: say why.',
        options: { '--to': 'list', '--subject': 'value', '--body': 'value', ...SENT }, mcp: SENT_MCP, max: 0, tool: 'mail-send',
    },
    'mail.reply': {
        kind: 'mail', usage: [`${T} mail TARGET reply UID --body "..." [--all] [--mailbox NAME] ${SENT_USAGE}`],
        short: 'reply in its thread (--all: to everyone it went to)',
        notes: SENT_NOTES,
        text: 'Reply to a message, in its thread (Re:, the original quoted under the answer). To its sender only; all:true also to everyone it went to. Body in Markdown (sent as HTML and plain text). The original files are not sent back; new ones may be joined. draft:true keeps it in Drafts; at sends it later. A person may approve: say why.',
        options: { '--body': 'value', '--all': 'flag', ...BOX, ...SENT }, mcp: SENT_MCP, elsewhere: { '--to': 'a reply goes to its sender (--all: to everyone it went to); to send it elsewhere, forward it' }, max: 1, tool: 'mail-reply',
    },
    'mail.forward': {
        kind: 'mail', usage: [`${T} mail TARGET forward UID --to "a@b" [--body "..."] [--keep all|none|NAMES] [--mailbox NAME] ${SENT_USAGE}`],
        short: 'forward it, its files with it (--keep none: without)',
        notes: ['--to here: the recipients (commas, or --to again); --keep: the original files kept, all by default, none, or names/numbers', ...SENT_NOTES],
        text: 'Forward a message (Fwd:, a note above the original). Its files go with it by default; keep "none" to forward without them, or name the ones to keep. More files may be joined. draft:true keeps it in Drafts; at sends it later. A person may approve: say why.',
        options: { '--to': 'list', '--body': 'value', '--keep': 'list', ...BOX, ...SENT }, mcp: SENT_MCP, max: 1, tool: 'mail-forward',
    },
    /* ---- a calendar ---- */
    'calendar.calendars': {
        kind: 'calendar', usage: [`${T} calendar TARGET calendars`],
        short: 'the account\'s calendars: its main one and those shared with you, each with its id',
        text: 'The calendars of a calendar target\'s account: its main one and those other people share with it (once added to its list: "Other calendars" on Google, accepted in Outlook), each with its id. Give an id as calendar to calendar-list or calendar-read; shared calendars are read only here.',
        options: {}, max: 0, tool: 'calendar-calendars',
    },
    'calendar.list': {
        kind: 'calendar', usage: [`${T} calendar TARGET list [--from DATE] [--to DATE] [--category "Travel"] [--calendar ID]`],
        also: '--since DATE and --until DATE are the same as --from and --to.',
        short: 'events in a window (default: from now on; the main calendar unless --calendar)',
        notes: ['--from, --to here: the window\'s start and end (ISO date or date-time); --category: only the events of one category'],
        text: 'Events of a calendar target, soonest first. By default from now on; give from and/or to (ISO date or date-time) to look at any past or future window, e.g. a given week or month. Each event shows its categories. Give category to keep only one category\'s events.',
        options: { '--from': 'value', '--to': 'value', '--since': 'value', '--until': 'value', '--category': 'list', ...CAL }, mcp: { '--since': 'from', '--until': 'to' }, max: 0, tool: 'calendar-list',
    },
    'calendar.read': {
        kind: 'calendar', usage: [`${T} calendar TARGET read ID [--calendar ID]`],
        short: 'one event in full (--calendar ID also on create, update, delete, attach, detach: a shared calendar your account may write)',
        text: 'One event in full by its id. Give calendar (an id from calendar-calendars) for an event of another calendar of the account.',
        options: { ...CAL }, max: 1, tool: 'calendar-read',
    },
    'calendar.freebusy': {
        kind: 'calendar', usage: [`${T} calendar TARGET freebusy "a@b,c@d" [--from DATE] [--to DATE]`],
        also: '--since DATE and --until DATE are the same as --from and --to. The people: commas, or several words.',
        short: 'when others are busy (where the calendar shares it)',
        notes: ['--from, --to here: the window\'s start and end'],
        text: "See when other people are busy, to find a time together (Microsoft; classic calendars whose server shares it). Returns only busy/free blocks over the window, never their calendar contents. A read.",
        options: { '--from': 'value', '--to': 'value', '--since': 'value', '--until': 'value' }, mcp: { '--since': 'from', '--until': 'to' }, max: Infinity, tool: 'calendar-freebusy',
    },
    'calendar.create': {
        kind: 'calendar', usage: [`${T} calendar TARGET create --title "..." --start ISO --end ISO [--where "..."] [--notes "..."] [--with "a@b,c@d"] [--category "Internal"] [--online teams|none] [--calendar ID]`],
        short: 'create an event, with notes and invitees',
        notes: ['--with, --category: commas, or the option again'],
        text: 'Create an event, with notes and invitees, and a Teams meeting by default once there are invitees (Microsoft only). Times are the person\'s local time. A person may approve: say why.',
        options: { '--title': 'value', '--start': 'value', '--end': 'value', '--where': 'value', '--notes': 'value', '--with': 'list', '--category': 'list', '--online': 'value', ...CAL, ...WHY }, mcp: { '--category': 'categories' }, max: 0, tool: 'calendar-create',
    },
    'calendar.update': {
        kind: 'calendar', usage: [`${T} calendar TARGET update EVENT_ID [--title] [--start] [--end] [--where] [--notes] [--with] [--category NAME|none] [--online teams|none] [--calendar ID]`],
        short: 'change an event (--with: the WHOLE list of invitees)',
        notes: ['--with, --category: commas, or the option again; --category none clears them'],
        text: 'Change an event — any of title, start, end, where, notes, invitees, categories, online meeting (Teams: Microsoft only). Changing the notes never removes an existing Teams meeting; use online "teams" to re-add one, or "none" to remove it. A person may approve: say why.',
        options: { '--title': 'value', '--start': 'value', '--end': 'value', '--where': 'value', '--notes': 'value', '--with': 'list', '--category': 'list', '--online': 'value', ...CAL, ...WHY }, mcp: { '--category': 'categories' }, max: 1, tool: 'calendar-update',
    },
    'calendar.categories': {
        kind: 'calendar', usage: [`${T} calendar TARGET categories`],
        short: 'the mailbox\'s categories (name, colour on Microsoft; labels in use elsewhere)',
        text: "The calendar's categories — names and colours on Microsoft; on Google and classic calendars, the labels in use on events (no colours there). A read. A category is a personal label on Microsoft, invisible to the other participants; on Google and classic calendars it is written in the event, which its participants may see.",
        options: {}, max: 0, tool: 'calendar-categories',
    },
    'calendar.category-add': {
        kind: 'calendar', usage: [`${T} calendar TARGET category add "Internal" --color blue`],
        short: 'create a category with a colour (Microsoft)',
        text: 'Create a category in the calendar mailbox, with a colour (Microsoft; elsewhere a category exists as soon as an event wears it). On Microsoft a category is a personal colour label, invisible to the other participants. A person may approve: say why.',
        options: { '--color': 'value', ...WHY }, max: Infinity, tool: 'calendar-category-add',
    },
    'calendar.category-rename': {
        kind: 'calendar', usage: [`${T} calendar TARGET category rename "Old" --to "New" [--color C]`],
        short: 'rename a category, or change its colour',
        notes: ['--to here: the new name'],
        text: 'Rename a calendar category or change its colour, by its current name. On Microsoft, events already tagged keep the old name; on Google and classic calendars, the events wearing it are renamed (no colours there). A person may approve: say why.',
        options: { '--to': 'value', '--color': 'value', ...WHY }, max: Infinity, tool: 'calendar-category-rename',
    },
    'calendar.category-delete': {
        kind: 'calendar', usage: [`${T} calendar TARGET category delete "Name"`],
        short: 'remove a category',
        text: 'Remove a calendar category by name: on Google and classic calendars, taken off the events wearing it; on Microsoft, taken off the list only -- events already tagged keep the name. A person may approve: say why.',
        options: { ...WHY }, max: Infinity, tool: 'calendar-category-delete',
    },
    'calendar.attach': {
        kind: 'calendar', usage: [`${T} calendar TARGET attach EVENT_ID FILE [--share] [--attach-name NAME] [--calendar ID]`],
        short: 'join a file to an event; --share if a participant is external',
        text: 'Join a file to an event. On Microsoft it reaches every participant on the next invitation update/resend; elsewhere it is kept inside the event (refused if the server drops it). The result says who sees it. Refused if a participant is external, unless share:true. A person may approve: say why.',
        options: { '--share': 'flag', '--attach-name': 'value', ...CAL, ...WHY }, max: 2, tool: 'calendar-attach',
    },
    'calendar.detach': {
        kind: 'calendar', usage: [`${T} calendar TARGET detach EVENT_ID NAME|N [--calendar ID]`],
        short: 'remove an attachment from an event',
        text: 'Remove an attachment from an event, by its file name or 1-based number. A person may approve: say why.',
        options: { ...CAL, ...WHY }, max: Infinity, tool: 'calendar-detach',
    },
    'calendar.delete': {
        kind: 'calendar', usage: [`${T} calendar TARGET delete EVENT_ID [--calendar ID]`],
        short: 'delete an event',
        text: 'Delete an event. On Google and classic calendars a repeating event has ONE id for the whole series (the list marks it): delete removes every occurrence; update and respond change the series, and a date changed on its own keeps its own values (the result names it). Yours with invitees: they get a cancellation (said in the result). One you were invited to: only taken off this calendar, the organiser is not told -- use calendar-respond decline to say no. A person may approve: say why.',
        options: { ...CAL, ...WHY }, max: 1, tool: 'calendar-delete',
    },
    'calendar.respond': {
        kind: 'calendar', usage: [`${T} calendar TARGET respond EVENT_ID accept|decline|tentative [--comment "..."]`],
        short: 'answer an invitation',
        text: 'Answer a meeting invitation — accept, decline or tentative. The result says whether the organiser is told (a classic CalDAV server tells them only if it schedules). A person may approve: say why.',
        options: { '--comment': 'value', ...WHY }, max: 2, tool: 'calendar-respond',
    },
    /* ---- an address book ---- */
    'contacts.list': {
        kind: 'contacts', usage: [`${T} contacts TARGET list`],
        short: 'name, emails, phones',
        text: 'The contacts of an address-book target: name, emails, phones.',
        options: {}, max: 0, tool: 'contacts-list',
    },
    'contacts.search': {
        kind: 'contacts', usage: [`${T} contacts TARGET search "name"`],
        short: 'contacts matching a name',
        text: 'Contacts whose name or email matches a word, briefly.',
        options: {}, max: Infinity, tool: 'contacts-search',
    },
    'contacts.read': {
        kind: 'contacts', usage: [`${T} contacts TARGET read ID`],
        short: 'one contact in full',
        text: 'One contact in full by its id.',
        options: {}, max: 1, tool: 'contacts-read',
    },
    'contacts.create': {
        kind: 'contacts', usage: [`${T} contacts TARGET create --name "..." [--email "..."] [--phone "..."]`],
        short: 'create a contact',
        text: 'Create a contact. A person may approve: say why.',
        options: { '--name': 'value', '--email': 'value', '--phone': 'value', ...WHY }, max: 0, tool: 'contacts-create',
    },
    'contacts.update': {
        kind: 'contacts', usage: [`${T} contacts TARGET update ID [--name "..."] [--email "..."] [--phone "..."] [--type work|home|mobile]`],
        short: 'change a contact (a new email or phone comes first)',
        text: 'Change a contact — name, email or phone; only that, the rest of the card is kept. A new email or phone becomes the first one, the others kept; with type, it replaces the one of that type instead (an empty value with a type removes it). On Microsoft, a phone with no type is the mobile number, an email has no type, and 3 emails at most are kept (a 4th pushes the last one out; the card and the result name it). A person may approve: say why.',
        options: { '--name': 'value', '--email': 'value', '--phone': 'value', '--type': 'value', ...WHY }, max: 1, tool: 'contacts-update',
    },
    'contacts.delete': {
        kind: 'contacts', usage: [`${T} contacts TARGET delete ID`],
        short: 'delete a contact',
        text: 'Delete a contact. A person may approve: say why.',
        options: { ...WHY }, max: 1, tool: 'contacts-delete',
    },
    'contacts.attach': {
        kind: 'contacts', usage: [`${T} contacts TARGET attach CONTACT_ID FILE [--attach-name NAME]`],
        short: 'set a contact\'s photo',
        text: "Set a contact's photo. A person may approve: say why.",
        options: { '--attach-name': 'value', ...WHY }, max: 2, tool: 'contacts-attach',
    },
    /* ---- a keeper of one's own ---- */
    serve: {
        kind: 'serve', usage: [`${T} serve [--store DIR] [--port N] [--side FOLDER=NAME] [--local FOLDER[=TITLE]]`],
        short: 'keep targets yourself, with their page (no application)',
        notes: ['and --lang en|fr, --timeout MINUTES, --ssh USER@HOST[:PORT] (--ssh-key, --ssh-title, --ssh-pin, --ssh-root, --ssh-passphrase-env, --ssh-level),', '--webdav URL (--webdav-user, --webdav-root, --webdav-title, --webdav-level, --webdav-pass-env), --graph-drive (--graph-root, --graph-title, --graph-level, --graph-token-env),', '--screen URL (--screen-token-env, --screen-engine, --screen-user, --screen-node, --screen-title, --screen-level), --mcp NAME=URL (--mcp-key-env, --mcp-header, --mcp-level, --mcp-http),', '--browser (--browser-title, --browser-level): see the README'],
        text: 'Keep targets yourself, and show their page on this machine: the targets, their approvals, the journal, for use without an application. An option it does not know is refused.',
        options: {}, max: Infinity,
    },
    /* ---- MCP tools only (no command): their text here all the same, so there is one place for each ---- */
    'voicebox.volume': { text: 'Set the volume of a voice box (a target of kind voicebox), 0 to 100: when the person asks it louder or softer ("a little": about 10, "a lot": about 25).', tool: 'voicebox-volume' },
    'voicebox.alert': { text: 'Make a voice box sound an alert (chime, bright light) until someone presses its button: for what must not be missed.', tool: 'voicebox-alert' },
    'voicebox.play': { text: 'Play a sound on a voice box: a .wav file of this machine (16-bit PCM, mono or stereo, any rate), at most about a minute. For a sound, a sample, a recorded message; to speak, tell with to instead.', tool: 'voicebox-play' },
    'voicebox.listen': { text: 'Play on a voice box, without end, what an internet address gives: a radio stream, a podcast episode, a music file, a playlist (.m3u, .pls). Its server reads it and sends it on until it ends, voicebox-stop, or the person presses the button or says the wake word. For "put on France Inter", find the station\'s stream address.', tool: 'voicebox-listen' },
    'voicebox.speak': { text: 'Say a sentence aloud on a voice box exactly as written, to ANOTHER device in the room that listens -- a Google Home, an Alexa: "OK Google, règle la climatisation sur 20 degrés." (its call is said only this way). The box then listens: what it hears in the next 20 s comes back in the conversation as a message marked as that device\'s answer. To speak to the person, tell with to instead.', tool: 'voicebox-speak' },
    'voicebox.stop': { text: 'Stop what a voice box plays (voicebox-listen).', tool: 'voicebox-stop' },
    'voicebox.log': { text: 'Read the log lines of a voice box (Wi-Fi names included, never a password): the last 100 by default, `lines` from 1 to 400; to see why it misbehaves.', tool: 'voicebox-log' },
    'voicebox.cast-find': { text: 'What a voice box can cast to on its Wi-Fi: every device that answers there -- a TV or a screen, a speaker (a Google Nest or Home), a group of speakers. Each with its id, name, model, protocol (googlecast) and kind: screen, speaker, group or unknown. A few seconds.', tool: 'voicebox-cast-find' },
    'voicebox.cast': { text: 'Show or play something on a device a voice box can cast to (its id from voicebox-cast-find): a picture or a video on a screen, a sound on a speaker, a group or a screen. A file of this machine (20 MB at most), or an http(s) address the device fetches itself (a public file or stream). type: image, video or audio, found from the file when left out. It stays on the device until something else is cast. Say why.', tool: 'voicebox-cast' },
    'voicebox.update': { text: 'Update a voice box over its Wi-Fi with a firmware you built (the program image alone, e.g. build/gambeli.bin, not a merged image): it downloads it, checks it, installs it and restarts. Say why.', tool: 'voicebox-update' },
    'device.flash': { text: 'Flash a device plugged by USB into a person\'s computer or Android phone (a target of kind device), with a firmware file of this machine: you hand the file over, the person approves, plugs the device in and clicks; it is flashed from their browser, then they choose its Wi-Fi. Waits until it is done, up to 30 minutes. Say why.', tool: 'device-flash' },
    'device.talk': { text: 'Talk to a device plugged by USB into a person\'s computer or Android phone (a target of kind device): send it lines and read its answer, to ask it something or to try a command (a console command, or an Improv serial command: scan, state, info). lines: up to 20, each a text, { hex: "49 4d" } or { improv: { cmd, strings } } (never Improv command 1: no Wi-Fi password goes through here), 1024 bytes in all; seconds to listen after the last one, 5 to 60 (10). The person SEES every line on a card and approves THIS message, then clicks with the device plugged in: asked at every level, never "always". Nothing is sent otherwise, and no DTR/RTS signal is set on purpose. What the device printed comes back as text (200 lines, 24 KB at most), passwords and keys masked. Say why.', tool: 'device-talk' },
    'device.log': { text: 'Read the serial journal of a device plugged by USB into a person\'s computer or Android phone (a target of kind device), to diagnose it: the person approves and clicks, their browser listens for seconds (5 to 120, 30 by default) at 115200 baud and gives you the last 200 lines as text, passwords and keys masked. It writes nothing to the device. Waits up to 30 minutes. Say why.', tool: 'device-log' },
};

/* The kinds of targets, as `tether --help` names them; `help KIND` gives one's commands. */
export const KINDS = [
    ['terminal', 'a machine: run a command, open a terminal, read its screen, type in it'],
    ['files', 'an online folder: list, read, search, write, move, delete files'],
    ['mail', 'a mailbox: list, read, search, move, flag, delete, send, reply, forward'],
    ['calendar', 'a calendar: its calendars (shared ones too), events, invitations, categories'],
    ['contacts', 'an address book: list, search, read, create, update, delete'],
    ['browser', 'a browser tab a person granted: open, read, screenshot, click, type'],
    ['mcp', 'an external MCP server: its tools, call one'],
];
/* Other words for a kind, said in the help since 29-11. */
export const KIND_ALIASES = { agenda: 'calendar', machine: 'terminal' };

/* What tether can do, in three lines: said once a session by the first plain "tether" (bin/cli.mjs). */
export const DIGEST = `About ${T}: act on what you were given -- ${T} KIND TARGET VERB (mail, calendar, contacts, files, browser, mcp); a machine: ${T} run TARGET "command".
When you act add --why "...": a person may approve first; many actions in a row: ${T} lease. What came later: ${T} notices.
Each command has its own help: ${T} help KIND, ${T} mail send --help. (Said once.)`;

/* The text of an MCP tool, by its name (server/mcp.mjs). */
export const textOfTool = (name) => {
    const v = Object.values(VERBS).find((x) => x.tool === name);
    if (!v) throw new Error(`no text for the tool ${name}`);
    return v.text;
};
/* An option's MCP argument, for a verb: its name in camelCase unless the verb says otherwise; null: the command's alone. */
export const mcpArgOf = (verb, option) => {
    const m = VERBS[verb].mcp ?? {};
    if (Object.hasOwn(m, option)) return m[option];
    return option.slice(2).replace(/-(.)/g, (_, c) => c.toUpperCase());
};
