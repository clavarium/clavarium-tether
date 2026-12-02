#!/usr/bin/env node
/* THE ASKING SIDE: how an agent, or a script, acts on the targets it was
 * given. One file, no dependency.
 *
 *   a command    `tether targets`, `tether run TARGET "cmd"`... (bin/cli.mjs imports this file)
 *   MCP          `node mcp.mjs [--dir FOLDER]`: the same verbs as tools,
 *                over standard input and output (JSON-RPC 2.0, one message per line)
 *
 * IT ASKS, IT NEVER CONNECTS. No key, no password, no connection is here: the
 * keeper (the application, or `serve`) holds them, checks the rights, asks a
 * person when it must, runs the call, and answers. Here, the agent's folder:
 *
 *   asks.jsonl      the agent's: what it asks, one line each
 *   answers.jsonl   the keeper's: "held for a person until ...", then the answer, by ask id
 *
 * The keeper says who asks by the folder the ask came from: an agent cannot
 * speak as another one, nor as a person. See docs/protocol.md.
 */
import { appendFileSync, readFileSync, writeFileSync, mkdirSync, statSync, lstatSync, realpathSync, openSync, readSync, closeSync, constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { NAME, VERSION, FOLDER, ENV_DIR } from './name.mjs';
import { TOOLS_FILE, splitMedia, saveMedia } from './external.mjs';
import { reads } from './verbs.mjs';
import { MINUTES_MAX } from './leases.mjs';

export { VERSION, FOLDER };
/* How long an ask waits for the keeper's answer. Most verbs answer in a second or
   two, but a real action can take longer -- a mailbox opened over IMAP and read can
   be ~20s -- so the wait is generous; a stuck connection still fails fast, because
   the connector's own idle timeout turns it into a refusal the keeper sends back. */
export const WAIT_MS = 60_000;
/* Past the time a person had, how long more to wait for the keeper's word. */
export const GRACE_MS = 30_000;
export const NO_KEEPER = `No answer: nobody keeps these targets right now (their application, or "${NAME} serve", is not running). Nothing was done.`;
export const NOT_ANSWERED = 'No answer came in time. Nothing is known to have been done.';
export const MAY_BE_DONE = 'No answer came in time, but the act had started: it may have been done. Check (a list, a read) before asking again.';

const parsed = (line) => { try { const j = JSON.parse(line); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; } };
/* A JSON-lines file, its objects. READ ONCE, THEN ONLY WHAT WAS ADDED (18-11: the keeper read every folder's
   asks and answers whole each second; grown over weeks, that held the owner's server about a second at every
   turn): per file, where it was read up to; the same file grown, only its new bytes; replaced or shrunk, read
   again whole. A last line not ended yet is given, never kept as read. The list given is the one kept: read it,
   never change it. Never through a link. */
export const LINES_KEPT = 512;
const kept = new Map();
export function lines(file) {
    let info;
    try { info = lstatSync(file); } catch { kept.delete(file); return []; }
    if (info.isSymbolicLink() || !info.isFile()) { kept.delete(file); return []; }
    let k = kept.get(file);
    if (k && (k.ino !== info.ino || k.dev !== info.dev || info.size < k.offset)) k = undefined;
    if (k && info.size === k.size && info.mtimeMs === k.mtimeMs) return k.all;
    if (!k) k = { ino: info.ino, dev: info.dev, offset: 0, rows: [], size: 0, mtimeMs: 0, all: [] };
    try {
        const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
            const want = info.size - k.offset;
            const buf = Buffer.alloc(Math.max(0, want));
            let got = 0;
            while (got < want) { const n = readSync(fd, buf, got, want - got, k.offset + got); if (n <= 0) break; got += n; }
            const read = buf.subarray(0, got);
            const end = read.lastIndexOf(0x0a);
            if (end >= 0) {
                for (const line of read.subarray(0, end).toString('utf8').split('\n')) { if (!line) continue; const j = parsed(line); if (j) k.rows.push(j); }
                k.offset += end + 1;
            }
            const tail = end >= 0 ? read.subarray(end + 1).toString('utf8') : read.toString('utf8');
            const last = tail.trim() ? parsed(tail) : null;
            k.all = last ? [...k.rows, last] : k.rows;
            k.size = k.offset + (end >= 0 ? got - end - 1 : got); k.mtimeMs = info.mtimeMs;
        } finally { closeSync(fd); }
    } catch { kept.delete(file); return []; }
    kept.delete(file); kept.set(file, k);
    if (kept.size > LINES_KEPT) kept.delete(kept.keys().next().value);
    return k.all;
}
const isFolder = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };

/* The folder: `dir`, else $TETHER_DIR, else the nearest .tether from `from` up. */
export function findFolder({ dir, env = process.env, from = process.cwd() } = {}) {
    if (dir) return resolve(from, dir);
    if (env[ENV_DIR]) return resolve(from, env[ENV_DIR]);
    for (let at = resolve(from); ; at = dirname(at)) {
        if (isFolder(join(at, FOLDER))) return join(at, FOLDER);
        if (dirname(at) === at) return null;
    }
}

/* One ask, and its answer: { ok, text, data?, held?, nokeeper?, late? }.
 * `onHeld(until)` is told when a person has to decide first. */
export async function ask(dir, verb, args = {}, { wait = WAIT_MS, grace = GRACE_MS, every = 150, onHeld } = {}) {
    mkdirSync(dir, { recursive: true });
    const id = randomUUID();
    appendFileSync(join(dir, 'asks.jsonl'), `${JSON.stringify({ id, at: new Date().toISOString(), op: verb, args })}\n`);
    let until = Date.now() + wait;
    let held = false; let heldUntil = null; let running = false;
    for (;;) {
        const mine = lines(join(dir, 'answers.jsonl')).filter((a) => a.ask === id);
        const answer = mine.find((a) => a.held !== true);
        if (answer) return { ok: answer.ok === true, text: String(answer.text ?? ''), ...(answer.data !== undefined ? { data: answer.data } : {}), ...(held ? { held } : {}) };
        /* The latest hold counts: a job run in a person's browser holds the ask again, longer.
           A hold marked running is the act itself, begun: it is waited for, and is no person's. */
        const hold = mine.filter((a) => a.held === true).at(-1);
        if (hold && hold.until !== heldUntil) {
            heldUntil = hold.until;
            const end = Date.parse(hold.until);
            until = (Number.isFinite(end) ? end : Date.now()) + grace;
            if (hold.running === true) running = true;
            else if (hold.taken === true) { /* the keeper has it: wait, no person yet */ }
            else {
                const first = !held;
                held = true;
                if (first) { try { onHeld?.(hold.until); } catch { /* the caller's */ } }
            }
        }
        if (Date.now() >= until) {
            if (running) return { ok: false, text: MAY_BE_DONE, ...(held ? { held } : {}), late: true, running: true };
            return held ? { ok: false, text: NOT_ANSWERED, held, late: true } : { ok: false, text: NO_KEEPER, nokeeper: true };
        }
        await new Promise((r) => setTimeout(r, every));
    }
}

/* WHAT HAPPENED LATER (a mail that came back, a scheduled send that failed): the keeper
 * appends a notice to the folder's notices.jsonl; here, those not read yet. Reading
 * marks them read (notices.read: how many were). `all`: the last ones, read or not. */
export function notices(dir, { all = false, mark = true, last = 50 } = {}) {
    const list = lines(join(dir, 'notices.jsonl')).filter((n) => typeof n.text === 'string');
    let seen = 0;
    try { seen = Number(readFileSync(join(dir, 'notices.read'), 'utf8').trim()) || 0; } catch { /* none read yet */ }
    if (seen > list.length) seen = 0;   /* the file was started again */
    const fresh = list.slice(seen);
    if (mark && fresh.length) { try { writeFileSync(join(dir, 'notices.read'), String(list.length)); } catch { /* told again next time */ } }
    return all ? list.slice(-last) : fresh;
}
export const sayNotices = (list) => list.map((n) => `- ${String(n.at ?? '').slice(0, 16).replace('T', ' ')} UTC${n.target?.title ? ` (${n.target.title})` : ''}: ${n.text}`).join('\n');

/* How a failed answer is headed: "Not done" only when nothing was done; an act that may have happened,
   or happened in part, is never said "not done" -- asking again would do it twice (loop 13). */
export function failed(text) {
    const t = String(text ?? '');
    if (/may have been (done|sent)|MAY have been|it may have been|maybe sent/i.test(t)) return `Uncertain, check before asking again: ${t}`;
    if (/done on \d+ of \d+|was changed, but|copied (to the Trash )?but|Sent, but|, but could not/i.test(t)) return `Done in part: ${t}`;
    return `Not done: ${t}`;
}

/* ---- MCP ---- */
const S = (description) => ({ type: 'string', description });
const CATS = { type: 'array', description: 'categories (labels): on Microsoft personal colour labels, invisible to the other participants; on Google and classic calendars written in the event itself, so its participants may see them, e.g. ["Internal"]; on update, [] clears them', items: { type: 'string' } };
const TARGET = S('a target you were given (see targets)');
const WHY = S('one short line for the person: why you do this');
/* What a sent, replied or forwarded message may also carry. */
const MAIL_OPTS = {
    cc: S('cc recipients, comma-separated, optional'), bcc: S('bcc recipients (hidden), comma-separated, optional'),
    format: S('"markdown" (default: sent as HTML and plain text) or "text" (sent exactly as written)'),
    draft: { type: 'boolean', description: 'keep it in Drafts instead of sending' },
    at: S('send it later, at this local date-time (e.g. 2026-11-02T08:30); until then it waits in Drafts (or the Outbox, Microsoft), where deleting it cancels'),
    signature: { type: 'boolean', description: 'false to leave out the mailbox signature' },
    attachments: { type: 'array', description: 'files to join, each { name, bytes } with bytes base64-encoded', items: { type: 'object', properties: { name: S('the file name'), bytes: S('the file as base64') }, required: ['bytes'] } },
    attach: S('a single file to join, as base64 bytes (shorthand for one attachment)'), attachName: S('the file name, with attach'),
};
const TAB = { type: 'number', description: 'which granted tab (its id from browser-tabs); your active one by default' };
const DELAY = { type: 'number', description: 'pause between the steps, in ms (0-2000); short, a little random, by default' };
/* Each with its MCP annotations (11-11, MCP review): a tool that only reads says so (readOnlyHint), the others
   that they may change things and reach outside -- the spec's defaults, said plainly. The keeper still decides. */
const annotationsOf = (name) => (name === 'withdraw' || name.startsWith('lease') ? { readOnlyHint: false, destructiveHint: false, openWorldHint: false } : name === 'targets' || name === 'pending' || name === 'notices' || reads(name.replace('-', '.'))
    ? { readOnlyHint: true, openWorldHint: false } : { readOnlyHint: false, destructiveHint: !/^(mail-send|mail-reply|mail-forward|calendar-create|contacts-create|files-write|terminal-open|terminal-type|browser-open|browser-click|browser-type|browser-key|browser-scroll|browser-drag|voicebox-)/.test(name), openWorldHint: true });
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required }, annotations: annotationsOf(name) });
/* Tool names use "-" where a verb has ".": terminal-run is terminal.run. */
export const TOOLS = [
    tool('targets', 'What you were given: each target, its kind, your level on it and its allow rules.'),
    tool('pending', 'Your own requests still waiting for a person to approve (id, what, why). Use it to find one to withdraw.'),
    tool('notices', 'What happened LATER to what you did: a mail that came back undelivered (or is delayed), a scheduled mail that could not leave or left late, an invitee who declined your event. New ones are also put before the answer of your next call, once. all:true shows the last ones again, read or not.', { all: { type: 'boolean', description: 'the last 50, already seen too' } }),
    tool('withdraw','Take back one of your own waiting requests (its id from pending): it leaves the person\'s screen as "withdrawn by the AI" and can no longer be approved. For a request you sent by mistake or that became wrong before it was approved.', { id: S('the request id, from pending'), reason: S('a short why, shown to the person, optional') }, ['id']),
    tool('lease', 'Ask a person ONCE for a while of autonomy, instead of one approval per action, when you have much to do: why, how long, about how many actions, and the list of what you will do -- each line one target, its actions (verbs like mail.move, or an MCP server\'s tool names) and a scope (a path, the first words of a command, a site, a mail folder, or the addresses and domains a mail may go to). Only what is listed goes without asking, never beyond your level; the rest is asked as before. It ends when its time is up, its actions are spent (the estimate and half again), or with lease-end.', {
        why: WHY, minutes: { type: 'number', description: `how long, in minutes (${MINUTES_MAX} at most)` }, estimate: { type: 'number', description: 'about how many actions' },
        lines: { type: 'array', items: { type: 'object', properties: { target: TARGET, actions: { type: 'array', items: { type: 'string' } }, scope: S('optional: a path, a command, a site, a mail folder, or addresses and domains') }, required: ['target', 'actions'] } },
    }, ['why', 'minutes', 'estimate', 'lines']),
    tool('lease-end', 'Say you are done: your autonomy ends now; what follows is asked as before.'),
    tool('terminal-open', 'Open a terminal on a target (a computer or a machine reached by SSH). On a machine it is ONE console shared with the person: they see what you type, and any key of theirs stops you.', { target: TARGET, why: WHY }, ['target']),
    tool('terminal-read', 'Read the screen of the terminal you opened on a target, from when you opened it. A password typed by the person shows as [hidden input]; the person may hide the console from you for a while.', { target: TARGET, lines: { type: 'number', description: 'how many lines back (40 by default)' } }, ['target']),
    tool('terminal-type', 'Type keys in the terminal you opened on a target (a person may have to approve; a destructive line always is). Never type a password: at a password prompt the person types it.', { target: TARGET, text: { type: 'string' }, enter: { type: 'boolean', description: 'press Enter after' }, why: WHY }, ['target', 'text']),
    tool('terminal-run', 'Run one command on a target and get its output and exit code; while a shared console is open it is shown there too. Depending on your level, a person approves it first: say why.', { target: TARGET, command: { type: 'string' }, timeout: { type: 'number', description: 'seconds, 60 by default, 600 at most' }, why: WHY }, ['target', 'command']),
    tool('files-list', 'List a folder on a target.', { target: TARGET, path: S('a folder; the target\'s own by default') }, ['target']),
    tool('files-read', 'Read a text file on a target.', { target: TARGET, path: { type: 'string' } }, ['target', 'path']),
    tool('files-search', 'Find files whose name or text holds a word, under a folder of a target.', { target: TARGET, text: { type: 'string' }, path: S('where to look; the whole folder by default') }, ['target', 'text']),
    tool('files-write', 'Write a text file on a target (made, or replaced).', { target: TARGET, path: { type: 'string' }, text: { type: 'string' }, why: WHY }, ['target', 'path', 'text']),
    tool('files-move', 'Move or rename a file or folder on a target.', { target: TARGET, from: { type: 'string' }, to: { type: 'string' }, why: WHY }, ['target', 'from', 'to']),
    tool('files-delete', 'Delete a file, or an empty folder, on a target.', { target: TARGET, path: { type: 'string' }, why: WHY }, ['target', 'path']),
    tool('browser-tabs', 'The browser tabs a person granted you (id, title, address).', { target: TARGET }, ['target']),
    tool('browser-open', 'Open a web address: in a granted tab (give tab), or a new tab. A person may approve: say why.', { target: TARGET, url: S('the address to open'), tab: TAB, why: WHY }, ['target', 'url']),
    tool('browser-shot', 'A screenshot of a granted tab (returned as a data: image URL).', { target: TARGET, tab: TAB }, ['target']),
    tool('browser-html', 'The HTML of a granted tab, or of one element (selector), or a readable text extract.', { target: TARGET, tab: TAB, selector: S('a CSS selector; the whole page by default'), readable: { type: 'boolean', description: 'a readable text extract instead of HTML' } }, ['target']),
    tool('browser-console', 'Recent console messages captured in a granted tab.', { target: TARGET, tab: TAB, lines: { type: 'number', description: 'how many back' } }, ['target']),
    tool('browser-eval', 'Run a JavaScript snippet in a granted tab and get its result (on Chrome even under a strict Content Security Policy). A person may approve: say why.', { target: TARGET, tab: TAB, script: S('JavaScript; its last value comes back'), why: WHY }, ['target', 'script']),
    tool('browser-click', 'Click in a granted tab, by CSS selector or by x,y (on Chrome a real click, the pointer moved there first). A person may approve: say why.', { target: TARGET, tab: TAB, selector: S('a CSS selector'), x: { type: 'number' }, y: { type: 'number' }, button: S('left (default), middle, right'), delay: DELAY, why: WHY }, ['target']),
    tool('browser-type', 'Type text in a granted tab (into the focused field, or a selector first), key by key on Chrome. A person may approve: say why.', { target: TARGET, tab: TAB, text: { type: 'string' }, selector: S('a field to focus first'), delay: DELAY, fast: { type: 'boolean', description: 'all the text at once, not key by key' }, why: WHY }, ['target', 'text']),
    tool('browser-key', 'Press a key or chord in a granted tab (Enter, ctrl+a). A person may approve: say why.', { target: TARGET, tab: TAB, key: { type: 'string' }, selector: S('an element to focus first'), delay: DELAY, why: WHY }, ['target', 'key']),
    tool('browser-scroll', 'Scroll a granted tab by dx,dy (or an element, by selector). A person may approve: say why.', { target: TARGET, tab: TAB, dx: { type: 'number' }, dy: { type: 'number' }, selector: S('an element to scroll'), delay: DELAY, why: WHY }, ['target']),
    tool('browser-upload', 'Put a file of this machine into a file input of a granted tab (or drop it on a drop zone), as if the person chose it; 25 MB at most. A person may approve: say why.', { target: TARGET, tab: TAB, selector: S('the file input, or a drop zone, as a CSS selector'), path: S('the file, on this machine'), name: S('its name in the page; the file name by default'), mime: S('its type, e.g. text/csv; none by default'), why: WHY }, ['target', 'selector', 'path']),
    tool('browser-drag', 'Drag in a granted tab from one point or element to another ("x,y" or a selector). A person may approve: say why.', { target: TARGET, tab: TAB, from: { type: 'string' }, to: { type: 'string' }, delay: DELAY, why: WHY }, ['target', 'from', 'to']),
    tool('mail-list', 'Recent messages of a mailbox target: who, subject, when — newest first. By default the last 30 days; give since and/or before (ISO date or date-time) to look at any past window, e.g. a given week or month.', { target: TARGET, mailbox: S('a folder; INBOX by default'), since: S('only messages on or after this date (ISO), optional'), before: S('only messages before this date (ISO), optional') }, ['target']),
    tool('mail-read', 'One message in full (headers and body) by its number (uid). An invitation also shows its date.', { target: TARGET, uid: S('the message id from a list (a number for IMAP, a long id for Microsoft)'), mailbox: S('a folder; INBOX by default') }, ['target', 'uid']),
    tool('mail-source', 'The raw source of a message (every header, both text and HTML bodies, attachments inline) — for when the readable view is not enough.', { target: TARGET, uid: S('the message id from a list'), mailbox: S('a folder; INBOX by default') }, ['target', 'uid']),
    tool('mail-open', 'A message by its reference (ref: mail:TARGET/MESSAGE-ID, as mail-list, mail-search and mail-read give it), in whatever folder it is now: its raw source, and where it was found. Cite a mail to the person by its ref, as a Markdown link [subject · sender](mail:...), rather than copying its text.', { ref: S('the mail reference, as given: mail:TARGET/MESSAGE-ID...'), target: S('optional: the target the reference names') }, ['ref']),
    tool('mail-attachment', "Download one of a message's attachments as base64, by its file name or its 1-based number.", { target: TARGET, uid: S('the message id from a list'), which: S('the attachment file name, or its number (1, 2, …)'), mailbox: S('a folder; INBOX by default') }, ['target', 'uid', 'which']),
    tool('mail-search', 'Messages whose text matches, briefly.', { target: TARGET, text: { type: 'string' }, mailbox: S('a folder; INBOX by default') }, ['target', 'text']),
    tool('mail-move', 'Move a message to another folder. A person may approve: say why.', { target: TARGET, uid: S('the message id from a list'), mailbox: S('the destination folder'), from: S('the folder it is in, as listed; INBOX by default'), why: WHY }, ['target', 'uid', 'mailbox']),
    tool('mail-flag', 'Mark a message read/unread or flagged/unflagged. A person may approve: say why.', { target: TARGET, uid: S('the message id from a list'), flag: S('read, unread, flagged or unflagged'), mailbox: S('its folder, as listed; INBOX by default'), why: WHY }, ['target', 'uid', 'flag']),
    tool('mail-delete', 'Delete a message by its number (uid): moved to Trash (Deleted Items on Microsoft), where it can be restored; one already in Trash is deleted for good. A person may approve: say why.', { target: TARGET, uid: S('the message id from a list'), mailbox: S('a folder; INBOX by default'), why: WHY }, ['target', 'uid']),
    tool('mail-send', 'Send a message from the mailbox. Write the body in Markdown: it leaves as formatted HTML and as plain text (format "text" to send it exactly as written). Cc and Bcc optional; files joined go all, or the send is refused. draft:true keeps it in Drafts instead of sending; at sends it later. The mailbox signature is added. "Sent" means accepted by the mail server: a mail that comes back undelivered is told to you later (notices), and so is a scheduled one that could not leave (Google and classic boxes; the Microsoft Outbox reports its own). A person may approve: say why.', { target: TARGET, to: S('recipients, comma-separated'), subject: { type: 'string' }, body: S('the message, in Markdown'), ...MAIL_OPTS, why: WHY }, ['target', 'to', 'subject', 'body']),
    tool('mail-reply', 'Reply to a message, in its thread (Re:, the original quoted under the answer). To its sender only; all:true also to everyone it went to. Body in Markdown (sent as HTML and plain text). The original files are not sent back; new ones may be joined. draft:true keeps it in Drafts; at sends it later. A person may approve: say why.', { target: TARGET, uid: S('the message id from a list'), mailbox: S('its folder; INBOX by default'), body: S('the answer, in Markdown'), all: { type: 'boolean', description: 'reply to all: the sender and everyone in To/Cc (only when asked)' }, ...MAIL_OPTS, why: WHY }, ['target', 'uid', 'body']),
    tool('mail-forward', 'Forward a message (Fwd:, a note above the original). Its files go with it by default; keep "none" to forward without them, or name the ones to keep. More files may be joined. draft:true keeps it in Drafts; at sends it later. A person may approve: say why.', { target: TARGET, uid: S('the message id from a list'), mailbox: S('its folder; INBOX by default'), to: S('recipients, comma-separated'), body: S('a note above the original, in Markdown, optional'), keep: S('the original files to keep: "all" (default), "none", or names/numbers comma-separated'), ...MAIL_OPTS, why: WHY }, ['target', 'uid', 'to']),
    tool('calendar-calendars', 'The calendars of a calendar target\'s account: its main one and those other people share with it (once added to its list: "Other calendars" on Google, accepted in Outlook), each with its id. Give an id as calendar to calendar-list or calendar-read; shared calendars are read only here.', { target: TARGET }, ['target']),
    tool('calendar-list', 'Events of a calendar target, soonest first. By default from now on; give from and/or to (ISO date or date-time) to look at any past or future window, e.g. a given week or month. Each event shows its categories. Give category to keep only one category\'s events.', { target: TARGET, calendar: S('another calendar of the account, by its id from calendar-calendars (one shared with you); the main calendar by default'), from: S('start of the window, ISO date or date-time; now by default'), to: S('end of the window, ISO; a year after "from" by default'), category: S('only the events of this category (Microsoft)') }, ['target']),
    tool('calendar-categories', "The calendar's categories — names and colours on Microsoft; on Google and classic calendars, the labels in use on events (no colours there). A read. A category is a personal label on Microsoft, invisible to the other participants; on Google and classic calendars it is written in the event, which its participants may see.", { target: TARGET }, ['target']),
    tool('calendar-category-add', 'Create a category in the calendar mailbox, with a colour (Microsoft; elsewhere a category exists as soon as an event wears it). On Microsoft a category is a personal colour label, invisible to the other participants. A person may approve: say why.', { target: TARGET, name: S('the category name, e.g. "Internal"'), color: S('a colour: red, orange, yellow, green, teal, blue, purple, cranberry, steel, grey, black, or a "dark ..." one, or "none"'), why: WHY }, ['target', 'name']),
    tool('calendar-category-rename', 'Rename a calendar category or change its colour, by its current name. On Microsoft, events already tagged keep the old name; on Google and classic calendars, the events wearing it are renamed (no colours there). A person may approve: say why.', { target: TARGET, name: S('its current name'), to: S('the new name, optional'), color: S('a new colour, optional'), why: WHY }, ['target', 'name']),
    tool('calendar-category-delete', 'Remove a calendar category by name: on Google and classic calendars, taken off the events wearing it; on Microsoft, taken off the list only -- events already tagged keep the name. A person may approve: say why.', { target: TARGET, name: S('the category name'), why: WHY }, ['target', 'name']),
    tool('calendar-read', 'One event in full by its id. Give calendar (an id from calendar-calendars) for an event of another calendar of the account.', { target: TARGET, id: { type: 'string' }, calendar: S('the calendar the event is in, when not the main one') }, ['target', 'id']),
    tool('calendar-freebusy', "See when other people are busy, to find a time together (Microsoft; classic calendars whose server shares it). Returns only busy/free blocks over the window, never their calendar contents. A read.", { target: TARGET, who: S('the people, comma-separated email addresses (up to 20)'), from: S('start of the window, local ISO date or date-time; now by default'), to: S('end of the window, local ISO; 7 days after "from" by default') }, ['target', 'who']),
    tool('calendar-create', 'Create an event, with notes and invitees, and a Teams meeting by default once there are invitees (Microsoft only). Times are the person\'s local time. A person may approve: say why.', { target: TARGET, calendar: S('another calendar of the account (its id from calendar-calendars), one shared with you where your account may write; the main calendar by default'), title: { type: 'string' }, start: S('local ISO date-time, or a date for all-day'), end: S('local ISO date-time, or for all-day the day AFTER the last one (2026-11-10 to 2026-11-11 is one day; the same date twice is one day too); the result says the days covered'), where: S('a place, optional'), notes: S('the event body/notes, optional'), with: S('invitees, comma-separated emails, optional: Microsoft sends them an invitation; a classic (CalDAV) server only if it schedules -- the result says which; an invitee who later declines is told to you'), online: S('"teams" for a Teams meeting (the default when there are invitees), or "none" (Microsoft)'), categories: CATS, why: WHY }, ['target', 'title', 'start', 'end']),
    tool('calendar-attach', 'Join a file to an event. On Microsoft it reaches every participant on the next invitation update/resend; elsewhere it is kept inside the event (refused if the server drops it). The result says who sees it. Refused if a participant is external, unless share:true. A person may approve: say why.', { target: TARGET, id: S('the event id from a list'), attach: S('the file as base64 bytes'), attachName: S('the file name'), share: { type: 'boolean', description: 'attach even though a participant is external' }, why: WHY }, ['target', 'id', 'attach']),
    tool('calendar-detach', 'Remove an attachment from an event, by its file name or 1-based number. A person may approve: say why.', { target: TARGET, id: S('the event id from a list'), which: S('the attachment file name, or its number'), why: WHY }, ['target', 'id', 'which']),
    tool('calendar-delete', 'Delete an event. On Google and classic calendars a repeating event has ONE id for the whole series (the list marks it): delete removes every occurrence; update and respond change the series, and a date changed on its own keeps its own values (the result names it). Yours with invitees: they get a cancellation (said in the result). One you were invited to: only taken off this calendar, the organiser is not told -- use calendar-respond decline to say no. A person may approve: say why.', { target: TARGET, calendar: S('another calendar of the account (its id from calendar-calendars), one shared with you where your account may write; the main calendar by default'), id: S('the event id from a list'), why: WHY }, ['target', 'id']),
    tool('calendar-respond', 'Answer a meeting invitation — accept, decline or tentative. The result says whether the organiser is told (a classic CalDAV server tells them only if it schedules). A person may approve: say why.', { target: TARGET, id: S('the event id from a list'), answer: S('accept, decline or tentative'), comment: S('a short note to the organiser, optional'), why: WHY }, ['target', 'id', 'answer']),
    tool('calendar-update', 'Change an event — any of title, start, end, where, notes, invitees, categories, online meeting (Teams: Microsoft only). Changing the notes never removes an existing Teams meeting; use online "teams" to re-add one, or "none" to remove it. A person may approve: say why.', { target: TARGET, calendar: S('another calendar of the account (its id from calendar-calendars), one shared with you where your account may write; the main calendar by default'), id: S('the event id from a list'), title: S('new title, optional'), start: S('new start, local ISO, optional'), end: S('new end, local ISO, optional; for all-day the day after the last one, as on create'), where: S('new place, optional'), notes: S('new body/notes, optional'), with: S('the invitees, comma-separated emails, optional: the WHOLE list -- one left out gets a cancellation; the result says who gets the update'), online: S('"teams" to add/keep a Teams meeting, "none" to remove it; leave out to keep whatever is there'), categories: CATS, why: WHY }, ['target', 'id']),
    tool('contacts-list', 'The contacts of an address-book target: name, emails, phones.', { target: TARGET }, ['target']),
    tool('contacts-search', 'Contacts whose name or email matches a word, briefly.', { target: TARGET, text: S('a name or part of one to look for') }, ['target', 'text']),
    tool('contacts-read', 'One contact in full by its id.', { target: TARGET, id: { type: 'string' } }, ['target', 'id']),
    tool('contacts-create', 'Create a contact. A person may approve: say why.', { target: TARGET, name: S('the full name'), email: S('an email address, optional'), phone: S('a phone number, optional'), why: WHY }, ['target']),
    tool('contacts-update', 'Change a contact — name, email or phone; only that, the rest of the card is kept. A new email or phone becomes the first one, the others kept; with type, it replaces the one of that type instead (an empty value with a type removes it). On Microsoft, a phone with no type is the mobile number, an email has no type, and 3 emails at most are kept (a 4th pushes the last one out; the card and the result name it). A person may approve: say why.', { target: TARGET, id: S('the contact id from a list'), name: S('new name, optional'), email: S('email to add first, optional'), phone: S('phone to add first, optional'), type: S('optional: work, home or mobile — replace the email/phone of that type'), why: WHY }, ['target', 'id']),
    tool('contacts-delete', 'Delete a contact. A person may approve: say why.', { target: TARGET, id: S('the contact id from a list'), why: WHY }, ['target', 'id']),
    tool('voicebox-volume', 'Set the volume of a voice box (a target of kind voicebox), 0 to 100: when the person asks it louder or softer ("a little": about 10, "a lot": about 25).', { target: TARGET, level: { type: 'number', description: '0 to 100' }, why: WHY }, ['target', 'level']),
    tool('voicebox-alert', 'Make a voice box sound an alert (chime, bright light) until someone presses its button: for what must not be missed.', { target: TARGET, text: S('what the alert is about, shown with it'), why: WHY }, ['target']),
    tool('voicebox-play', 'Play a sound on a voice box: a .wav file of this machine (16-bit PCM, mono or stereo, any rate), at most about a minute. For a sound, a sample, a recorded message; to speak, tell with to instead.', { target: TARGET, path: S('the .wav file, a file of this machine'), why: WHY }, ['target', 'path']),
    tool('voicebox-listen', 'Play on a voice box, without end, what an internet address gives: a radio stream, a podcast episode, a music file, a playlist (.m3u, .pls). Its server reads it and sends it on until it ends, voicebox-stop, or the person presses the button or says the wake word. For "put on France Inter", find the station\'s stream address.', { target: TARGET, url: S('the http(s) address of the sound'), name: S('what it is, said in the journal: "France Inter"'), why: WHY }, ['target', 'url']),
    tool('voicebox-speak', 'Say a sentence aloud on a voice box exactly as written, to ANOTHER device in the room that listens -- a Google Home, an Alexa: "OK Google, règle la climatisation sur 20 degrés." (its call is said only this way). The box then listens: what it hears in the next 20 s comes back in the conversation as a message marked as that device\'s answer. To speak to the person, tell with to instead.', { target: TARGET, text: S('the sentence, the device\'s call first'), why: WHY }, ['target', 'text']),
    tool('voicebox-stop', 'Stop what a voice box plays (voicebox-listen).', { target: TARGET, why: WHY }, ['target']),
    tool('voicebox-update', 'Update a voice box over its Wi-Fi with a firmware you built (the program image alone, e.g. build/gambeli.bin, not a merged image): it downloads it, checks it, installs it and restarts. Say why.', { target: TARGET, path: S('the program image, a file of this machine'), version: S('its version, said in the journal'), why: WHY }, ['target', 'path']),
    tool('device-flash', 'Flash a device plugged by USB into a person\'s computer or Android phone (a target of kind device), with a firmware file of this machine: you hand the file over, the person approves, plugs the device in and clicks; it is flashed from their browser, then they choose its Wi-Fi. Waits until it is done, up to 30 minutes. Say why.', { target: TARGET, path: S('the firmware image to write at address 0, a file of this machine (for an ESP32: the merged .bin)'), name: S('what the device is called, shown to the person'), room: S('where it goes, e.g. Living room: its name once paired'), pair: { type: 'boolean', description: 'true: once on the Wi-Fi, the device is paired with the application whose page flashed it (a voice box)' }, wifi: { type: 'boolean', description: 'false: flash only, no Wi-Fi asked' }, why: WHY }, ['target', 'path']),
    tool('contacts-attach', "Set a contact's photo. A person may approve: say why.", { target: TARGET, id: S('the contact id from a list'), attach: S('the photo as base64 bytes'), attachName: S('the file name, optional'), why: WHY }, ['target', 'id', 'attach']),
];
/* THE EXTERNAL TOOLS OFFERED TO THIS AGENT (external MCP servers the keeper reaches for it): read from
 * its folder's tools.json, which the keeper writes. Only what to show and how to name it: the keeper
 * checks every call against its own catalog and rights. Each, as the agent sees it: { name,
 * description, inputSchema }; behind it { target, tool }. */
export function externalTools(dir) {
    try {
        const file = join(dir, TOOLS_FILE);
        if (lstatSync(file).isSymbolicLink()) return [];
        const j = JSON.parse(readFileSync(file, 'utf8'));
        const own = new Set(TOOLS.map((t) => t.name));
        return (Array.isArray(j?.tools) ? j.tools : []).filter((t) => t && typeof t.name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(t.name) && !own.has(t.name)
            && typeof t.target === 'string' && typeof t.tool === 'string').slice(0, 1000);
    } catch { return []; }
}
const shownTool = (t) => ({ name: t.name, ...(typeof t.title === 'string' && t.title ? { title: t.title } : {}), description: String(t.description ?? ''), inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} }, ...(t.annotations && typeof t.annotations === 'object' && Object.keys(t.annotations).length ? { annotations: t.annotations } : {}) });
/* How often the agent's MCP server looks whether its external tools changed. */
export const TOOLS_EVERY_MS = 1000;
/* A tool's arguments as the keeper reads them: [verb, args], or null. */
export function asked(name, a = {}) {
    if (!TOOLS.some((t) => t.name === name)) return null;
    const verb = name === 'targets' ? 'targets' : name.replace('-', '.');
    const keys = Object.keys(TOOLS.find((t) => t.name === name).inputSchema.properties);
    return [verb, Object.fromEntries(keys.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]))];
}
/* The protocol versions it speaks (the newest first): one asked for is answered with it, any other with the newest (MCP spec, lifecycle). */
export const KNOWN_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export function serve(dir, { input = process.stdin, output = process.stdout, wait, every = TOOLS_EVERY_MS } = {}) {
    const reply = (id, result, error) => output.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) })}\n`);
    const rl = createInterface({ input });
    /* Its external tools changed (a right given or taken, the server's own list): the agent is told, once it said hello. */
    let ready = false;
    let said = JSON.stringify(externalTools(dir).map(shownTool));
    const look = setInterval(() => {
        const now = JSON.stringify(externalTools(dir).map(shownTool));
        if (now === said) return;
        said = now;
        if (ready) output.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n`);
    }, every);
    look.unref?.();
    rl.on('close', () => clearInterval(look));
    rl.on('line', async (line) => {
        const m = parsed(line);
        if (m?.method === 'notifications/initialized') { ready = true; return undefined; }
        if (!m || m.id === undefined) return;
        if (m.method === 'initialize') return reply(m.id, { protocolVersion: KNOWN_VERSIONS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : KNOWN_VERSIONS[0], capabilities: { tools: { listChanged: true } }, serverInfo: { name: NAME, version: VERSION } });
        if (m.method === 'tools/list') { const ext = externalTools(dir); said = JSON.stringify(ext.map(shownTool)); return reply(m.id, { tools: [...TOOLS, ...ext.map(shownTool)] }); }
        if (m.method === 'ping') return reply(m.id, {});
        if (m.method === 'tools/call') {
            const { name, arguments: a = {} } = m.params ?? {};
            if (name === 'notices') {
                const list = notices(dir, { all: a.all === true || a.all === 'true' });
                return reply(m.id, { content: [{ type: 'text', text: list.length ? sayNotices(list) : 'Nothing new happened since.' }] });
            }
            /* A tool of an external server: asked of the keeper as mcp.call, the why kept apart (it is the person's, not the server's). */
            const ext = TOOLS.some((t) => t.name === name) ? null : externalTools(dir).find((t) => t.name === name);
            if (ext) {
                const { why, ...rest } = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
                /* `why: true`: the why was added by Tether (the tool has none of its own). */
                const own = ext.why !== true;
                const args = own ? { ...rest, ...(why !== undefined ? { why } : {}) } : rest;
                const r = await ask(dir, 'mcp.call', { target: ext.target, tool: ext.tool, arguments: args, ...(!own && why !== undefined ? { why } : {}) }, wait ? { wait } : {});
                const fresh = notices(dir);
                const since = fresh.length ? `Since your last call:\n${sayNotices(fresh)}\n\n` : '';
                /* Its pictures and sounds, as MCP content (11-11). */
                const { text, media } = r.ok ? splitMedia(r.text) : { text: r.text, media: [] };
                const saved = saveMedia(dir, media);
                return reply(m.id, { content: [{ type: 'text', text: `${since}${r.ok ? text : failed(text)}${saved.length ? `\n${saved.join('\n')}` : ''}` }, ...media.filter((x) => x.type !== 'file').map((x) => ({ type: x.type, data: x.data, mimeType: x.mimeType }))], ...(r.ok ? {} : { isError: true }) });
            }
            const what = asked(name, a);
            if (!what) return reply(m.id, undefined, { code: -32601, message: `no tool ${name}` });
            /* A file handed over (a firmware): copied from the agent's machine into its folder's files/, where the keeper takes it. */
            if (['device.flash', 'voicebox.update', 'voicebox.play', 'browser.upload'].includes(what[0]) && what[1].path !== undefined) {
                if (what[0] === 'browser.upload' && what[1].name === undefined) what[1].name = String(what[1].path).split('/').pop();
                try {
                    const bytes = readFileSync(resolve(String(what[1].path)));
                    const name = `${randomUUID()}.bin`;
                    mkdirSync(join(dir, 'files'), { recursive: true });
                    writeFileSync(join(dir, 'files', name), bytes);
                    what[1].imageFile = name; delete what[1].path;
                } catch (e) {
                    return reply(m.id, { content: [{ type: 'text', text: `Not done: the file could not be read (${e.code ?? e.message})` }], isError: true });
                }
            }
            const r = await ask(dir, what[0], what[1], wait ? { wait } : {});
            /* MCP over standard input cannot wake the agent: what happened later comes first in its next answer. */
            const fresh = notices(dir);
            const since = fresh.length ? `Since your last call:\n${sayNotices(fresh)}\n\n` : '';
            return reply(m.id, { content: [{ type: 'text', text: `${since}${r.ok ? r.text : failed(r.text)}` }], ...(r.ok ? {} : { isError: true }) });
        }
        return reply(m.id, undefined, { code: -32601, message: `no method ${m.method}` });
    });
    return rl;
}

const HERE = fileURLToPath(import.meta.url);
const main = (() => { try { return realpathSync(process.argv[1] ?? '') === realpathSync(HERE); } catch { return false; } })();
if (main) {
    const at = process.argv.indexOf('--dir');
    const dir = findFolder({ dir: at >= 0 ? process.argv[at + 1] : undefined });
    if (!dir) { process.stderr.write(`No ${FOLDER} folder: give --dir FOLDER.\n`); process.exit(2); }
    /* Under a relay (02-11): a new version installed is taken up between two requests, the session never
       restarted. --child: the server itself, as the relay starts it. */
    if (process.argv.includes('--child') || process.env.TETHER_NO_RELAY === '1' || process.env.MCP_RELAYED === '1') serve(dir);
    else void import('./relay.mjs').then(({ relay }) => relay({ args: [HERE, ...process.argv.slice(2), '--child'], packageJson: join(dirname(HERE), '..', 'package.json') })).catch(() => serve(dir));
}
