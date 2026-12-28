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
import { TOOLS_FILE, splitMedia, saveMedia, savedHere } from './external.mjs';
import { reads } from './verbs.mjs';
import { textOfTool } from './help.mjs';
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
/* A list, as an array or as a text with commas: both taken (the common convention, rule 4); asked() makes it the text. */
const LIST = (description) => ({ anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description });
const LISTED = ['to', 'cc', 'bcc', 'with', 'who', 'keep'];
const CATS = { type: 'array', description: 'categories (labels): on Microsoft personal colour labels, invisible to the other participants; on Google and classic calendars written in the event itself, so its participants may see them, e.g. ["Internal"]; on update, [] clears them', items: { type: 'string' } };
const TARGET = S('a target you were given (see targets)');
const WHY = S('one short line for the person: why you do this');
/* What a sent, replied or forwarded message may also carry. */
const MAIL_OPTS = {
    cc: LIST('cc recipients, comma-separated or an array, optional'), bcc: LIST('bcc recipients (hidden), comma-separated or an array, optional'),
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
const annotationsOf = (name) => (name === 'withdraw' || name === 'propose' || name.startsWith('lease') ? { readOnlyHint: false, destructiveHint: false, openWorldHint: false } : name === 'targets' || name === 'pending' || name === 'notices' || reads(name.replace('-', '.'))
    ? { readOnlyHint: true, openWorldHint: false } : { readOnlyHint: false, destructiveHint: !/^(mail-send|mail-reply|mail-forward|calendar-create|contacts-create|files-write|terminal-open|terminal-type|browser-open|browser-click|browser-type|browser-key|browser-scroll|browser-drag|voicebox-)/.test(name), openWorldHint: true });
/* Its description is the verb's one text (server/help.mjs, VERBS): the same as `tether KIND VERB --help` says. */
const tool = (name, properties = {}, required = []) => ({ name, description: textOfTool(name), inputSchema: { type: 'object', properties, required }, annotations: annotationsOf(name) });
/* Tool names use "-" where a verb has ".": terminal-run is terminal.run. */
export const TOOLS = [
    tool('targets'),
    tool('pending'),
    tool('notices', { all: { type: 'boolean', description: 'the last 50, already seen too' } }),
    tool('withdraw', { id: S('the request id, from pending'), reason: S('a short why, shown to the person, optional') }, ['id']),
    tool('lease', {
        why: WHY, minutes: { type: 'number', description: `how long, in minutes (${MINUTES_MAX} at most)` }, estimate: { type: 'number', description: 'about how many actions' },
        lines: { type: 'array', items: { type: 'object', properties: { target: TARGET, actions: { type: 'array', items: { type: 'string' } }, scope: S('optional: a path, a command, a site, a mail folder, or addresses and domains') }, required: ['target', 'actions'] } },
    }, ['why', 'minutes', 'estimate', 'lines']),
    tool('lease-end'),
    tool('propose', {
        target: TARGET, item: S('the setting, as the target lists it (targets)'),
        values: { type: 'object', description: 'its fields and their new values: {"memory": "4G"}; a size as 4G, 512M or 1.5T', additionalProperties: { type: ['string', 'number'] } },
        for: S('how long, when the item may be given for a while: 15m, 1h, 4h, 1d, 7d, 30d or always'), why: WHY,
    }, ['target', 'item', 'values', 'why']),
    tool('terminal-open', { target: TARGET, why: WHY }, ['target']),
    tool('terminal-read', { target: TARGET, lines: { type: 'number', description: 'how many lines back (40 by default)' } }, ['target']),
    tool('terminal-type', { target: TARGET, text: { type: 'string' }, enter: { type: 'boolean', description: 'press Enter after' }, why: WHY }, ['target', 'text']),
    tool('terminal-run', { target: TARGET, command: { type: 'string' }, timeout: { type: 'number', description: 'seconds, 60 by default, 600 at most' }, why: WHY }, ['target', 'command']),
    tool('files-list', { target: TARGET, path: S('a folder; the target\'s own by default') }, ['target']),
    tool('files-read', { target: TARGET, path: { type: 'string' } }, ['target', 'path']),
    tool('files-download', { target: TARGET, path: S('the file to save onto your disk: any type, any size') }, ['target', 'path']),
    tool('files-search', { target: TARGET, text: { type: 'string' }, path: S('where to look; the whole folder by default') }, ['target', 'text']),
    tool('files-write', { target: TARGET, path: { type: 'string' }, text: { type: 'string' }, why: WHY }, ['target', 'path', 'text']),
    tool('files-move', { target: TARGET, from: { type: 'string' }, to: { type: 'string' }, why: WHY }, ['target', 'from', 'to']),
    tool('files-delete', { target: TARGET, path: { type: 'string' }, why: WHY }, ['target', 'path']),
    tool('browser-tabs', { target: TARGET }, ['target']),
    tool('browser-open', { target: TARGET, url: S('the address to open'), tab: TAB, why: WHY }, ['target', 'url']),
    tool('browser-shot', { target: TARGET, tab: TAB }, ['target']),
    tool('browser-html', { target: TARGET, tab: TAB, selector: S('a CSS selector; the whole page by default'), readable: { type: 'boolean', description: 'a readable text extract instead of HTML' } }, ['target']),
    tool('browser-console', { target: TARGET, tab: TAB, lines: { type: 'number', description: 'how many back' } }, ['target']),
    tool('browser-eval', { target: TARGET, tab: TAB, script: S('JavaScript; its last value comes back'), why: WHY }, ['target', 'script']),
    tool('browser-click', { target: TARGET, tab: TAB, selector: S('a CSS selector'), x: { type: 'number' }, y: { type: 'number' }, button: S('left (default), middle, right'), delay: DELAY, why: WHY }, ['target']),
    tool('browser-type', { target: TARGET, tab: TAB, text: { type: 'string' }, selector: S('a field to focus first'), delay: DELAY, fast: { type: 'boolean', description: 'all the text at once, not key by key' }, why: WHY }, ['target', 'text']),
    tool('browser-key', { target: TARGET, tab: TAB, key: { type: 'string' }, selector: S('an element to focus first'), delay: DELAY, why: WHY }, ['target', 'key']),
    tool('browser-scroll', { target: TARGET, tab: TAB, dx: { type: 'number' }, dy: { type: 'number' }, selector: S('an element to scroll'), delay: DELAY, why: WHY }, ['target']),
    tool('browser-upload', { target: TARGET, tab: TAB, selector: S('the file input, or a drop zone, as a CSS selector'), path: S('the file, on this machine'), name: S('its name in the page; the file name by default'), mime: S('its type, e.g. text/csv; none by default'), why: WHY }, ['target', 'selector', 'path']),
    tool('browser-drag', { target: TARGET, tab: TAB, from: { type: 'string' }, to: { type: 'string' }, delay: DELAY, why: WHY }, ['target', 'from', 'to']),
    tool('mail-list', { target: TARGET, mailbox: S('a folder; INBOX by default'), since: S('only messages on or after this date (ISO), optional'), before: S('only messages before this date (ISO), optional') }, ['target']),
    tool('mail-read', { target: TARGET, uid: S('the message id from a list (a number for IMAP, a long id for Microsoft)'), mailbox: S('a folder; INBOX by default') }, ['target', 'uid']),
    tool('mail-source', { target: TARGET, uid: S('the message id from a list'), mailbox: S('a folder; INBOX by default') }, ['target', 'uid']),
    tool('mail-open', { ref: S('the mail reference, as given: mail:TARGET/MESSAGE-ID...'), target: S('optional: the target the reference names') }, ['ref']),
    tool('mail-attachment', { target: TARGET, uid: S('the message id from a list'), which: S('the attachment file name, or its number (1, 2, …)'), mailbox: S('a folder; INBOX by default') }, ['target', 'uid', 'which']),
    tool('mail-search', { target: TARGET, text: { type: 'string' }, mailbox: S('a folder; INBOX by default') }, ['target', 'text']),
    tool('mail-move', { target: TARGET, uid: S('the message id from a list'), mailbox: S('the destination folder'), from: S('the folder it is in, as listed; INBOX by default'), why: WHY }, ['target', 'uid', 'mailbox']),
    tool('mail-flag', { target: TARGET, uid: S('the message id from a list'), flag: S('read, unread, flagged or unflagged'), mailbox: S('its folder, as listed; INBOX by default'), why: WHY }, ['target', 'uid', 'flag']),
    tool('mail-delete', { target: TARGET, uid: S('the message id from a list'), mailbox: S('a folder; INBOX by default'), why: WHY }, ['target', 'uid']),
    tool('mail-send', { target: TARGET, to: LIST('recipients, comma-separated or an array'), subject: { type: 'string' }, body: S('the message, in Markdown'), ...MAIL_OPTS, why: WHY }, ['target', 'to', 'subject', 'body']),
    tool('mail-reply', { target: TARGET, uid: S('the message id from a list'), mailbox: S('its folder; INBOX by default'), body: S('the answer, in Markdown'), all: { type: 'boolean', description: 'reply to all: the sender and everyone in To/Cc (only when asked)' }, ...MAIL_OPTS, why: WHY }, ['target', 'uid', 'body']),
    tool('mail-forward', { target: TARGET, uid: S('the message id from a list'), mailbox: S('its folder; INBOX by default'), to: LIST('recipients, comma-separated or an array'), body: S('a note above the original, in Markdown, optional'), keep: LIST('the original files to keep: "all" (default), "none", or names/numbers comma-separated (or an array)'), ...MAIL_OPTS, why: WHY }, ['target', 'uid', 'to']),
    tool('calendar-calendars', { target: TARGET }, ['target']),
    tool('calendar-list', { target: TARGET, calendar: S('another calendar of the account, by its id from calendar-calendars (one shared with you); the main calendar by default'), from: S('start of the window, ISO date or date-time; now by default'), to: S('end of the window, ISO; a year after "from" by default'), category: S('only the events of this category (Microsoft)') }, ['target']),
    tool('calendar-categories', { target: TARGET }, ['target']),
    tool('calendar-category-add', { target: TARGET, name: S('the category name, e.g. "Internal"'), color: S('a colour: red, orange, yellow, green, teal, blue, purple, cranberry, steel, grey, black, or a "dark ..." one, or "none"'), why: WHY }, ['target', 'name']),
    tool('calendar-category-rename', { target: TARGET, name: S('its current name'), to: S('the new name, optional'), color: S('a new colour, optional'), why: WHY }, ['target', 'name']),
    tool('calendar-category-delete', { target: TARGET, name: S('the category name'), why: WHY }, ['target', 'name']),
    tool('calendar-read', { target: TARGET, id: { type: 'string' }, calendar: S('the calendar the event is in, when not the main one') }, ['target', 'id']),
    tool('calendar-freebusy', { target: TARGET, who: LIST('the people, email addresses comma-separated or an array (up to 20)'), from: S('start of the window, local ISO date or date-time; now by default'), to: S('end of the window, local ISO; 7 days after "from" by default') }, ['target', 'who']),
    tool('calendar-create', { target: TARGET, calendar: S('another calendar of the account (its id from calendar-calendars), one shared with you where your account may write; the main calendar by default'), title: { type: 'string' }, start: S('local ISO date-time, or a date for all-day'), end: S('local ISO date-time, or for all-day the day AFTER the last one (2026-11-10 to 2026-11-11 is one day; the same date twice is one day too); the result says the days covered'), where: S('a place, optional'), notes: S('the event body/notes, optional'), with: LIST('invitees, emails comma-separated or an array, optional: Microsoft sends them an invitation; a classic (CalDAV) server only if it schedules -- the result says which; an invitee who later declines is told to you'), online: S('"teams" for a Teams meeting (the default when there are invitees), or "none" (Microsoft)'), categories: CATS, why: WHY }, ['target', 'title', 'start', 'end']),
    tool('calendar-attach', { target: TARGET, calendar: S('another calendar of the account (its id from calendar-calendars), one shared with you where your account may write; the main calendar by default'), id: S('the event id from a list'), attach: S('the file as base64 bytes'), attachName: S('the file name'), share: { type: 'boolean', description: 'attach even though a participant is external' }, why: WHY }, ['target', 'id', 'attach']),
    tool('calendar-detach', { target: TARGET, calendar: S('another calendar of the account (its id from calendar-calendars), one shared with you where your account may write; the main calendar by default'), id: S('the event id from a list'), which: S('the attachment file name, or its number'), why: WHY }, ['target', 'id', 'which']),
    tool('calendar-delete', { target: TARGET, calendar: S('another calendar of the account (its id from calendar-calendars), one shared with you where your account may write; the main calendar by default'), id: S('the event id from a list'), why: WHY }, ['target', 'id']),
    tool('calendar-respond', { target: TARGET, id: S('the event id from a list'), answer: S('accept, decline or tentative'), comment: S('a short note to the organiser, optional'), why: WHY }, ['target', 'id', 'answer']),
    tool('calendar-update', { target: TARGET, calendar: S('another calendar of the account (its id from calendar-calendars), one shared with you where your account may write; the main calendar by default'), id: S('the event id from a list'), title: S('new title, optional'), start: S('new start, local ISO, optional'), end: S('new end, local ISO, optional; for all-day the day after the last one, as on create'), where: S('new place, optional'), notes: S('new body/notes, optional'), with: LIST('the invitees, emails comma-separated or an array, optional: the WHOLE list -- one left out gets a cancellation; the result says who gets the update'), online: S('"teams" to add/keep a Teams meeting, "none" to remove it; leave out to keep whatever is there'), categories: CATS, why: WHY }, ['target', 'id']),
    tool('contacts-list', { target: TARGET }, ['target']),
    tool('contacts-search', { target: TARGET, text: S('a name or part of one to look for') }, ['target', 'text']),
    tool('contacts-read', { target: TARGET, id: { type: 'string' } }, ['target', 'id']),
    tool('contacts-create', { target: TARGET, name: S('the full name'), email: S('an email address, optional'), phone: S('a phone number, optional'), why: WHY }, ['target']),
    tool('contacts-update', { target: TARGET, id: S('the contact id from a list'), name: S('new name, optional'), email: S('email to add first, optional'), phone: S('phone to add first, optional'), type: S('optional: work, home or mobile — replace the email/phone of that type'), why: WHY }, ['target', 'id']),
    tool('contacts-delete', { target: TARGET, id: S('the contact id from a list'), why: WHY }, ['target', 'id']),
    tool('voicebox-volume', { target: TARGET, level: { type: 'number', description: '0 to 100' }, why: WHY }, ['target', 'level']),
    tool('voicebox-alert', { target: TARGET, text: S('what the alert is about, shown with it'), why: WHY }, ['target']),
    tool('voicebox-play', { target: TARGET, path: S('the .wav file, a file of this machine'), why: WHY }, ['target', 'path']),
    tool('voicebox-listen', { target: TARGET, url: S('the http(s) address of the sound'), name: S('what it is, said in the journal: "France Inter"'), why: WHY }, ['target', 'url']),
    tool('voicebox-speak', { target: TARGET, text: S('the sentence, the device\'s call first'), why: WHY }, ['target', 'text']),
    tool('voicebox-stop', { target: TARGET, why: WHY }, ['target']),
    tool('voicebox-log', { target: TARGET, lines: { type: 'number', description: 'how many of the last lines, 1 to 400 (100 by default)' } }, ['target']),
    tool('voicebox-cast-find', { target: TARGET }, ['target']),
    tool('voicebox-cast', { target: TARGET, device: S('its id, from voicebox-cast-find'), path: S('a file of this machine: a picture, a video or a sound (20 MB at most)'), url: S('or an http(s) address the device fetches itself (a public picture, video, sound or stream)'), type: S('image, video or audio; or its exact type (image/png, video/mp4, audio/mpeg): found from the file when left out'), why: WHY }, ['target', 'device']),
    tool('voicebox-update', { target: TARGET, path: S('the program image, a file of this machine'), version: S('its version, said in the journal'), why: WHY }, ['target', 'path']),
    tool('device-flash', { target: TARGET, path: S('the firmware image to write at address 0, a file of this machine (for an ESP32: the merged .bin)'), name: S('what the device is called, shown to the person'), room: S('where it goes, e.g. Living room: its name once paired'), pair: { type: 'boolean', description: 'true: once on the Wi-Fi, the device is paired with the application whose page flashed it (a voice box)' }, wifi: { type: 'boolean', description: 'false: flash only, no Wi-Fi asked' }, why: WHY }, ['target', 'path']),
    tool('device-talk', { target: TARGET, lines: { type: 'array', description: 'what to send, 1 to 20 lines, 1024 bytes in all: a text (sent with a line end), { hex: "49 4d 50" } (these bytes), or { improv: { cmd: 4, strings: [] } } (an Improv serial command: 2 state, 3 info, 4 scan, 0xc0... never 1, the Wi-Fi password)', items: { type: ['string', 'object'] } }, seconds: { type: 'number', description: 'how long to listen after the last line, 5 to 60 seconds (10 by default)' }, name: S('what the device is called, shown to the person'), why: WHY }, ['target', 'lines']),
    tool('device-log', { target: TARGET, seconds: { type: 'number', description: 'how long to listen, 5 to 120 seconds (30 by default)' }, name: S('what the device is called, shown to the person'), why: WHY }, ['target']),
    tool('contacts-attach', { target: TARGET, id: S('the contact id from a list'), attach: S('the photo as base64 bytes'), attachName: S('the file name, optional'), why: WHY }, ['target', 'id', 'attach']),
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
    return [verb, Object.fromEntries(keys.filter((k) => a[k] !== undefined).map((k) => [k, LISTED.includes(k) && Array.isArray(a[k]) ? a[k].map((x) => String(x).trim()).filter(Boolean).join(',') : a[k]]))];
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
            if (['device.flash', 'voicebox.update', 'voicebox.play', 'voicebox.cast', 'browser.upload'].includes(what[0]) && what[1].path !== undefined) {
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
            return reply(m.id, { content: [{ type: 'text', text: `${since}${r.ok ? savedHere(dir, r.text) : failed(r.text)}` }], ...(r.ok ? {} : { isError: true }) });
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
