#!/usr/bin/env node
/* THE COMMAND: the verbs for any agent or script that can run a command. It
 * asks through the same folder as the MCP server (server/mcp.mjs), and prints
 * the keeper's answer. `serve` IS a keeper: the targets, their approvals and
 * their page, for use without an application.
 *
 *   tether KIND VERB --help: that command's help, the same text as its MCP tool (server/help.mjs, VERBS)
 */
import { realpathSync, readFileSync, writeFileSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ask, findFolder, notices, sayNotices, failed, externalTools } from '../server/mcp.mjs';
import { splitMedia, saveMedia, savedHere, moveSaved } from '../server/external.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { NAME, VERSION, FOLDER, ENV_DIR } from '../server/name.mjs';
import { VERBS, KINDS, KIND_ALIASES, DIGEST } from '../server/help.mjs';

/* ---- THE HELP: from one text per verb (server/help.mjs, VERBS), the same as its MCP tool's ---- */
const PAD = 40;
const line = (usage, what) => (usage.length < PAD ? `  ${usage.padEnd(PAD)}${what}` : `  ${usage}\n  ${''.padEnd(PAD)}${what}`);
const shown = (v) => [...v.usage.slice(0, -1).map((u) => `  ${u}`), line(v.usage.at(-1), v.short), ...(v.notes ?? []).map((n) => `  ${''.padEnd(PAD)}${n}`)].join('\n');
const GROUPS = ['general', 'terminal', 'files', 'mcp', 'browser', 'mail', 'calendar', 'contacts', 'serve'];
const ofKind = (kind) => Object.values(VERBS).filter((v) => v.kind === kind);
const TAIL = [
    `Each command has its own help, which never acts: ${NAME} KIND VERB --help (${NAME} mail send --help), or ${NAME} help KIND VERB. ${NAME} --version: which ${NAME}.`,
    '--why: one line for the person; any verb (read before deciding where a person approves).',
    'Depending on your level a person approves first; the command waits for them.',
    `A list (--to, --cc, --bcc, --with, --attach, --category, --keep): commas, or the option again. --name=value is the same as --name value.`,
    'An option a command does not know is refused, nothing done. A word that starts with --, or a command with options of its own: in quotes, or after --.',
    '--to and --from mean what each command\'s help says: recipients (mail send, forward), a window\'s end and start (calendar list, freebusy), a new name (category rename), a local file (files write --from), the folder a mail is in (mail move --from).',
    'Exit: 0 done, 1 refused, 2 no folder, 3 nobody keeps the targets, 4 not answered in time, 64 not understood.',
    `The folder used is --dir FOLDER, else $${ENV_DIR}, else the nearest ${FOLDER} folder from here up.`,
    `${NAME} ${VERSION}`,
];
const HEAD = `${NAME}: act on the targets you were given (machines, folders, browsers, mailboxes, calendars, address books).`;
export const HELP = [HEAD, '', ...GROUPS.map((k) => ofKind(k).map(shown).join('\n')), '', ...TAIL].join('\n');

/* THE HELP IN TWO STEPS (29-11, the operator: "too many commands at once"): `--help` names the kinds of
   targets, each with what it does; `help KIND` (or `KIND --help`) gives that kind's commands; `KIND VERB
   --help` (or `help KIND VERB`) one command's, with its whole text. `help all`: the whole list. */
export function helpOf(topic, ...more) {
    if (topic === 'all') return HELP;
    const found = topic === undefined ? null : helpTarget([topic, ...more]);
    if (found?.op) return verbHelp(found.op);
    if (found?.kind) return [`${NAME} ${found.kind}:`, '', ...ofKind(found.kind).map(shown), '', ...TAIL].join('\n');
    return [HEAD, '',
        ...ofKind('general').map((v) => `  ${v.usage[0].startsWith(`${NAME} lease '`) ? `${NAME} lease '{json}'` : v.usage[0]}`.padEnd(PAD - 8) + v.short),
        '', `By kind of target -- each one's commands: ${NAME} help KIND`, '',
        ...KINDS.map(([k, d]) => `  ${k.padEnd(10)} ${d}`),
        '', `${NAME} help all: every command at once.`, ...TAIL.filter((l) => !/^(A list|--to and --from|Depending)/.test(l))].join('\n');
}
/* One command's help: its usage lines, then the same text its MCP tool gives. */
export function verbHelp(op) {
    const v = VERBS[op];
    const why = v.options['--why'] && op !== 'withdraw' ? ['--why "one short line": why you do it, read by the person before deciding.'] : [];
    return `${v.usage.join('\n')}\n${v.also ? `${v.also}\n` : ''}${[...(v.notes ?? []), ...why].map((n) => `${n}\n`).join('')}\n${v.text}\n${v.kind && !['general', 'serve'].includes(v.kind) ? `\nThe other ${v.kind} commands: ${NAME} help ${v.kind}.\n` : ''}`;
}

/* ---- THE WORDS OF A COMMAND LINE ----
   Its words name the verb: tether [KIND] TARGET VERB ... (a machine: tether run TARGET). Options by name,
   only those the verb takes (server/help.mjs, VERBS: options), --name=value also. A value option is given
   once; a list option ('list') may come again, each kept. Anything else that looks like an option is
   refused: until 0.1.3, "tether mail box send ... --bogus 1" sent the mail and said nothing, and
   "--mailbox X" on a move was dropped. After --, all is words. A word that starts with one dash (ls -la)
   stays a word, as it always did. --why is taken by every verb. */
const OPTION = /^--[A-Za-z][A-Za-z0-9-]*(=|$)/;
/* The nearest of some words, within `most` edits (none for a word of 3 letters or less, beyond one edit). */
const closest = (word, list, most = 2) => {
    let best; let at = Infinity;
    for (const k of list) { const d = near(word, k); if (d < at) { at = d; best = k; } }
    return at <= (String(word).length > 3 ? most : 1) ? best : undefined;
};
const near = (a, b) => { const d = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const keep = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = keep; } } return d[b.length]; };
/* Every option's kind, whatever the verb (a test checks no option is a flag here and a value there): to tell
   the words from the options' values before the verb is known. */
export const OPTION_KINDS = {};
for (const v of Object.values(VERBS)) for (const [o, k] of Object.entries(v.options ?? {})) OPTION_KINDS[o] = k === 'flag' ? 'flag' : 'value';
function plainOf(argv, unknownTakesValue = false) {
    const plain = [];
    for (let i = 0; i < argv.length; i++) {
        const w = argv[i];
        if (w === '--') { plain.push(...argv.slice(i + 1)); break; }
        if (!OPTION.test(w)) { plain.push(w); continue; }
        if (!w.includes('=') && (OPTION_KINDS[w] === 'value' || (!OPTION_KINDS[w] && unknownTakesValue && argv[i + 1] !== undefined && !OPTION.test(argv[i + 1])))) i++;
    }
    return plain;
}
const GENERAL = { targets: 'targets', pending: 'pending', notices: 'notices', withdraw: 'withdraw', lease: 'lease', 'lease-end': 'lease.end', propose: 'propose' };
const TERMINAL = { run: 'terminal.run', open: 'terminal.open', read: 'terminal.read', type: 'terminal.type' };
const OF_TARGET = ['files', 'browser', 'mail', 'calendar', 'contacts'];
const subsOf = (kind) => [...new Set(Object.keys(VERBS).filter((k) => k.startsWith(`${kind}.`) && VERBS[k].usage).map((k) => k.slice(kind.length + 1).replace(/^category-.*/, 'category')))];
const CATEGORY = ['add', 'rename', 'delete'];
/* How a verb is said, in a message: "mail send", "run", "lease-end"; plain "tether" for the targets. */
const saidOf = (op) => (op === 'targets' ? '' : op === 'lease.end' ? 'lease-end' : op.startsWith('terminal.') ? op.slice(9) : op.replace('.', ' ').replace('category-', 'category '));
const usageOf = (op) => `Usage: ${VERBS[op].usage.join(', or ')}. More: ${NAME}${saidOf(op) ? ` ${saidOf(op)}` : ''} --help.`;

/* The verb its words name: { op, target, rest } (rest: the words after it), or { refused }. */
function opOf(plain) {
    const [w0, w1, w2, ...more] = plain;
    if (w0 === undefined) return { op: 'targets', rest: [] };
    if (Object.hasOwn(GENERAL, w0)) return { op: GENERAL[w0], rest: plain.slice(1) };
    if (Object.hasOwn(TERMINAL, w0)) return { op: TERMINAL[w0], target: w1, rest: plain.slice(2) };
    /* tether terminal TARGET run: the order of every other kind (rule 7), tether run TARGET kept. */
    if (w0 === 'terminal') return w1 && Object.hasOwn(TERMINAL, w2 ?? '') ? { op: TERMINAL[w2], target: w1, rest: more } : { refused: `${NAME} terminal TARGET run|open|read|type ...  (or ${NAME} run TARGET "command")` };
    if (w0 === 'mcp') return !w1 ? { refused: `${NAME} mcp TARGET [TOOL ['{"arg": 1}']]` } : w2 === undefined ? { op: 'mcp.tools', target: w1, rest: [] } : { op: 'mcp.call', target: w1, rest: plain.slice(2) };
    if (w0 === 'serve') return { op: 'serve', rest: plain.slice(1) };
    if (OF_TARGET.includes(w0)) {
        const subs = subsOf(w0);
        if (!w1 || !subs.includes(w2)) {
            const guess = w2 === undefined ? undefined : closest(w2, subs);
            return { refused: `${NAME} ${w0} TARGET ${subs.join('|')} ...${guess ? ` Did you mean ${guess}?` : ''}` };
        }
        if (w2 === 'category') return CATEGORY.includes(more[0]) ? { op: `calendar.category-${more[0]}`, target: w1, rest: more.slice(1) } : { refused: 'calendar TARGET category add|rename|delete ...' };
        return { op: `${w0}.${w2}`, target: w1, rest: more };
    }
    const all = [...Object.keys(GENERAL), ...Object.keys(TERMINAL), 'terminal', 'mcp', 'serve', 'help', ...OF_TARGET];
    const guess = closest(w0, all);
    return { refused: `Unknown: ${w0}.${guess ? ` Did you mean ${guess}?` : ''} Run "${NAME} --help".` };
}

/* The options of one verb: { flags, plain } or a refusal (thrown). */
function optionsOf(op, argv) {
    const v = VERBS[op];
    /* --why on EVERY verb (13-12, the coordinator: agents pass it by habit): used where a person approves, ignored on a read. */
    const known = op === 'serve' ? v.options : { ...v.options, '--why': 'value' };
    const flags = {}; const plain = [];
    for (let i = 0; i < argv.length; i++) {
        const w = argv[i];
        if (w === '--') { plain.push(...argv.slice(i + 1)); break; }
        if (!OPTION.test(w)) { plain.push(w); continue; }
        const eq = w.indexOf('=');
        const [name, inline] = eq > 0 ? [w.slice(0, eq), w.slice(eq + 1)] : [w, undefined];
        const kind = Object.hasOwn(known, name) ? known[name] : undefined;
        const who = saidOf(op) ? `${NAME} ${saidOf(op)}` : `${NAME} alone`;
        if (!kind) {
            const text = v.max === Infinity && op !== 'withdraw' && op !== 'lease' && op !== 'propose' ? ' A text or a command with options of its own: in quotes, or after --.' : '';
            if (v.elsewhere?.[name]) throw new Error(`${who} does not know ${name}: ${v.elsewhere[name]}.`);
            const guess = closest(name, Object.keys(known));
            const knows = Object.keys(known).length ? `it knows ${Object.keys(known).join(', ')}` : 'it takes no option';
            throw new Error(`${who} does not know ${name}${guess ? `; did you mean ${guess}?` : ` (${knows}).`}${text}`);
        }
        const key = name.slice(2);
        if (kind === 'flag') { if (inline !== undefined) throw new Error(`${name} takes no value.`); flags[key] = true; continue; }
        const value = inline ?? argv[++i];
        if (value === undefined) throw new Error(`${name} needs a value.`);
        if (kind === 'list') { (flags[key] ??= []).push(value); continue; }
        if (Object.hasOwn(flags, key)) throw new Error(`${name} is given twice.`);
        flags[key] = value;
    }
    return { flags, plain };
}

const baseName = (p) => String(p).split('/').pop();
const readB64 = (p) => { try { return readFileSync(p).toString('base64'); } catch { return null; } };
/* A list option: its values, each split at its commas (--attach A,B --attach C). */
const items = (list) => list.flatMap((x) => String(x).split(',')).map((x) => x.trim()).filter(Boolean);
/* A list given as text to the keeper (--to, --cc, --bcc, --with, --keep): one value as it was written, several joined. */
const joined = (list) => (list === undefined ? undefined : list.length === 1 ? list[0] : items(list).join(','));

/* A command line, read: [verb, args] or { refused }. For `files write`, a --from
   local file is read by run(); other verbs keep --from as a plain value. */
export function read(argv) {
    /* An option it does not know: whether a word after it is its value is not known -- both ways tried, so
       that the refusal names the option (tether --bogus 1 mail box list). */
    let found = opOf(plainOf(argv));
    if (found.refused) { const other = opOf(plainOf(argv, true)); if (!other.refused) found = other; }
    if (found.refused) return found;
    let flags, plain;
    try { ({ flags, plain } = optionsOf(found.op, argv)); } catch (error) { return { refused: `${error.message} ${usageOf(found.op)}` }; }
    const { op, target, rest } = opOf(plain);
    if (VERBS[op].max !== Infinity && rest.length > VERBS[op].max) {
        return { refused: `${NAME} ${saidOf(op) || 'alone'} takes ${VERBS[op].max ? `${VERBS[op].max} word${VERBS[op].max > 1 ? 's' : ''} after ${op.includes('.') && !op.startsWith('lease') ? 'its target' : 'it'}` : 'nothing more'}, not "${rest.join(' ')}" (a text with spaces: in quotes). ${usageOf(op)}` };
    }
    for (const [a, b] of [['since', 'from'], ['until', 'to'], ['reason', 'why']]) {
        if (flags[a] !== undefined && flags[b] !== undefined) return { refused: `--${a} and --${b} are the same here: give one. ${usageOf(op)}` };
    }
    return build(op, target, rest, flags);
}

function build(op, target, p, flags) {
    const why = flags.why !== undefined ? { why: flags.why } : {};
    const need = (ok, usage) => (ok ? null : { refused: `${NAME} ${usage}` });
    const opt = (k, as = k) => (flags[k] !== undefined ? { [as]: flags[k] } : {});
    const num = (k) => (flags[k] !== undefined ? { [k]: Number(flags[k]) } : {});
    const list = (k, as = k) => (flags[k] !== undefined ? { [as]: joined(flags[k]) } : {});
    const cal = opt('calendar');
    switch (op) {
        case 'targets': return ['targets', {}];
        case 'pending': return ['pending', {}];
        case 'notices': return ['notices', { all: flags.all === true }];
        case 'lease': { try { return ['lease', JSON.parse(p.join(' '))]; } catch { return { refused: `${NAME} lease '{"why": "...", "minutes": 45, "estimate": 120, "lines": [{ "target": "T", "actions": ["mail.move"], "scope": "Invoices" }]}'` }; } }
        case 'lease.end': return ['lease.end', {}];
        case 'propose': {
            /* tether propose TARGET ITEM field=value ...: each field once. */
            const usage = `${NAME} propose TARGET ITEM field=value ... [--for 1h|1d|always] --why "..."   (what each target accepts: ${NAME})`;
            if (!p[0] || !p[1]) return { refused: usage };
            const values = {};
            for (const w of p.slice(2)) {
                const at = w.indexOf('=');
                if (at < 1) return { refused: `"${w}" is not field=value. ${usage}` };
                const k = w.slice(0, at);
                if (Object.hasOwn(values, k)) return { refused: `${k} is given twice. ${usage}` };
                values[k] = w.slice(at + 1);
            }
            return ['propose', { target: p[0], item: p[1], values, ...opt('for'), ...why }];
        }
        case 'withdraw': {
            /* The reason: the words after the ID, or --reason (or --why, its other name): once. */
            const reason = flags.reason ?? flags.why;
            if (!p[0]) return { refused: `${NAME} withdraw ID [reason]   (ID from "${NAME} pending")` };
            if (reason !== undefined && p.length > 1) return { refused: `give the reason once: after the ID, or --reason. ${usageOf(op)}` };
            return ['withdraw', { id: p[0], ...(reason !== undefined ? { reason } : p.length > 1 ? { reason: p.slice(1).join(' ') } : {}) }];
        }
        case 'serve': return ['serve', {}];
        case 'terminal.run': return need(target && p.length, 'run TARGET "command"') ?? ['terminal.run', { target, command: p.join(' '), ...num('timeout'), ...why }];
        case 'terminal.open': return need(target, 'open TARGET') ?? ['terminal.open', { target, ...why }];
        case 'terminal.read': return need(target, 'read TARGET') ?? ['terminal.read', { target, ...num('lines') }];
        case 'terminal.type': return need(target && p.length, 'type TARGET "keys"') ?? ['terminal.type', { target, text: p.join(' '), enter: !!flags.enter, ...why }];
        /* AN EXTERNAL MCP SERVER, BY COMMAND (11-11): for an agent without MCP tools of its own (OpenCode...):
           its tools listed (from the folder, as the MCP server reads them), or one called -- the same mcp.call,
           checked by the keeper against the same rights. */
        case 'mcp.tools': return ['mcp.tools', { target }];
        case 'mcp.call': {
            let args = {};
            if (p[1] !== undefined) { try { args = JSON.parse(p.slice(1).join(' ')); } catch { return { refused: `${NAME} mcp ${target} ${p[0]}: its arguments are one JSON object, '{"name": "value"}'` }; } }
            if (!args || typeof args !== 'object' || Array.isArray(args)) return { refused: `${NAME} mcp ${target} ${p[0]}: its arguments are one JSON object` };
            return ['mcp.call', { target, tool: p[0], arguments: args, ...why }];
        }
        case 'files.list': return ['files.list', { target, path: p[0] ?? '.' }];
        case 'files.read': return need(p[0], 'files TARGET read PATH') ?? ['files.read', { target, path: p[0] }];
        case 'files.download': return need(p[0], 'files TARGET download PATH [--out DIR]') ?? ['files.download', { target, path: p[0], ...opt('out') }];
        case 'files.search': return need(p.length, 'files TARGET search "text"') ?? ['files.search', { target, text: p.join(' '), path: flags.in ?? '.' }];
        case 'files.write':
            if (!p[0] || (flags.text === undefined) === (flags.from === undefined)) return { refused: `${NAME} files TARGET write PATH --text "..." | --from LOCAL_FILE` };
            return ['files.write', { target, path: p[0], ...(flags.text !== undefined ? { text: flags.text } : { from: flags.from }), ...why }];
        case 'files.move': return need(p.length === 2, 'files TARGET move FROM TO') ?? ['files.move', { target, from: p[0], to: p[1], ...why }];
        case 'files.delete': return need(p[0], 'files TARGET delete PATH') ?? ['files.delete', { target, path: p[0], ...why }];
    }
    if (op.startsWith('browser.')) {
        const tab = flags.tab !== undefined ? { tab: Number(flags.tab) } : {};
        const sel = opt('selector');
        const pace = flags.delay !== undefined ? { delay: Number(flags.delay) } : {};
        switch (op) {
            case 'browser.tabs': return ['browser.tabs', { target }];
            case 'browser.open': return need(p[0], 'browser TARGET open URL') ?? ['browser.open', { target, url: p[0], ...tab, ...why }];
            case 'browser.shot': return ['browser.shot', { target, ...tab }];
            case 'browser.html': return ['browser.html', { target, ...tab, ...sel, ...(flags.readable ? { readable: true } : {}) }];
            case 'browser.console': return ['browser.console', { target, ...tab, ...num('lines') }];
            case 'browser.eval': return need(p.length, 'browser TARGET eval "script"') ?? ['browser.eval', { target, script: p.join(' '), ...tab, ...why }];
            case 'browser.click':
                if (p[0] && flags.selector !== undefined) return { refused: `give the selector once: after click, or --selector. ${usageOf(op)}` };
                return ['browser.click', { target, ...tab, ...(p[0] ? { selector: p[0] } : sel), ...num('x'), ...num('y'), ...opt('button'), ...pace, ...why }];
            case 'browser.type': return need(p.length, 'browser TARGET type "text"') ?? ['browser.type', { target, text: p.join(' '), ...tab, ...sel, ...(flags.fast ? { fast: true } : {}), ...pace, ...why }];
            case 'browser.key': return need(p[0], 'browser TARGET key KEY') ?? ['browser.key', { target, key: p[0], ...tab, ...sel, ...pace, ...why }];
            case 'browser.scroll': return ['browser.scroll', { target, ...tab, ...sel, ...num('dx'), ...num('dy'), ...pace, ...why }];
            case 'browser.upload': {
                if (p.length !== 2) return need(false, 'browser TARGET upload SELECTOR FILE');
                const b64 = readB64(p[1]);
                if (b64 === null) return { refused: `cannot read ${p[1]}` };
                return ['browser.upload', { target, selector: p[0], file: b64, name: flags.name ?? baseName(p[1]), ...opt('mime'), ...tab, ...why }];
            }
            default: return need(p.length === 2, 'browser TARGET drag FROM TO') ?? ['browser.drag', { target, from: p[0], to: p[1], ...tab, ...pace, ...why }];
        }
    }
    if (op.startsWith('mail.')) {
        const box = opt('mailbox');
        switch (op) {
            case 'mail.list': return ['mail.list', { target, ...box, ...opt('since'), ...opt('before') }];
            case 'mail.read': return need(p[0], 'mail TARGET read UID [--mailbox NAME]') ?? ['mail.read', { target, uid: p[0], ...box }];
            case 'mail.source': return need(p[0], 'mail TARGET source UID [--mailbox NAME]') ?? ['mail.source', { target, uid: p[0], ...box }];
            case 'mail.open': return need(p[0], 'mail TARGET open REF') ?? ['mail.open', { target, ref: p[0] }];
            case 'mail.attachment': return need(p.length >= 2, 'mail TARGET attachment UID NAME|N [--mailbox NAME] [--out DIR]') ?? ['mail.attachment', { target, uid: p[0], which: p.slice(1).join(' '), ...box, ...opt('out') }];
            case 'mail.search': return need(p.length, 'mail TARGET search "text" [--mailbox NAME]') ?? ['mail.search', { target, text: p.join(' '), ...box }];
            case 'mail.move': return need(p.length === 2, 'mail TARGET move UID MAILBOX [--from FOLDER]') ?? ['mail.move', { target, uid: p[0], mailbox: p[1], ...opt('from'), ...why }];
            case 'mail.flag': return need(p.length === 2, 'mail TARGET flag UID FLAG [--mailbox NAME]') ?? ['mail.flag', { target, uid: p[0], flag: p[1], ...box, ...why }];
            case 'mail.delete': return need(p[0], 'mail TARGET delete UID') ?? ['mail.delete', { target, uid: p[0], ...box, ...why }];
        }
        const usage = { 'mail.send': 'mail TARGET send --to "a@b" --subject "..." --body "..."', 'mail.reply': 'mail TARGET reply UID --body "..." [--all]', 'mail.forward': 'mail TARGET forward UID --to "a@b" [--body "..."] [--keep all|none|NAMES]' }[op];
        const bad = op === 'mail.send' ? need(flags.to !== undefined && flags.subject !== undefined && flags.body !== undefined, usage)
            : op === 'mail.reply' ? need(p[0] && flags.body !== undefined, usage) : need(p[0] && flags.to !== undefined, usage);
        if (bad) return { refused: `${bad.refused} [--cc "..."] [--bcc "..."] [--format text] [--draft | --at 2026-11-02T08:30] [--no-signature] [--attach FILE]` };
        let att = {};
        if (flags.attach !== undefined) {
            const files = [];
            for (const path of items(flags.attach)) { const b = readB64(path); if (b === null) return { refused: `cannot read the file to attach: ${path}` }; files.push({ name: baseName(path), bytes: b }); }
            att = { attachments: files };
        }
        const common = { ...list('cc'), ...list('bcc'), ...opt('format'), ...opt('draft'), ...opt('at'), ...(flags['no-signature'] ? { signature: false } : {}), ...att, ...why };
        if (op === 'mail.reply') return ['mail.reply', { target, uid: p[0], body: flags.body, ...box, ...opt('all'), ...common }];
        if (op === 'mail.forward') return ['mail.forward', { target, uid: p[0], to: joined(flags.to), ...opt('body'), ...list('keep'), ...box, ...common }];
        return ['mail.send', { target, to: joined(flags.to), subject: flags.subject, body: flags.body, ...common }];
    }
    if (op.startsWith('calendar.')) {
        /* --category is repeatable (an event may wear several); "--category none" clears them. */
        const cats = flags.category ? items(flags.category) : undefined;
        const catArr = cats ? (cats.length === 1 && cats[0].toLowerCase() === 'none' ? [] : cats) : undefined;
        const from = flags.from ?? flags.since; const to = flags.to ?? flags.until;
        const window = { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) };
        const name = p.join(' ');
        switch (op) {
            case 'calendar.categories': return ['calendar.categories', { target }];
            /* The account's calendars: its main one and those shared with it (29-11); --calendar ID reads one. */
            case 'calendar.calendars': return ['calendar.calendars', { target }];
            case 'calendar.category-add': return name ? ['calendar.category-add', { target, name, ...opt('color'), ...why }] : { refused: 'calendar TARGET category add "Name" --color COLOUR' };
            case 'calendar.category-rename': return name ? ['calendar.category-rename', { target, name, ...opt('to'), ...opt('color'), ...why }] : { refused: 'calendar TARGET category rename "Old" --to "New" [--color COLOUR]' };
            case 'calendar.category-delete': return name ? ['calendar.category-delete', { target, name, ...why }] : { refused: 'calendar TARGET category delete "Name"' };
            case 'calendar.list':
                /* One category to keep: until 0.1.3, a second one was dropped in silence. */
                if (cats && cats.length > 1) return { refused: `calendar list keeps the events of one category, not ${cats.length}. ${usageOf(op)}` };
                return ['calendar.list', { target, ...window, ...(cats?.length ? { category: cats[0] } : {}), ...cal }];
            case 'calendar.read': return need(p[0], 'calendar TARGET read ID') ?? ['calendar.read', { target, id: p[0], ...cal }];
            case 'calendar.freebusy': return need(p[0], 'calendar TARGET freebusy "a@b,c@d" [--from DATE] [--to DATE]') ?? ['calendar.freebusy', { target, who: p.join(','), ...window }];
            case 'calendar.attach': {
                if (p.length < 2) return { refused: 'calendar TARGET attach EVENT_ID FILE' };
                const b = readB64(p[1]); if (b === null) return { refused: `cannot read the file to attach: ${p[1]}` };
                return ['calendar.attach', { target, id: p[0], attach: b, attachName: flags['attach-name'] || baseName(p[1]), ...(flags.share ? { share: true } : {}), ...cal, ...why }];
            }
            case 'calendar.detach': return need(p.length >= 2, 'calendar TARGET detach EVENT_ID NAME|N') ?? ['calendar.detach', { target, id: p[0], which: p.slice(1).join(' '), ...cal, ...why }];
            case 'calendar.delete': return need(p[0], 'calendar TARGET delete EVENT_ID') ?? ['calendar.delete', { target, id: p[0], ...cal, ...why }];
            case 'calendar.respond': return need(p.length >= 2, 'calendar TARGET respond EVENT_ID accept|decline|tentative [--comment "..."]') ?? ['calendar.respond', { target, id: p[0], answer: p[1], ...opt('comment'), ...why }];
            case 'calendar.update': return need(p[0], 'calendar TARGET update EVENT_ID [--title] [--start] [--end] [--where] [--notes] [--with] [--category NAME|none] [--online teams|none]') ?? ['calendar.update', { target, id: p[0], ...opt('title'), ...opt('start'), ...opt('end'), ...opt('where'), ...opt('notes'), ...list('with'), ...(catArr !== undefined ? { categories: catArr } : {}), ...opt('online'), ...cal, ...why }];
            default: return need(flags.title !== undefined && flags.start !== undefined && flags.end !== undefined, 'calendar TARGET create --title "..." --start ISO --end ISO [--where "..."] [--notes "..."] [--with "a@b,c@d"] [--category NAME] [--online teams|none]') ?? ['calendar.create', { target, title: flags.title, start: flags.start, end: flags.end, ...opt('where'), ...opt('notes'), ...list('with'), ...(catArr && catArr.length ? { categories: catArr } : {}), ...opt('online'), ...cal, ...why }];
        }
    }
    /* contacts */
    switch (op) {
        case 'contacts.list': return ['contacts.list', { target }];
        case 'contacts.search': return need(p.length, 'contacts TARGET search "name"') ?? ['contacts.search', { target, text: p.join(' ') }];
        case 'contacts.create': return need(flags.name !== undefined || flags.email !== undefined, 'contacts TARGET create --name "..." [--email "..."] [--phone "..."]') ?? ['contacts.create', { target, ...opt('name'), ...opt('email'), ...opt('phone'), ...why }];
        case 'contacts.update': return need(p[0], 'contacts TARGET update ID [--name "..."] [--email "..."] [--phone "..."] [--type work|home|mobile]') ?? ['contacts.update', { target, id: p[0], ...opt('name'), ...opt('email'), ...opt('phone'), ...opt('type'), ...why }];
        case 'contacts.delete': return need(p[0], 'contacts TARGET delete ID') ?? ['contacts.delete', { target, id: p[0], ...why }];
        case 'contacts.attach': {
            if (p.length < 2) return { refused: 'contacts TARGET attach CONTACT_ID FILE (a photo)' };
            const b = readB64(p[1]); if (b === null) return { refused: `cannot read the file to attach: ${p[1]}` };
            return ['contacts.attach', { target, id: p[0], attach: b, attachName: flags['attach-name'] || baseName(p[1]), ...why }];
        }
        default: return need(p[0], 'contacts TARGET read ID') ?? ['contacts.read', { target, id: p[0] }];
    }
}

/* WHAT A HELP IS ABOUT, from its words: { op } (one command), { kind }, or null. Help never acts, so a
   word may be a target or a verb: "mail send --help" and "mail box send --help" both give send's. */
function helpTarget(words) {
    const [w0, w1, w2] = words;
    if (w0 === undefined) return null;
    if (Object.hasOwn(VERBS, w0) && VERBS[w0].usage) return { op: w0 };
    const byTool = Object.keys(VERBS).find((k) => VERBS[k].tool === w0 && VERBS[k].usage);
    if (byTool) return { op: byTool };
    if (Object.hasOwn(GENERAL, w0)) return { op: GENERAL[w0] };
    if (w0 === 'serve') return { op: 'serve' };
    if (Object.hasOwn(TERMINAL, w0)) return { op: TERMINAL[w0] };
    const kind = KIND_ALIASES[w0] ?? w0;
    if (kind === 'terminal') { const sub = [w2, w1].find((w) => Object.hasOwn(TERMINAL, w ?? '')); return sub ? { op: TERMINAL[sub] } : { kind }; }
    if (kind === 'mcp') return words.length >= 3 ? { op: 'mcp.call' } : { kind };
    if (!KINDS.some(([k]) => k === kind)) return null;
    const subs = subsOf(kind);
    for (const i of [2, 1]) {
        const sub = words[i];
        if (!subs.includes(sub)) continue;
        if (sub === 'category') return CATEGORY.includes(words[i + 1]) ? { op: `calendar.category-${words[i + 1]}` } : { kind };
        return { op: `${kind}.${sub}` };
    }
    return { kind };
}

/* THE DIGEST, ONCE A SESSION: the first plain "tether" since the machine started says what tether can do.
   The mark is a file in the temporary folder, by the agent's folder and the boot (so a restart says it
   again); never in the agent's folder, whose files are the protocol's. Only the one that makes the mark says it. */
export function firstOfSession(folder) {
    let boot = '';
    try { boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { /* none: by the folder alone */ }
    const mark = join(tmpdir(), `${NAME}-said-${createHash('sha256').update(`${folder}\n${boot}`).digest('hex').slice(0, 16)}`);
    try { closeSync(openSync(mark, 'wx')); return true; } catch { return false; }
}

/* Runs one command line. Resolves with { code, out, err }: nothing is printed here. `digest`: say what tether
   can do after a plain "tether" (the command does, once a session: firstOfSession). */
export async function run(argv, { env = process.env, cwd = process.cwd(), wait, onHeld, digest = () => false } = {}) {
    const args = [...argv];
    let dir;
    const end = () => (args.indexOf('--') < 0 ? args.length : args.indexOf('--'));
    const at = args.findIndex((w, i) => i < end() && (w === '--dir' || w.startsWith('--dir=')));
    if (at >= 0) {
        const inline = args[at].startsWith('--dir=');
        dir = inline ? args[at].slice(6) : args[at + 1];
        if (!dir) return { code: 64, out: '', err: '--dir needs a folder.\n' };
        args.splice(at, inline ? 1 : 2);
    }
    /* HELP NEVER ACTS: --help or -h anywhere before --, "tether help", "tether help KIND [VERB]". */
    const [first] = args;
    const before = args.slice(0, end());
    const isHelp = (w) => w === '--help' || w === '-h';
    if (isHelp(first) || first === 'help') return { code: 0, out: `${helpOf(...before.slice(1).filter((w) => !isHelp(w)))}\n`, err: '' };
    if (first === '--version') return { code: 0, out: `${VERSION}\n`, err: '' };
    if (before.some(isHelp)) {
        const words = plainOf(before.filter((w) => !isHelp(w)));
        if (!words.length) return { code: 0, out: `${helpOf()}\n`, err: '' };
        return helpTarget(words) ? { code: 0, out: `${helpOf(...words)}\n`, err: '' } : { code: 64, out: '', err: `Unknown: ${words[0]}. Run "${NAME} --help".\n` };
    }
    const what = read(args);
    if (what.refused) return { code: 64, out: '', err: `${what.refused}\n` };
    if (what[0] === 'serve') return { code: 64, out: '', err: `${NAME} serve runs as a command of its own.\n` };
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
    /* files download --out DIR: the file is written by the keeper into this folder's files/; here it is moved to DIR. */
    const outDir = what[0] === 'files.download' ? what[1].out : undefined;
    if (what[0] === 'files.download') delete what[1].out;
    const r = await ask(folder, what[0], what[1], { ...(wait ? { wait } : {}), onHeld });
    if (r.ok && what[0] === 'files.download') {
        if (outDir === undefined) return { code: 0, out: `${savedHere(folder, r.text)}\n`, err: '' };
        try {
            const to = moveSaved(folder, r.text, outDir);
            const said = r.text.replace(/\n?\[\[saved [^\]]*\]\]/, '');
            return { code: 0, out: `${said}\n${to ? `Saved: ${to}\n` : ''}`, err: '' };
        } catch (e) { return { code: 1, out: '', err: `cannot write to ${outDir}: ${e.code ?? e.message}\n` }; }
    }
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
    if (r.ok) return { code: 0, out: `${r.text}\n${what[0] === 'targets' && digest(folder) ? `\n${DIGEST}\n` : ''}`, err: '' };
    return { code: r.nokeeper ? 3 : r.late ? 4 : 1, out: '', err: `${failed(r.text)}\n` };
}

const main = (() => { try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (main) {
    const argv = process.argv.slice(2);
    /* tether serve: its own options (host/serve.mjs refuses one it does not know), --name=value too; its help never serves. */
    if (argv[0] === 'serve' && !argv.includes('--help') && !argv.includes('-h')) {
        const { serveMain } = await import('../host/serve.mjs');
        await serveMain(argv.slice(1).flatMap((w) => (/^--[a-z-]+=/.test(w) ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w])));
    } else {
        const r = await run(argv, { digest: firstOfSession, onHeld: (until) => process.stderr.write(`Waiting for a person (until ${new Date(until).toLocaleTimeString()})...\n`) });
        if (r.out) process.stdout.write(r.out);
        if (r.err) process.stderr.write(r.err);
        process.exitCode = r.code;
    }
}
