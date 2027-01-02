/* AUTONOMY FOR A WHILE (a lease, #455): asked ONCE by an agent, approved by a person, it lets the calls it
 * lists go without asking, until its time is up or its count of actions is spent.
 *
 * A lease is an ALLOWLIST, never "everything but": lines, each one access x actions x a scope.
 *
 *   { target: 'pro', actions: ['mail.move', 'mail.flag'], scope: 'Invoices' }
 *   { target: 'dev', actions: ['terminal.run'], scope: 'npm' }
 *   { target: 'gh', actions: ['create_issue'] }             (an MCP server: its tools by name)
 *
 * The scope says, for each kind of action, what the existing rules say (rights.mjs, covers): a path, the first
 * words of a command, a site; for mail, a folder; for what leaves (a mail, an invitation), the addresses or
 * domains it may go to -- none listed, a mail out is never covered (a draft is).
 *
 * It never goes beyond the level: only a call the rights would ASK turns into yes; one they refuse stays refused.
 * And some calls are asked one by one whatever a lease says (NEVER, a destructive terminal line, a destructive or
 * new MCP tool, a reply whose recipients are not known before it goes).
 *
 * Pure functions: no clock, no file. The keeper holds the leases (store.mjs) and applies them. */
import { covers, cleanRule, siteMatches } from './rights.mjs';
import { VERBS, reads, oneLine, no } from './verbs.mjs';

export const MINUTES_MAX = 120;
export const LINES_MAX = 20;
export const ESTIMATE_MAX = 2000;
/* The cap of actions: the estimate and half again. Past it, the agent asks again. */
export const capOf = (estimate) => Math.ceil(estimate * 1.5);
/* Never covered: a firmware, a script with a page's full rights. */
export const NEVER = Object.freeze(['device.flash', 'device.talk', 'voicebox.update', 'browser.eval']);
const SENDS = ['mail.send', 'mail.reply', 'mail.forward', 'calendar.create', 'calendar.update'];
const FOLDER = ['mail.move', 'mail.flag', 'mail.delete'];

/* What a line's scope means for a verb, or null: a verb with no scope of its own takes none. */
export function scopeKind(verb) {
    if (['files.write', 'files.move', 'files.delete'].includes(verb)) return 'path';
    if (verb === 'terminal.run') return 'command';
    if (verb.startsWith('browser.')) return 'site';
    if (FOLDER.includes(verb)) return 'folder';
    if (SENDS.includes(verb)) return 'to';
    return null;
}

/* The lines an agent asks, checked against what it was given: refused whole, with why, when one is wrong. */
export function cleanLines(lines, targetOf, agent) {
    if (!Array.isArray(lines) || !lines.length) no('lines: a list of { target, actions, scope? } -- nothing was asked');
    if (lines.length > LINES_MAX) no(`${LINES_MAX} lines at most`);
    return lines.map((l, i) => {
        const at = `line ${i + 1}`;
        const t = targetOf(oneLine(l?.target, 100));
        const level = t?.grants?.[agent]?.level;
        if (!level) no(`${at}: no target ${oneLine(l?.target, 100)} that you were given`);
        if (level === 'watch') no(`${at}: ${t.title} is read only for you; an autonomy never goes beyond the level`);
        const actions = [...new Set((Array.isArray(l.actions) ? l.actions : []).map((x) => oneLine(x, 128)).filter(Boolean))];
        if (!actions.length) no(`${at}: say which actions`);
        for (const x of actions) {
            if (t.kind === 'mcp') {
                const tool = (t.catalog?.tools ?? []).find((y) => y.name === x);
                if (!tool) no(`${at}: ${t.title} has no tool ${x}`);
                if (tool.class === 'destructive') no(`${at}: ${x} may delete or overwrite: it is asked each time`);
                continue;
            }
            if (!VERBS[x]?.kinds?.includes(t.kind)) no(`${at}: ${x} is not an action on ${t.title}`);
            if (reads(x)) no(`${at}: ${x} only reads: it needs no autonomy`);
            if (NEVER.includes(x)) no(`${at}: ${x} is asked each time`);
        }
        const rawScope = String(l.scope ?? '').slice(0, 300);
        let scope = oneLine(rawScope, 300);
        if (scope) {
            const loose = actions.filter((x) => t.kind === 'mcp' || !scopeKind(x));
            if (loose.length) no(`${at}: ${loose.join(', ')} take no scope: put them on a line of their own`);
            const kinds = new Set(actions.map(scopeKind));
            if (kinds.size > 1) no(`${at}: one kind of scope a line (a path, a command, a site, a folder or addresses)`);
            const kind = [...kinds][0];
            if (['path', 'command', 'site'].includes(kind)) {
                const r = cleanRule({ kind, value: kind === 'path' ? rawScope : scope });
                if (r.refused) no(`${at}: ${r.refused}`);
                scope = r.value;
            }
        }
        return { target: t.id, actions, ...(scope ? { scope } : {}) };
    });
}

const addresses = (a) => [a.to, a.cc, a.bcc, a.with].filter(Boolean).join(',').split(/[,;]/)
    .map((x) => (/<([^>]+)>/.exec(x)?.[1] ?? x).trim().toLowerCase()).filter(Boolean);
const inFolder = (f, top) => { const x = String(f).toLowerCase(); const s = top.toLowerCase(); return x === s || x.startsWith(`${s}/`); };

/* Whether one line covers one call (a tool of an MCP server: `tool`, as the keeper's catalog says it). */
export function lineCovers(line, t, verb, a = {}, tool = null) {
    if (line?.target !== t.id) return false;
    if (tool) return line.actions.includes(tool.name) && tool.class !== 'destructive' && tool.fresh !== true;
    if (!line.actions.includes(verb) || NEVER.includes(verb)) return false;
    const kind = scopeKind(verb);
    const scope = line.scope ?? '';
    if (kind === 'to') {
        if (a.draft === true) return true;
        if (verb === 'mail.reply') return false;
        const to = addresses(a);
        if (!to.length) return verb.startsWith('calendar.');
        const ok = scope.toLowerCase().split(/[\s,;]+/).filter(Boolean);
        return to.every((x) => ok.some((s) => (s.includes('@') ? x === s : siteMatches(x.split('@')[1], s))));
    }
    if (!scope) return true;
    if (kind === 'folder') { const named = [a.mailbox, a.from].filter(Boolean); return named.length > 0 && named.every((f) => inFolder(f, scope)); }
    return covers({ kind, value: scope }, verb, a);
}

/* A line in plain words, for the journal and the agent. */
export const lineText = (l, title = l.target) => `${title}: ${l.actions.join(', ')}${l.scope ? ` (${l.scope})` : ''}`;
