#!/usr/bin/env node
/* THE COMMAND: the verbs for any agent or script that can run a command. It
 * asks through the same folder as the MCP server (server/mcp.mjs), and prints
 * the keeper's answer. `serve` IS a keeper: the targets, their approvals and
 * their page, for use without an application.
 */
import { realpathSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ask, findFolder, notices, sayNotices, failed, externalTools } from '../server/mcp.mjs';
import { splitMedia, saveMedia } from '../server/external.mjs';
import { randomUUID } from 'node:crypto';
import { NAME, VERSION, FOLDER, ENV_DIR } from '../server/name.mjs';

export const HELP = `${NAME}: act on the targets you were given (machines, folders, browsers, mailboxes, calendars, address books).

  ${NAME}                                  your targets, your level on each, its rules
  ${NAME} pending                          your requests still waiting for a person to approve
  ${NAME} notices [--all]                  what happened later to what you did (a mail that came back...)
  ${NAME} withdraw ID [reason]             take back a waiting request (it can no longer be approved)
  ${NAME} lease '{"why":"...","minutes":45,"estimate":120,"lines":[{"target":"T","actions":["mail.move"],"scope":"Invoices"}]}'
                                          ask once for a while of autonomy (what it lists goes without asking)
  ${NAME} lease-end                        say you are done: the autonomy ends
  ${NAME} run TARGET "command" [--timeout S]   run a command: its output and exit code
  ${NAME} open TARGET                      open a terminal
  ${NAME} read TARGET [--lines N]          read the terminal's screen
  ${NAME} type TARGET "keys" [--enter]     type in the terminal
  ${NAME} files TARGET list [PATH]
  ${NAME} files TARGET read PATH
  ${NAME} files TARGET search "text" [--in PATH]
  ${NAME} files TARGET write PATH --text "..." | --from LOCAL_FILE
  ${NAME} files TARGET move FROM TO
  ${NAME} files TARGET delete PATH
  ${NAME} mcp TARGET                       the tools of an MCP server you were given
  ${NAME} mcp TARGET TOOL ['{"arg": 1}']   call one, its arguments as JSON (asked of a person when your right says so)
  ${NAME} browser TARGET tabs               the tabs a person granted you
  ${NAME} browser TARGET open URL [--tab N]  open a URL (a granted tab, or a new one)
  ${NAME} browser TARGET shot [--tab N]      a screenshot of a granted tab
  ${NAME} browser TARGET html [--tab N] [--selector S] [--readable]
  ${NAME} browser TARGET console [--tab N] [--lines N]
  ${NAME} browser TARGET eval "script" [--tab N]
  ${NAME} browser TARGET click [SELECTOR | --x N --y N] [--tab N]
  ${NAME} browser TARGET type "text" [--selector S] [--fast] [--tab N]
  ${NAME} browser TARGET key KEY [--selector S] [--tab N]
  ${NAME} browser TARGET scroll [--dx N] [--dy N] [--selector S] [--tab N]
  ${NAME} browser TARGET drag FROM TO [--tab N]
  ${NAME} browser TARGET upload SELECTOR FILE [--name N] [--tab N]   a file of yours into a file input
  ${NAME} mail TARGET list [--mailbox NAME] [--since DATE] [--before DATE]   recent messages (default: last 30 days)
  ${NAME} mail TARGET read UID [--mailbox NAME]        one message in full
  ${NAME} mail TARGET source UID [--mailbox NAME]      the raw source (every header, both bodies)
  ${NAME} mail TARGET open REF                          a mail by its ref (mail:TARGET/MESSAGE-ID), wherever it is now
  ${NAME} mail TARGET attachment UID NAME|N            download one attachment (base64)
  ${NAME} mail TARGET search "text" [--mailbox NAME]
  ${NAME} mail TARGET move UID MAILBOX [--from FOLDER] move a message to a folder (from the one it was listed in)
  ${NAME} mail TARGET flag UID read|unread|flagged|unflagged [--mailbox NAME]
  ${NAME} mail TARGET delete UID                       delete a message (to Trash / Deleted Items)
  ${NAME} mail TARGET send --to "a@b,c@d" --subject "..." --body "..." [--cc "..."] [--attach FILE ...]   (--attach repeats, or --attach A,B)
  ${NAME} calendar TARGET calendars                       the account's calendars: its main one and those shared with you, each with its id
  ${NAME} calendar TARGET list [--from DATE] [--to DATE] [--calendar ID]   events in a window (default: from now on; the main calendar unless --calendar)
  ${NAME} calendar TARGET read ID [--calendar ID]      (--calendar ID also on create, update, delete, attach, detach: a shared calendar your account may write)
  ${NAME} calendar TARGET freebusy "a@b,c@d" [--from DATE] [--to DATE]   when others are busy (where the calendar shares it)
  ${NAME} calendar TARGET create --title "..." --start ISO --end ISO [--where "..."] [--notes "..."] [--with "a@b,c@d"] [--category "Internal"]
  ${NAME} calendar TARGET update EVENT_ID [--title] [--start] [--end] [--where] [--notes] [--with] [--category NAME|none]
  ${NAME} calendar TARGET categories                      the mailbox's categories (name, colour on Microsoft; labels in use elsewhere)
  ${NAME} calendar TARGET category add "Internal" --color blue        create a category with a colour (Microsoft)
  ${NAME} calendar TARGET category rename "Old" --to "New" [--color C] | category delete "Name"
  ${NAME} calendar TARGET list --category "Travel"        only the events of one category
  ${NAME} calendar TARGET attach EVENT_ID FILE [--share]   join a file to an event; --share if a participant is external
  ${NAME} calendar TARGET detach EVENT_ID NAME|N           remove an attachment from an event
  ${NAME} calendar TARGET delete EVENT_ID                  delete an event
  ${NAME} calendar TARGET respond EVENT_ID accept|decline|tentative   answer an invitation
  ${NAME} contacts TARGET list                          name, emails, phones
  ${NAME} contacts TARGET search "name"                 contacts matching a name
  ${NAME} contacts TARGET read ID
  ${NAME} contacts TARGET create --name "..." [--email "..."] [--phone "..."]
  ${NAME} contacts TARGET update ID [--name "..."] [--email "..."] [--phone "..."] [--type work|home|mobile]
  ${NAME} contacts TARGET delete ID
  ${NAME} contacts TARGET attach CONTACT_ID FILE           set a contact's photo
  ${NAME} serve [--store DIR] [--port N] [--side FOLDER=NAME] [--local FOLDER[=TITLE]]
                                       keep targets yourself, with their page (no application)

Add --why "one short line" when you act: a person may read it before deciding.
Depending on your level a person approves first; the command waits for them.
Exit: 0 done, 1 refused, 2 no folder, 3 nobody keeps the targets, 4 not answered in time, 64 not understood.
The folder used is --dir FOLDER, else $${ENV_DIR}, else the nearest ${FOLDER} folder from here up.
${NAME} ${VERSION}`;

/* THE HELP IN TWO STEPS (29-11, the operator: "too many commands at once"): `--help` names the kinds of
   targets, each with what it does; `help KIND` (or `KIND --help`) gives that kind's commands. `help all`: the
   whole list, as before. Built from HELP itself, so the two never disagree. */
const TERMINAL = new Set(['run', 'open', 'read', 'type']);
const KINDS = [
    ['terminal', 'a machine: run a command, open a terminal, read its screen, type in it'],
    ['files', 'an online folder: list, read, search, write, move, delete files'],
    ['mail', 'a mailbox: list, read, search, move, flag, delete, send'],
    ['calendar', 'a calendar: its calendars (shared ones too), events, invitations, categories'],
    ['contacts', 'an address book: list, search, read, create, update, delete'],
    ['browser', 'a browser tab a person granted: open, read, screenshot, click, type'],
    ['mcp', 'an external MCP server: its tools, call one'],
];
const lines = HELP.split('\n');
const commandLines = lines.filter((l) => l.startsWith(`  ${NAME} `));
const kindOf = (l) => { const w = l.slice(NAME.length + 3).split(/\s+/)[0]; return TERMINAL.has(w) ? 'terminal' : w; };
const tail = lines.slice(lines.findIndex((l) => l.startsWith('Add --why')));
export function helpOf(topic) {
    if (topic === 'all') return HELP;
    const kind = topic === 'agenda' ? 'calendar' : topic === 'machine' ? 'terminal' : topic;
    if (kind && KINDS.some(([k]) => k === kind)) return [`${NAME} ${kind}:`, '', ...commandLines.filter((l) => kindOf(l) === kind), '', ...tail].join('\n');
    return [lines[0], '',
        `  ${NAME}                     your targets, your level on each, its rules`,
        `  ${NAME} pending             your requests still waiting for a person to approve`,
        `  ${NAME} notices [--all]     what happened later to what you did`,
        `  ${NAME} withdraw ID         take back a waiting request`,
        `  ${NAME} lease '{json}'      ask once for a while of autonomy (${NAME} help all)`,
        '', 'By kind of target -- each one\'s commands: ' + `${NAME} help KIND`, '',
        ...KINDS.map(([k, d]) => `  ${k.padEnd(10)} ${d}`),
        '', `${NAME} help all: every command at once.`, ...tail].join('\n');
}

const FILE_VERBS = ['list', 'read', 'search', 'write', 'move', 'delete'];
const BROWSER_VERBS = ['tabs', 'open', 'shot', 'html', 'console', 'eval', 'click', 'type', 'key', 'scroll', 'drag', 'upload'];
const MAIL_VERBS = ['list', 'read', 'source', 'open', 'attachment', 'search', 'move', 'flag', 'delete', 'send', 'reply', 'forward'];
const CAL_VERBS = ['calendars', 'list', 'read', 'freebusy', 'create', 'update', 'attach', 'detach', 'delete', 'respond', 'categories', 'category'];
const CONTACT_VERBS = ['list', 'search', 'read', 'create', 'update', 'delete', 'attach'];
const baseName = (p) => String(p).split('/').pop();
const readB64 = (p) => { try { return readFileSync(p).toString('base64'); } catch { return null; } };

/* A command line, read: [verb, args] or { refused }. For `files write`, a --from
   local file is read by run(); other verbs keep --from as a plain value. */
/* --calendar ID on every calendar verb that takes one (29-11): another calendar of the account. */
const CAL_TAKES = new Set(['calendar.list', 'calendar.read', 'calendar.create', 'calendar.update', 'calendar.delete', 'calendar.attach', 'calendar.detach']);
export function read(argv) {
    const got = readOne(argv);
    if (!Array.isArray(got) || !CAL_TAKES.has(got[0]) || got[1].calendar !== undefined) return got;
    const i = argv.indexOf('--calendar');
    return i >= 0 && argv[i + 1] !== undefined ? [got[0], { ...got[1], calendar: argv[i + 1] }] : got;
}
function readOne(argv) {
    const flags = {}; const words = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--enter') { flags.enter = true; continue; }
        if (a === '--readable') { flags.readable = true; continue; }
        if (a === '--fast') { flags.fast = true; continue; }
        if (a === '--share') { flags.share = true; continue; }
        if (a === '--all') { flags.all = true; continue; }
        if (a === '--draft') { flags.draft = true; continue; }
        if (a === '--no-signature') { flags.signature = false; continue; }
        /* --attach may be given several times, and each value may list files with commas. */
        if (a === '--attach') { if (argv[i + 1] === undefined) return { refused: '--attach needs a file' }; (flags.attach ??= []).push(...String(argv[++i]).split(',').map((x) => x.trim()).filter(Boolean)); continue; }
        if (a === '--category') { if (argv[i + 1] === undefined) return { refused: '--category needs a name (or none)' }; (flags.category ??= []).push(...String(argv[++i]).split(',').map((x) => x.trim()).filter(Boolean)); continue; }
        if (a.startsWith('--')) { if (argv[i + 1] === undefined) return { refused: `${a} needs a value` }; flags[a.slice(2)] = argv[++i]; continue; }
        words.push(a);
    }
    const [verb = 'targets', target, ...rest] = words;
    const why = flags.why !== undefined ? { why: flags.why } : {};
    const need = (ok, usage) => (ok ? null : { refused: `${NAME} ${usage}` });
    switch (verb) {
        case 'targets': return ['targets', {}];
        case 'pending': return ['pending', {}];
        case 'notices': return ['notices', { all: flags.all === true }];
        case 'lease': { try { return ['lease', JSON.parse([target, ...rest].join(' '))]; } catch { return { refused: `${NAME} lease '{"why": "...", "minutes": 45, "estimate": 120, "lines": [{ "target": "T", "actions": ["mail.move"], "scope": "Invoices" }]}'` }; } }
        case 'lease-end': return ['lease.end', {}];
        case 'withdraw': return target ? ['withdraw', { id: target, ...(flags.reason !== undefined ? { reason: flags.reason } : rest.length ? { reason: rest.join(' ') } : {}) }] : { refused: `${NAME} withdraw ID [reason]   (ID from "${NAME} pending")` };
        case 'run': return need(target && rest.length, 'run TARGET "command"') ?? ['terminal.run', { target, command: rest.join(' '), ...(flags.timeout !== undefined ? { timeout: Number(flags.timeout) } : {}), ...why }];
        case 'open': return need(target, 'open TARGET') ?? ['terminal.open', { target, ...why }];
        case 'read': return need(target, 'read TARGET') ?? ['terminal.read', { target, ...(flags.lines !== undefined ? { lines: Number(flags.lines) } : {}) }];
        case 'type': return need(target && rest.length, 'type TARGET "keys"') ?? ['terminal.type', { target, text: rest.join(' '), enter: !!flags.enter, ...why }];
        /* AN EXTERNAL MCP SERVER, BY COMMAND (11-11): for an agent without MCP tools of its own (OpenCode...):
           its tools listed (from the folder, as the MCP server reads them), or one called -- the same mcp.call,
           checked by the keeper against the same rights. */
        case 'mcp': {
            if (!target) return { refused: `${NAME} mcp TARGET [TOOL ['{"arg": 1}']]` };
            if (!rest.length) return ['mcp.tools', { target }];
            let args = {};
            if (rest[1] !== undefined) { try { args = JSON.parse(rest.slice(1).join(' ')); } catch { return { refused: `${NAME} mcp ${target} ${rest[0]}: its arguments are one JSON object, '{"name": "value"}'` }; } }
            if (!args || typeof args !== 'object' || Array.isArray(args)) return { refused: `${NAME} mcp ${target} ${rest[0]}: its arguments are one JSON object` };
            return ['mcp.call', { target, tool: rest[0], arguments: args, ...why }];
        }
        case 'files': {
            const [what, ...p] = rest;
            if (!target || !FILE_VERBS.includes(what)) return { refused: `${NAME} files TARGET ${FILE_VERBS.join('|')} ...` };
            switch (what) {
                case 'list': return ['files.list', { target, path: p[0] ?? '.' }];
                case 'read': return need(p[0], 'files TARGET read PATH') ?? ['files.read', { target, path: p[0] }];
                case 'search': return need(p.length, 'files TARGET search "text"') ?? ['files.search', { target, text: p.join(' '), path: flags.in ?? '.' }];
                case 'write':
                    if (!p[0] || (flags.text === undefined) === (flags.from === undefined)) return { refused: `${NAME} files TARGET write PATH --text "..." | --from LOCAL_FILE` };
                    return ['files.write', { target, path: p[0], ...(flags.text !== undefined ? { text: flags.text } : { from: flags.from }), ...why }];
                case 'move': return need(p.length === 2, 'files TARGET move FROM TO') ?? ['files.move', { target, from: p[0], to: p[1], ...why }];
                default: return need(p[0], 'files TARGET delete PATH') ?? ['files.delete', { target, path: p[0], ...why }];
            }
        }
        case 'browser': {
            const [what, ...p] = rest;
            if (!target || !BROWSER_VERBS.includes(what)) return { refused: `${NAME} browser TARGET ${BROWSER_VERBS.join('|')} ...` };
            const tab = flags.tab !== undefined ? { tab: Number(flags.tab) } : {};
            const sel = flags.selector !== undefined ? { selector: flags.selector } : {};
            const pace = flags.delay !== undefined ? { delay: Number(flags.delay) } : {};
            switch (what) {
                case 'tabs': return ['browser.tabs', { target }];
                case 'open': return need(p[0], 'browser TARGET open URL') ?? ['browser.open', { target, url: p[0], ...tab, ...why }];
                case 'shot': return ['browser.shot', { target, ...tab }];
                case 'html': return ['browser.html', { target, ...tab, ...sel, ...(flags.readable ? { readable: true } : {}) }];
                case 'console': return ['browser.console', { target, ...tab, ...(flags.lines !== undefined ? { lines: Number(flags.lines) } : {}) }];
                case 'eval': return need(p.length, 'browser TARGET eval "script"') ?? ['browser.eval', { target, script: p.join(' '), ...tab, ...why }];
                case 'click': return ['browser.click', { target, ...tab, ...(p[0] ? { selector: p[0] } : sel), ...(flags.x !== undefined ? { x: Number(flags.x) } : {}), ...(flags.y !== undefined ? { y: Number(flags.y) } : {}), ...(flags.button ? { button: flags.button } : {}), ...pace, ...why }];
                case 'type': return need(p.length, 'browser TARGET type "text"') ?? ['browser.type', { target, text: p.join(' '), ...tab, ...sel, ...(flags.fast ? { fast: true } : {}), ...pace, ...why }];
                case 'key': return need(p[0], 'browser TARGET key KEY') ?? ['browser.key', { target, key: p[0], ...tab, ...sel, ...pace, ...why }];
                case 'scroll': return ['browser.scroll', { target, ...tab, ...sel, ...(flags.dx !== undefined ? { dx: Number(flags.dx) } : {}), ...(flags.dy !== undefined ? { dy: Number(flags.dy) } : {}), ...pace, ...why }];
                case 'upload': {
                    if (p.length !== 2) return need(false, 'browser TARGET upload SELECTOR FILE');
                    const b64 = readB64(p[1]);
                    if (b64 === null) return { refused: `cannot read ${p[1]}` };
                    return ['browser.upload', { target, selector: p[0], file: b64, name: flags.name ?? baseName(p[1]), ...tab, ...why }];
                }
                default: return need(p.length === 2, 'browser TARGET drag FROM TO') ?? ['browser.drag', { target, from: p[0], to: p[1], ...tab, ...pace, ...why }];
            }
        }
        case 'mail': {
            const [what, ...p] = rest;
            if (!target || !MAIL_VERBS.includes(what)) return { refused: `${NAME} mail TARGET ${MAIL_VERBS.join('|')} ...` };
            const box = flags.mailbox !== undefined ? { mailbox: flags.mailbox } : {};
            switch (what) {
                case 'list': return ['mail.list', { target, ...box, ...(flags.since !== undefined ? { since: flags.since } : {}), ...(flags.before !== undefined ? { before: flags.before } : {}) }];
                case 'read': return need(p[0], 'mail TARGET read UID [--mailbox NAME]') ?? ['mail.read', { target, uid: p[0], ...box }];
                case 'source': return need(p[0], 'mail TARGET source UID [--mailbox NAME]') ?? ['mail.source', { target, uid: p[0], ...box }];
                case 'open': return need(p[0], 'mail TARGET open REF') ?? ['mail.open', { target, ref: p[0] }];
                case 'attachment': return need(p.length >= 2, 'mail TARGET attachment UID NAME|N [--mailbox NAME] [--out DIR]') ?? ['mail.attachment', { target, uid: p[0], which: p.slice(1).join(' '), ...box, ...(flags.out !== undefined ? { out: flags.out } : {}) }];
                case 'search': return need(p.length, 'mail TARGET search "text" [--mailbox NAME]') ?? ['mail.search', { target, text: p.join(' '), ...box }];
                case 'move': return need(p.length === 2, 'mail TARGET move UID MAILBOX [--from FOLDER]') ?? ['mail.move', { target, uid: p[0], mailbox: p[1], ...(flags.from !== undefined ? { from: flags.from } : {}), ...why }];
                case 'flag': return need(p.length === 2, 'mail TARGET flag UID FLAG [--mailbox NAME]') ?? ['mail.flag', { target, uid: p[0], flag: p[1], ...box, ...why }];
                case 'delete': return need(p[0], 'mail TARGET delete UID') ?? ['mail.delete', { target, uid: p[0], ...box, ...why }];
                default: {
                    const usage = { send: 'mail TARGET send --to "a@b" --subject "..." --body "..."', reply: 'mail TARGET reply UID --body "..." [--all]', forward: 'mail TARGET forward UID --to "a@b" [--body "..."] [--keep all|none|NAMES]' }[what];
                    const bad = what === 'send' ? need(flags.to !== undefined && flags.subject !== undefined && flags.body !== undefined, usage)
                        : what === 'reply' ? need(p[0] && flags.body !== undefined, usage) : need(p[0] && flags.to !== undefined, usage);
                    if (bad) return { refused: `${bad.refused} [--cc "..."] [--bcc "..."] [--format text] [--draft | --at 2026-11-02T08:30] [--no-signature] [--attach FILE]` };
                    let att = {};
                    if (flags.attach !== undefined) {
                        const files = [];
                        for (const path of flags.attach) { const b = readB64(path); if (b === null) return { refused: `cannot read the file to attach: ${path}` }; files.push({ name: baseName(path), bytes: b }); }
                        att = { attachments: files };
                    }
                    const opt = (k) => (flags[k] !== undefined ? { [k]: flags[k] } : {});
                    const common = { ...opt('cc'), ...opt('bcc'), ...opt('format'), ...opt('draft'), ...opt('at'), ...opt('signature'), ...att, ...why };
                    if (what === 'reply') return ['mail.reply', { target, uid: p[0], body: flags.body, ...box, ...opt('all'), ...common }];
                    if (what === 'forward') return ['mail.forward', { target, uid: p[0], to: flags.to, ...opt('body'), ...opt('keep'), ...box, ...common }];
                    return ['mail.send', { target, to: flags.to, subject: flags.subject, body: flags.body, ...common }];
                }
            }
        }
        case 'calendar': {
            const [what, ...p] = rest;
            if (!target || !CAL_VERBS.includes(what)) return { refused: `${NAME} calendar TARGET ${CAL_VERBS.join('|')} ...` };
            /* --category is repeatable (an event may wear several); "--category none" clears them. */
            const catArr = flags.category ? (flags.category.length === 1 && flags.category[0].toLowerCase() === 'none' ? [] : flags.category) : undefined;
            switch (what) {
                case 'categories': return ['calendar.categories', { target }];
                /* The account's calendars: its main one and those shared with it (29-11); --calendar ID reads one. */
                case 'calendars': return ['calendar.calendars', { target }];
                case 'category': {
                    const [action, ...nameParts] = p;
                    const name = nameParts.join(' ');
                    if (action === 'add') return name ? ['calendar.category-add', { target, name, ...(flags.color !== undefined ? { color: flags.color } : {}), ...why }] : { refused: 'calendar TARGET category add "Name" --color COLOUR' };
                    if (action === 'rename') return name ? ['calendar.category-rename', { target, name, ...(flags.to !== undefined ? { to: flags.to } : {}), ...(flags.color !== undefined ? { color: flags.color } : {}), ...why }] : { refused: 'calendar TARGET category rename "Old" --to "New" [--color COLOUR]' };
                    if (action === 'delete') return name ? ['calendar.category-delete', { target, name, ...why }] : { refused: 'calendar TARGET category delete "Name"' };
                    return { refused: 'calendar TARGET category add|rename|delete ...' };
                }
                case 'list': return ['calendar.list', { target, ...(flags.from !== undefined ? { from: flags.from } : {}), ...(flags.to !== undefined ? { to: flags.to } : {}), ...(catArr && catArr.length ? { category: catArr[0] } : {}), ...(flags.calendar !== undefined ? { calendar: flags.calendar } : {}) }];
                case 'read': return need(p[0], 'calendar TARGET read ID') ?? ['calendar.read', { target, id: p[0], ...(flags.calendar !== undefined ? { calendar: flags.calendar } : {}) }];
                case 'freebusy': return need(p[0], 'calendar TARGET freebusy "a@b,c@d" [--from DATE] [--to DATE]') ?? ['calendar.freebusy', { target, who: p.join(','), ...(flags.from !== undefined ? { from: flags.from } : {}), ...(flags.to !== undefined ? { to: flags.to } : {}) }];
                case 'attach': {
                    if (p.length < 2) return { refused: 'calendar TARGET attach EVENT_ID FILE' };
                    const b = readB64(p[1]); if (b === null) return { refused: `cannot read the file to attach: ${p[1]}` };
                    return ['calendar.attach', { target, id: p[0], attach: b, attachName: flags['attach-name'] || baseName(p[1]), ...(flags.share !== undefined ? { share: true } : {}), ...why }];
                }
                case 'detach': return need(p.length >= 2, 'calendar TARGET detach EVENT_ID NAME|N') ?? ['calendar.detach', { target, id: p[0], which: p.slice(1).join(' '), ...why }];
                case 'delete': return need(p[0], 'calendar TARGET delete EVENT_ID') ?? ['calendar.delete', { target, id: p[0], ...why }];
                case 'respond': return need(p.length >= 2, 'calendar TARGET respond EVENT_ID accept|decline|tentative [--comment "..."]') ?? ['calendar.respond', { target, id: p[0], answer: p[1], ...(flags.comment !== undefined ? { comment: flags.comment } : {}), ...why }];
                case 'update': return need(p[0], 'calendar TARGET update EVENT_ID [--title] [--start] [--end] [--where] [--notes] [--with] [--category NAME|none] [--online teams|none]') ?? ['calendar.update', { target, id: p[0], ...(flags.title !== undefined ? { title: flags.title } : {}), ...(flags.start !== undefined ? { start: flags.start } : {}), ...(flags.end !== undefined ? { end: flags.end } : {}), ...(flags.where !== undefined ? { where: flags.where } : {}), ...(flags.notes !== undefined ? { notes: flags.notes } : {}), ...(flags.with !== undefined ? { with: flags.with } : {}), ...(catArr !== undefined ? { categories: catArr } : {}), ...(flags.online !== undefined ? { online: flags.online } : {}), ...why }];
                default: return need(flags.title !== undefined && flags.start !== undefined && flags.end !== undefined, 'calendar TARGET create --title "..." --start ISO --end ISO [--where "..."] [--notes "..."] [--with "a@b,c@d"] [--category NAME] [--online teams|none]') ?? ['calendar.create', { target, title: flags.title, start: flags.start, end: flags.end, ...(flags.where !== undefined ? { where: flags.where } : {}), ...(flags.notes !== undefined ? { notes: flags.notes } : {}), ...(flags.with !== undefined ? { with: flags.with } : {}), ...(catArr && catArr.length ? { categories: catArr } : {}), ...(flags.online !== undefined ? { online: flags.online } : {}), ...why }];
            }
        }
        case 'contacts': {
            const [what, ...p] = rest;
            if (!target || !CONTACT_VERBS.includes(what)) return { refused: `${NAME} contacts TARGET ${CONTACT_VERBS.join('|')} ...` };
            if (what === 'list') return ['contacts.list', { target }];
            if (what === 'search') return need(p.length, 'contacts TARGET search "name"') ?? ['contacts.search', { target, text: p.join(' ') }];
            if (what === 'create') return need(flags.name !== undefined || flags.email !== undefined, 'contacts TARGET create --name "..." [--email "..."] [--phone "..."]') ?? ['contacts.create', { target, ...(flags.name !== undefined ? { name: flags.name } : {}), ...(flags.email !== undefined ? { email: flags.email } : {}), ...(flags.phone !== undefined ? { phone: flags.phone } : {}), ...why }];
            if (what === 'update') return need(p[0], 'contacts TARGET update ID [--name "..."] [--email "..."] [--phone "..."] [--type work|home|mobile]') ?? ['contacts.update', { target, id: p[0], ...(flags.name !== undefined ? { name: flags.name } : {}), ...(flags.email !== undefined ? { email: flags.email } : {}), ...(flags.phone !== undefined ? { phone: flags.phone } : {}), ...(flags.type !== undefined ? { type: flags.type } : {}), ...why }];
            if (what === 'delete') return need(p[0], 'contacts TARGET delete ID') ?? ['contacts.delete', { target, id: p[0], ...why }];
            if (what === 'attach') {
                if (p.length < 2) return { refused: 'contacts TARGET attach CONTACT_ID FILE (a photo)' };
                const b = readB64(p[1]); if (b === null) return { refused: `cannot read the file to attach: ${p[1]}` };
                return ['contacts.attach', { target, id: p[0], attach: b, attachName: flags['attach-name'] || baseName(p[1]), ...why }];
            }
            return need(p[0], 'contacts TARGET read ID') ?? ['contacts.read', { target, id: p[0] }];
        }
        default: return { refused: `Unknown: ${verb}. Run "${NAME} --help".` };
    }
}

/* Runs one command line. Resolves with { code, out, err }: nothing is printed here. */
export async function run(argv, { env = process.env, cwd = process.cwd(), wait, onHeld } = {}) {
    const args = [...argv];
    let dir;
    const at = args.indexOf('--dir');
    if (at >= 0) { dir = args[at + 1]; if (!dir) return { code: 64, out: '', err: '--dir needs a folder.\n' }; args.splice(at, 2); }
    if (['--help', '-h', 'help'].includes(args[0])) return { code: 0, out: `${helpOf(args[1])}\n`, err: '' };
    /* `tether calendar --help` (or with its target): that kind's commands. */
    if (args.length >= 2 && ['--help', '-h'].includes(args.at(-1))) return { code: 0, out: `${helpOf(args[0])}\n`, err: '' };
    if (args[0] === '--version') return { code: 0, out: `${VERSION}\n`, err: '' };
    const what = read(args);
    if (what.refused) return { code: 64, out: '', err: `${what.refused}\n` };
    /* Only `files write --from LOCAL_FILE` reads a local file. Other verbs use `from`
       for their own thing (a calendar window's start, a move's source, a drag's point),
       so it must not be swallowed as a filename. */
    if (what[0] === 'files.write' && what[1].from !== undefined) {
        try { what[1].text = readFileSync(what[1].from, 'utf8'); } catch (e) { return { code: 64, out: '', err: `cannot read ${what[1].from}: ${e.code ?? e.message}\n` }; }
        delete what[1].from;
    }
    const folder = findFolder({ dir, env, from: cwd });
    if (!folder) return { code: 2, out: '', err: `No ${FOLDER} folder here or above. Run it from your work folder, or give --dir FOLDER.\n` };
    /* What happened later: read in the folder, no keeper asked. */
    if (what[0] === 'notices') { const list = notices(folder, { all: what[1].all === true }); return { code: 0, out: `${list.length ? sayNotices(list) : 'Nothing new happened since.'}\n`, err: '' }; }
    /* The tools of an MCP server: read in the folder, no keeper asked. */
    if (what[0] === 'mcp.tools') {
        const tools = externalTools(folder).filter((t) => t.target === what[1].target);
        if (!tools.length) return { code: 1, out: '', err: `No tools of ${what[1].target} here: is it an MCP server you were given? (${NAME} targets)\n` };
        const line = (t) => {
            const props = t.inputSchema?.properties ?? {}; const need = new Set(t.inputSchema?.required ?? []);
            const args = Object.entries(props).filter(([k]) => k !== 'why').map(([k, v]) => `${k}${need.has(k) ? '*' : ''}${v?.type ? ` (${v.type})` : ''}`);
            return `  ${t.tool}: ${String(t.description ?? '').replace(/\s+/g, ' ').slice(0, 300)}${args.length ? `\n      args: ${args.join(', ')}` : ''}`;
        };
        return { code: 0, out: `${tools.length} tools of ${what[1].target} (* required). Call one: ${NAME} mcp ${what[1].target} TOOL '{"arg": "value"}' --why "..."\n${tools.map(line).join('\n')}\n`, err: '' };
    }
    const r = await ask(folder, what[0], what[1], { ...(wait ? { wait } : {}), onHeld });
    /* mail attachment --out DIR: write the file here (the client's side), rather than
       printing its base64. The connector hands back "name (type, size)\n\n<base64>". */
    if (r.ok && what[0] === 'mail.attachment' && what[1].out !== undefined) {
        const nl = r.text.indexOf('\n\n');
        const header = nl >= 0 ? r.text.slice(0, nl) : r.text;
        const b64 = nl >= 0 ? r.text.slice(nl + 2) : '';
        const name = baseName(header.replace(/ \([^)]*\)\s*$/, '').trim()) || 'attachment';
        try {
            mkdirSync(what[1].out, { recursive: true });
            const path = join(what[1].out, name);
            writeFileSync(path, Buffer.from(b64, 'base64'));
            return { code: 0, out: `Saved ${header} to ${path}\n`, err: '' };
        } catch (e) { return { code: 1, out: '', err: `cannot write to ${what[1].out}: ${e.code ?? e.message}\n` }; }
    }
    /* An MCP server's pictures and sounds: saved in the folder's files/, their paths said (11-11). */
    if (r.ok && what[0] === 'mcp.call') {
        const { text, media } = splitMedia(r.text);
        const saved = saveMedia(folder, media, { all: true });
        return { code: 0, out: `${text}${saved.length ? `\n${saved.join('\n')}` : ''}\n`, err: '' };
    }
    if (r.ok) return { code: 0, out: `${r.text}\n`, err: '' };
    return { code: r.nokeeper ? 3 : r.late ? 4 : 1, out: '', err: `${failed(r.text)}\n` };
}

const main = (() => { try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (main) {
    const argv = process.argv.slice(2);
    if (argv[0] === 'serve') {
        const { serveMain } = await import('../host/serve.mjs');
        await serveMain(argv.slice(1));
    } else {
        const r = await run(argv, { onHeld: (until) => process.stderr.write(`Waiting for a person (until ${new Date(until).toLocaleTimeString()})...\n`) });
        if (r.out) process.stdout.write(r.out);
        if (r.err) process.stderr.write(r.err);
        process.exitCode = r.code;
    }
}
