/* THE KEEPER: the side that holds the targets and their secrets, checks the
 * rights, asks a person when it must, runs the connector, answers, and journals.
 * An application runs one (or `serve` does).
 *
 *   const k = keeper(storeDir, {
 *       sides: () => [{ dir, who }],          each agent's folder, and who it is
 *       ask: (request) => Promise<decision>,  a call waits for a person: show it (optional)
 *       secrets: (name) => Promise<string>,   a secret a connector needs, from the host's store
 *       connectors: { name: connector },      how each kind of target is reached
 *       local: false,                         true adds the `local` connector (tests, serve)
 *                                             the `ssh` connector is added unless `connectors.ssh` is given (null to drop it)
 *       timeout: 10 * 60_000,                 how long a call waits for a person
 *   });
 *   k.pump();                     take what the agents asked since (every half second or so)
 *   k.approvals();                the calls waiting for a person
 *   k.decide(id, 'yes' | 'no' | 'always', by, word, args)   args: an MCP call's text arguments as the person edited them (yes only)
 *   k.stop(agent?, by)            every target of an agent cut ("*" or none: everybody)
 *   k.leases(agent?)              the autonomies running (leases.mjs): an agent's lines, its time and its count;
 *                                 a lease is asked as a call ('lease'), decided with args { lines: [i], minutes }
 *   k.journal({ agent, target, since, limit })
 *   k.act(op, args, who)          a person's change from the page, or an agent's call: Promise<{ ok, text, data }>
 *   k.read(verb, args, by)        a person's read from the page (mail.open): never asked, journaled as theirs;
 *                                 Promise<{ ok, text, data: { raw, folder, ref, cut... } | code }>
 *   k.console(target, by)         a person attaches to the SHARED CONSOLE of a machine (ssh): Promise<handle>
 *                                 { replay, state(), write(keys), resize(cols, rows), hidden(on), hideFromAi(on),
 *                                   takeBack(), interrupt(), detach() }; `onEvent` gets { type: 'data' | 'state' | 'closed' }
 *   k.onChange(fn)                something a page shows changed
 *   k.notice({ agent, target, kind, text, ref })   something that happened LATER (a mail returned,
 *                                 a scheduled send that failed): told to the agent and to the person
 *
 * WHO ASKS IS SAID BY THE FOLDER. The application gives each folder its who
 * ({ id, kind: "agent", name }); what an ask says of itself is never believed.
 *
 * `ask` may resolve to "yes", "no", "always", or { decision, by, word }; a
 * person deciding on the page (decide) ends the same request, whichever comes
 * first. Without `ask`, only decide does.
 */
import { sinkIn } from './sink.mjs';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync, renameSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openStore } from '../server/store.mjs';
import { VERBS, Refused, check, detail as detailOf, no, oneLine, isVerb, reads } from '../server/verbs.mjs';
import { decide as rightsOf, ruleFrom, LEVELS, toolDecide, classesOf } from '../server/rights.mjs';
import { lines, notices as noticesOf, sayNotices, TOOLS } from '../server/mcp.mjs';
import { offered, catalogOf, freshened, catalogDiff, argsProblem, resultText, splitMedia, TOOLS_FILE, NEW_TOOLS, takenAtOnce } from '../server/external.mjs';
import { mcp as mcpConnector } from './connectors/mcp.mjs';
import { openJournal, hide } from './journal.mjs';
import { NAME } from '../server/name.mjs';
import { approvals as openApprovals, TIMEOUT_MS } from './approvals.mjs';
import { cardOf } from '../server/cards.mjs';
import { cleanLines, lineCovers, lineText, capOf, MINUTES_MAX, ESTIMATE_MAX } from '../server/leases.mjs';
import { schemaOf, checkProposal, sayProposable, sayValue } from '../server/settings.mjs';
import { local as localConnector } from './connectors/local.mjs';
import { ssh as sshConnector } from './connectors/ssh.mjs';
import { webdav as webdavConnector } from './connectors/webdav.mjs';
import { graph as graphConnector } from './connectors/graph.mjs';
import { gdrive as gdriveConnector } from './connectors/gdrive.mjs';
import { mail as mailConnector } from './connectors/mail.mjs';
import { calendar as calendarConnector } from './connectors/calendar.mjs';
import { contacts as contactsConnector } from './connectors/contacts.mjs';
import { device as deviceConnector } from './connectors/device.mjs';

export { openStore, Refused, LEVELS };
/* Older than this when first seen, an ask is not done: its command stopped waiting a while ago. */
export const TOO_LATE_MS = 60_000;
/* SMALL FILES (18-11, the owner: only what is active, a little past): asks.jsonl and answers.jsonl are a mailbox
   between an agent and its keeper, not a history (the journal is). Past ROTATE_BYTES, the answers keep only the last
   KEEP_MS (and those of asks still under way), written whole by the keeper, their only writer; the asks are put aside
   (asks.jsonl.old, still read) and the agents start a new file; put aside, it goes after OLD_MS. An ask older than
   KEEP_MS is history: never answered again. */
export const ROTATE_BYTES = 256 * 1024;
export const KEEP_MS = 60 * 60_000;
export const OLD_MS = 10 * 60_000;
const PERSON = { id: 'person', kind: 'person', name: 'A person' };

const MEANS = {
    watch: 'read only',
    propose: 'you read; every action is asked of a person',
    frame: 'you read, and act where a rule allows; the rest is asked of a person',
    free: 'everything',
};
/* An MCP server's tools, by level (rights.mjs, CLASS_PRESETS). */
const MCP_MEANS = {
    watch: 'its read-only tools (one that seems to read but does not say so: each call approved)',
    propose: 'its tools; a person approves each one that writes or deletes',
    frame: 'its tools, as set class by class',
    free: 'its tools; a person approves each one that deletes or overwrites',
};
const ruleText = (r) => (r.kind === 'path' ? `under ${r.value}` : r.kind === 'verb' ? r.value : r.kind === 'site' ? `site ${r.value}` : `"${r.value}"`);

/* What an agent reads of its targets. */
export function sayTargets(list) {
    if (!list.length) return 'You were given no target.';
    const out = ['Your targets:'];
    for (const t of list) {
        /* What it accepts proposals for (settings.mjs): a person approves each. */
        const proposes = t.proposes?.length ? [`      you may propose (a person approves each): ${NAME} propose ${t.id} ITEM field=value ... --why "..."`, ...sayProposable(t.proposes).map((x) => `        ${x}`)] : [];
        if (t.kind === 'mcp') {
            out.push(`  ${t.id} (mcp) "${t.title}": an external MCP server: ${MCP_MEANS[t.level]}; its tools are named ${t.id}-... among your MCP tools${t.tools !== undefined ? ` (${t.tools} now)` : ''}; by command: ${NAME} mcp ${t.id}`);
            if (t.needs) out.push(`      ${t.title} needs its owner to ${t.needs === 'signin' ? 'sign in' : 'reconnect'}: its tools wait until then`);
            out.push(...proposes);
            continue;
        }
        out.push(`  ${t.id} (${t.kind}) "${t.title}": ${t.level}: ${MEANS[t.level]}`);
        if (t.level === 'frame' && t.rules.length) out.push(`      allowed without asking: ${t.rules.map(ruleText).join(', ')}`);
        out.push(...proposes);
    }
    out.push('Say why in one short line when you act: a person may read it before deciding.');
    return out.join('\n');
}

/* An MCP call's text argument a person may edit on its card: one its card shows whole (cards.mjs, ARG_MAX). */
const EDIT_MAX = 2000;
/* How long a connector may take to say what a request is about, before it is asked anyway. */
const DESCRIBE_MS = 6000;

/* A file an agent handed over (a firmware to flash), put in its folder's files/ by its
   command: read once into the call as base64, then removed. Only a plain name there. */
function withFile(dir, a) {
    if (typeof a.imageFile !== 'string') return a;
    const { imageFile, ...rest } = a;
    if (!/^[0-9a-f-]{36}\.bin$/.test(imageFile)) return rest;
    const file = join(dir, 'files', imageFile);
    try { const image = readFileSync(file).toString('base64'); rmSync(file, { force: true }); return { ...rest, image }; } catch { return rest; }
}

/* How long an act may run before its agent stops waiting (it is then told the act may have been done). */
export const RUN_MS = 10 * 60_000;
const runFor = (verb, a) => (verb === 'files.download' ? 60 * 60_000 : verb === 'terminal.run' && Number(a.timeout) > 0 ? Math.max(RUN_MS, Number(a.timeout) * 1000 + 60_000) : RUN_MS);
/* What a late notice is: mail.bounced, mail.delayed, mail.later-failed... */
const NOTICE_KIND = /^[a-z][a-z0-9.-]{0,40}$/;

/* "To reconnect" is told to its AIs only once it holds a while (06-12): at a server's start a token can be refused
   for a moment (the owner saw OS-Slack said "to reconnect" at each update, while it was connected). */
export const RECONNECT_CONFIRM_MS = 90_000;
export function keeper(dir, { sides = () => [], ask, notify, secrets = async () => { throw new Refused('no secret store was given'); }, connectors = {}, local = false, timeout = TIMEOUT_MS, now = () => Date.now(), reconnectConfirmMs = RECONNECT_CONFIRM_MS } = {}) {
    const store = openStore(dir, { now });
    const known = new Set();                         // every secret value handed to a connector
    const journal = openJournal(dir, { now, secrets: () => known });
    const listeners = new Set();
    const changed = (what) => { for (const fn of listeners) { try { fn(what); } catch { /* its fault */ } } };
    const queue = openApprovals({ now, timeout, onChange: (w) => changed({ approvals: w }) });
    const conns = { ...connectors };
    if (local && !conns.local) conns.local = localConnector();
    /* The SSH connector is wired in by default: it is only a client, holds
       nothing until a target asks it to connect, and loads ssh2 lazily. A host
       that does not want it passes `connectors: { ssh: null }`. */
    if (!('ssh' in conns)) conns.ssh = sshConnector();
    /* The online-folder connectors are wired in by default too: each is a plain
       HTTPS client that holds nothing until a target asks it to connect (webdav
       holds nothing at all; graph caches only a token it fetched; gdrive only folder
       ids). A host that does not want one passes `connectors: { webdav: null }` /
       `{ graph: null }` / `{ gdrive: null }`. */
    if (!('webdav' in conns)) conns.webdav = webdavConnector();
    if (!('graph' in conns)) conns.graph = graphConnector();
    if (!('gdrive' in conns)) conns.gdrive = gdriveConnector();
    /* The mail connector, wired in by default: an IMAP client that holds nothing
       until a target asks it to connect, and caches only a token it minted from the
       stored refresh token. A host that does not want it passes `{ mail: null }`. */
    if (!('mail' in conns)) conns.mail = mailConnector();
    if (!('calendar' in conns)) conns.calendar = calendarConnector();
    if (!('contacts' in conns)) conns.contacts = contactsConnector();
    /* Work done in a person's browser (a device to flash): it waits for a page to run it. */
    if (!('device' in conns)) conns.device = deviceConnector({ now });
    /* External MCP servers: an HTTP client that holds nothing until a target of kind mcp is listed or called. */
    if (!('mcp' in conns)) conns.mcp = mcpConnector({ now });
    /* What a connector is handed for one target: who asks, and its secrets by the
       name the target gives them (the host keeps the values). */
    const ctxOf = (t, agent) => ({
        agent,
        name: nameOf(agent),
        /* `opts.fresh` (an MCP server refused the token it had, 16-11): the host refreshes it first. */
        secret: async (key, opts) => {
            const name = t.secrets?.[key];
            if (!name) no(`${t.title} names no secret "${key}"`);
            const value = await (opts?.fresh === true ? secrets(name, { fresh: true }) : secrets(name));
            if (typeof value === 'string' && value) known.add(value);
            return value;
        },
    });
    /* A connector with work of its own at a set time (a mail sent later) is woken
       once with the keeper's hand, then ticked each minute. */
    const tickers = Object.values(conns).filter((c) => typeof c?.tick === 'function');
    for (const c of tickers) c.wake?.({ dir, now, target: (id) => store.target(id), ctx: ctxOf, stopped: (id) => store.stopped(id), note: (line) => journal.append({ ...line, ...(line.agent ? { agent: { id: line.agent.id, name: nameOf(line.agent.id) } } : {}) }), notice: (n) => notice(n) });
    const ticker = tickers.length ? setInterval(() => { for (const c of tickers) Promise.resolve(c.tick()).catch(() => { /* tried again next minute */ }); }, 60_000) : null;
    ticker?.unref?.();
    store.onChange((w) => changed({ store: w }));
    journal.onAppend((l) => changed({ journal: l }));

    /* ---- what happened later ----
       A mail that came back, a scheduled send that failed: no ask waits for it. A notice is
       journaled (op "notice"), appended to the agent's folder (notices.jsonl: its MCP server
       tells it on its next call, or with the notices tool), handed to the application
       (`notify`: to show it to the person and wake the agent), and said to the pages (onChange). */
    function notice({ agent, target, kind, text, ref } = {}) {
        const id = oneLine(agent && typeof agent === 'object' ? agent.id : agent, 100);
        const k = oneLine(kind, 41);
        if (!NOTICE_KIND.test(k)) no('a notice needs a kind, like mail.bounced');
        const t = target && typeof target === 'object' && target.id ? { id: oneLine(target.id, 100), title: oneLine(target.title ?? store.target(target.id)?.title, 200) } : null;
        const n = { id: randomUUID(), at: new Date(now()).toISOString(), agent: id || null, ...(t ? { target: t } : {}), kind: k, text: hide(oneLine(text, 1000), known), ...(ref ? { ref: oneLine(ref, 300) } : {}) };
        journal.append({ op: 'notice', agent: id ? { id, name: nameOf(id) } : undefined, target: t ?? undefined, kind: k, detail: n.text, ref: n.ref });
        const side = id ? sides().find((s) => s.who?.id === id) : null;
        if (side) { try { mkdirSync(side.dir, { recursive: true }); appendFileSync(join(side.dir, 'notices.jsonl'), `${JSON.stringify(n)}\n`); } catch { /* journaled and told anyway */ } }
        try { notify?.(n); } catch { /* the application's */ }
        changed({ notice: n });
        return n;
    }

    const agents = () => sides().map((s) => s.who);
    const nameOf = (id) => agents().find((w) => w.id === id)?.name ?? id;
    const agentRef = (who) => ({ id: who.id, name: who.name ?? who.id });
    const byRef = (by) => (by ? { id: oneLine(by.id, 100) || PERSON.id, name: oneLine(by.name, 80) || PERSON.name } : null);
    const minutes = Math.round(timeout / 60_000);

    /* ---- an agent's call ---- */
    async function call(verb, given, who, { held, started: begun } = {}) {
        const me = agentRef(who);
        if (store.stopped(who.id)) {
            journal.append({ agent: me, verb, decision: 'stopped' });
            no('a person stopped everything for you: nothing was done');
        }
        let a = check(verb, given);
        if (verb === 'targets') {
            const all = store.targets();
            const mine = all.filter((t) => t.kind === 'mcp').length ? offered(all, who.id, { reserved: RESERVED }) : [];
            const list = all.filter((t) => t.grants[who.id]).map((t) => ({ id: t.id, title: t.title, kind: t.kind, level: t.grants[who.id].level, rules: t.grants[who.id].rules,
                ...(t.kind === 'mcp' ? { tools: mine.filter((x) => x.target === t.id).length, ...(t.catalog?.needs ? { needs: t.catalog.needs } : {}) } : {}) }));
            /* What each target accepts proposals for (settings.mjs): said with it, as its connector lists them now. */
            for (const x of list) {
                const conn = conns[store.target(x.id)?.connector];
                if (typeof conn?.settings !== 'function') continue;
                try { const schema = schemaOf(await conn.settings(store.target(x.id), ctxOf(store.target(x.id), who.id))); if (schema.length) x.proposes = schema; } catch { /* said without them */ }
            }
            const [l] = store.leases(who.id);
            return { text: `${sayTargets(list)}${l ? `\nYour autonomy, until ${l.until}: ${l.count} of ${l.cap} actions used; ${l.lines.map((x) => lineText(x)).join('; ')}` : ''}`, data: list };
        }
        /* Its own requests still waiting for a person, and taking one back. Scoped to
           the agent: a conversation sees and withdraws only its own, never another's. */
        if (verb === 'pending') {
            const list = queue.list(me.id).map((r) => ({ id: r.id, verb: r.verb, target: r.target?.title ?? null, detail: r.detail ?? '', why: r.why ?? '', since: r.at }));
            return { text: list.length ? list.map((r) => `${r.id}  ${r.verb}${r.target ? ` on ${r.target}` : ''}${r.detail ? ` — ${r.detail}` : ''}${r.why ? ` (${r.why})` : ''}`).join('\n') : 'No request of yours is waiting for a person.', data: list };
        }
        if (verb === 'notices') {
            const side = sides().find((s) => s.who?.id === who.id);
            const list = side ? noticesOf(side.dir, { all: a.all === true }) : [];
            return { text: list.length ? sayNotices(list) : 'Nothing new happened since.', data: list };
        }
        if (verb === 'withdraw') {
            queue.withdraw(oneLine(a.id, 100), me.id, a.reason);
            journal.append({ agent: me, verb: 'withdraw', detail: oneLine(a.id, 100), ...(a.reason ? { word: oneLine(a.reason, 200) } : {}) });
            return { text: `Withdrew the request ${oneLine(a.id, 100)}: it can no longer be approved.` };
        }
        if (verb === 'lease') return askLease(a, who, me, held);
        if (verb === 'propose') return askProposal(a, who, me, held);
        if (verb === 'lease.end') {
            const [l] = store.leases(who.id);
            if (!l) no('no autonomy of yours is running');
            const e = endLease(l, 'done');
            return { text: `Your autonomy ended: ${e.count} action${e.count === 1 ? '' : 's'} done.` };
        }
        const t = store.target(a.target);
        const g = t?.grants?.[who.id];
        if (!t || !g) no(`no target ${a.target} that you were given`);
        if (!VERBS[verb].kinds.includes(t.kind)) no(`${verb} is not for a ${t.kind} target`);
        if (VERBS[verb].done === false) no(`${verb} is not available yet`);
        const conn = conns[t.connector];
        if (!conn) no(`${t.title} cannot be reached from here: its connector is off`);
        /* A tool of an external MCP server: the keeper's own catalog says what it is, never the agent's list. */
        const tool = t.kind === 'mcp' ? (t.catalog?.tools ?? []).find((x) => x.name === a.tool) ?? null : null;
        const base = { agent: me, target: { id: t.id, title: t.title }, verb, detail: detailOf(verb, a), why: a.why, ...(tool ? { tool: tool.name, class: tool.class } : {}) };
        if (t.kind === 'mcp' && !tool) {
            journal.append({ ...base, decision: 'refused', because: 'tool' });
            no(`${t.title} has no tool ${oneLine(a.tool, 128)} (its list may have changed: look at your tools again) -- nothing was done`);
        }
        /* A browser verb on a tab: the site of the page in it, read from the connector (the tabs its person granted), for
           the site rules -- never taken from the agent. */
        let seen = a;
        if (t.kind === 'browser' && verb !== 'browser.open' && typeof conn.siteOf === 'function') {
            try { const site = conn.siteOf(t, a); if (site) seen = { ...a, tabSite: String(site) }; } catch { /* no site: asked */ }
        }
        const d = tool ? toolDecide(g, tool) : rightsOf(g.level, verb, seen, g.rules);
        /* A destructive terminal line: said so in the journal, whatever comes of it. */
        if (d.because === 'destructive' && d.risk) base.risk = d.risk.kind;
        if (d.go === 'no') {
            journal.append({ ...base, decision: 'refused', because: d.because, level: g.level });
            if (tool) no(`${t.title}: the tool ${tool.name} (${tool.class}) is not allowed to you -- nothing was done`);
            no(`${t.title} is at level ${g.level}: ${MEANS[g.level]}`);
        }
        if (tool) {
            const problem = argsProblem(tool.inputSchema, a.arguments);
            if (problem) no(`${tool.name}: ${problem} -- nothing was done`);
            try { conn.admit?.(t, who.id); } catch (e) { journal.append({ ...base, decision: 'refused', because: 'rate' }); throw e; }
        }
        let outcome = { decision: 'auto' }; let asked = null; let edited = [];
        /* A live autonomy that lists this call: not asked (leases.mjs) -- never beyond the level, never a destructive line. */
        const lease = d.go === 'ask' && d.because !== 'destructive' ? leaseFor(who.id, t, verb, seen, tool) : null;
        if (d.go === 'ask' && !lease) {
            /* "Always" on an external tool: yes for that tool, for this agent -- never for a destructive one (only the page sets that). */
            /* A destructive terminal line: asked each time, never "always". */
            const rule = tool ? (tool.class !== 'destructive' ? { kind: 'tool', value: tool.name } : null) : d.because === 'destructive' ? null : ruleFrom(verb, seen);
            /* What a person approves, as facts for a card; and what it is about (the mail
               answered, the invitation), when the connector can tell -- a read, briefly. */
            const card = cardOf(verb, a, t, tool);
            if (d.because === 'destructive' && d.risk) card.destructive = d.risk.kind;
            if (typeof conn.describe === 'function') {
                try {
                    const about = await Promise.race([conn.describe(verb, t, a, ctxOf(t, who.id)), new Promise((r) => { setTimeout(() => r(null), DESCRIBE_MS).unref?.(); })]);
                    if (about && typeof about === 'object') card.about = about;
                } catch { /* the card says less, the request still goes */ }
            }
            /* EDITABLE (16-11): an MCP call's text arguments shown whole on its card (a reply's text...): the person may
               change them before approving (decide's args). The arguments themselves stay here, never in a page's list. */
            /* A terminal line (terminal.type's text, terminal.run's command) may be edited too: the person sends their own. */
            const termKey = verb === 'terminal.type' ? 'text' : verb === 'terminal.run' ? 'command' : '';
            const editable = tool ? Object.entries(a.arguments ?? {}).filter(([k, v]) => typeof v === 'string' && v.length <= EDIT_MAX && k !== 'why').map(([k]) => k).slice(0, 40)
                : termKey && String(a[termKey] ?? '').length <= EDIT_MAX ? [termKey] : [];
            const { request, decision } = queue.open({ ...base, card, level: g.level, ...(rule ? { rule } : {}), ...(editable.length ? { editable } : {}), ...(d.because === 'destructive' ? { destructive: d.risk?.kind ?? 'other' } : {}) });
            asked = request.id;
            if (editable.length) editing.set(request.id, tool ? { args: a.arguments, schema: tool.inputSchema, editable } : { verb, args: a, editable });
            offer(request, held);
            try { outcome = await decision; } finally { editing.delete(request.id); }
            /* Approved as the person edited it: those arguments go, said in the journal and to the agent. */
            if (outcome.args && (outcome.decision === 'yes' || outcome.decision === 'always')) {
                if (tool) {
                    edited = Object.keys(outcome.args).filter((k) => outcome.args[k] !== a.arguments?.[k]);
                    a = { ...a, arguments: { ...a.arguments, ...outcome.args } };
                } else {
                    edited = Object.keys(outcome.args).filter((k) => outcome.args[k] !== a[k]);
                    a = { ...a, ...outcome.args };
                }
                base.detail = detailOf(verb, a);
            }
            if (outcome.decision === 'always' && rule && tool) {
                try {
                    store.toolRights(t.id, who.id, { tools: { [tool.name]: 'yes' } });
                    journal.append({ op: 'allow', agent: me, target: base.target, rule, by: outcome.by });
                } catch { /* the call is still approved */ }
            } else if (outcome.decision === 'always' && rule) {
                try {
                    store.allow(t.id, who.id, rule);
                    journal.append({ op: 'allow', agent: me, target: base.target, rule, by: outcome.by });
                    /* Rules count from "frame" up: at "propose", "always" would add a rule that
                       never applies. The target moves to "frame", and the screen says so. */
                    if (store.grantOf(t.id, who.id)?.level === 'propose') {
                        store.grant(t.id, who.id, 'frame');
                        journal.append({ op: 'level', agent: me, target: base.target, level: 'frame', by: outcome.by });
                    }
                } catch { /* the call is still approved */ }
            }
            if (outcome.decision !== 'yes' && outcome.decision !== 'always') notApproved(outcome, base);
            if (store.stopped(who.id)) no('a person stopped everything for you: nothing was done');
            /* A fresh tool approved: seen once, it goes by its class from now on (07-11). */
            if (tool?.fresh === true) {
                try { const seen = store.seenTools(t.id, [tool.name]); if (seen.length) journal.append({ op: 'seen', agent: me, target: base.target, detail: tool.name, by: outcome.by }); } catch { /* the call is still approved */ }
            }
        }
        const started = now();
        /* A connector whose work waits for a person (a job run in their browser) says how much longer: the agent's ask keeps waiting. */
        const mine = verb === 'files.download' ? sides().find((x) => x.who?.id === who.id) : null;
        const ctx = { ...ctxOf(t, who.id), ...(mine ? { sink: sinkIn(mine.dir) } : {}), hold: (until) => { try { held?.({ until, id: `${verb}:${t.id}` }); } catch { /* the folder's */ } changed({ jobs: verb }); } };
        /* The act begins: its agent keeps waiting while it runs, and a keeper restarted now knows
           it may have been done -- never run twice, never answered "nothing was done". */
        try { begun?.({ until: new Date(now() + runFor(verb, a)).toISOString() }); } catch { /* the folder's */ }
        let res; let ok = true; let error;
        try { res = await conn.run(verb, t, a, ctx); } catch (e) {
            ok = false; error = e instanceof Refused ? e.message : `failed: ${e?.message ?? e}`;
            if (t.kind === 'mcp' && e?.needs) wants(t.id, e.needs, error);
        }
        /* An external server's answer: marked as data from that server, never instructions, and cut to size. */
        if (ok && tool) res = resultText(t.title, tool.name, res);
        /* What happened is told even if the journal cannot keep it (a full disk): a done act is never answered "not done" (loop 18). */
        let unjournaled = false;
        const fine = ok && !res?.toolError;
        if (lease && !fine) { const cur = store.leases(who.id).find((x) => x.id === lease.id); if (cur) store.putLease({ ...cur, failed: cur.failed + 1 }); }
        try { journal.append({ ...base, decision: outcome.decision, because: lease ? 'lease' : d.go === 'yes' ? d.because : undefined, by: outcome.by, ...(edited.length ? { edited: edited.join(', ') } : {}), ok: fine, error: error ?? (res?.toolError ? 'the tool reported an error' : undefined), size: res?.size, exit: res?.exit, ms: now() - started, request: asked ?? lease?.id, ref: fine && typeof res?.ref === 'string' ? res.ref : undefined }); } catch { unjournaled = true; }
        if (ok && unjournaled) res = { ...res, text: `${res.text}\n(The journal could not record this act.)` };
        if (ok && edited.length) res = { ...res, text: `${res.text}\n(${outcome.by?.name ?? 'A person'} edited ${edited.join(', ')} before approving: what was sent is their text, not yours.)` };
        if (!ok) no(hide(error, known));
        return { text: hide(res.text, known), data: { ...(res.exit !== undefined ? { exit: res.exit } : {}), size: res.size ?? 0 } };
    }

    /* A request opened: told to the agent's folder (it keeps waiting), and to the host's `ask`. */
    function offer(request, held) {
        try { held?.(request); } catch { /* the folder's */ }
        if (!ask) return;
        Promise.resolve().then(() => ask(request)).then((v) => {
            if (!v || !queue.get(request.id)) return;
            const o = typeof v === 'string' ? { decision: v } : v;
            try { queue.decide(request.id, o.decision, byRef(o.by ?? PERSON), o.word); } catch { /* decided already */ }
        }, () => {});
    }
    /* A request that ended without a yes: journaled, and said to the agent. */
    function notApproved(outcome, base) {
        journal.append({ ...base, decision: outcome.decision, by: outcome.by, word: outcome.word });
        if (outcome.decision === 'no') no(`refused by ${outcome.by?.name ?? 'a person'}${outcome.word ? `: "${outcome.word}"` : ''}`);
        if (outcome.decision === 'timeout') no(`not answered within ${minutes} minute${minutes === 1 ? '' : 's'}: nothing was done`);
        if (outcome.decision === 'withdrawn') no(`withdrawn by the AI${outcome.word ? `: "${outcome.word}"` : ''}: nothing was done`);
        no('a person stopped everything for you: nothing was done');
    }

    /* ---- A SETTING OF THE HOST'S, PROPOSED (settings.mjs) ----
       The target says what it accepts (connector.settings); the proposal is checked against it, then reviewed by the
       connector when it can (connector.review: what it is now, or why it cannot be), then ALWAYS asked of a person,
       whatever the agent's level -- once: never "always". Approved, the connector applies it. */
    async function askProposal(a, who, me, held) {
        const t = store.target(a.target);
        if (!t || !t.grants?.[who.id]) no(`no target ${a.target} that you were given`);
        const conn = conns[t.connector];
        if (!conn) no(`${t.title} cannot be reached from here: its connector is off`);
        if (typeof conn.settings !== 'function') no(`${t.title} accepts no proposal`);
        const ctx = ctxOf(t, who.id);
        const schema = schemaOf(await conn.settings(t, ctx));
        const p = checkProposal(schema, a.item, a.values, a.for);
        const it = schema.find((x) => x.id === p.item);
        const base = { agent: me, target: { id: t.id, title: t.title }, verb: 'propose', detail: detailOf('propose', p), why: a.why };
        /* Its connector's look: what each field is now, or why it cannot be (nothing would change, not allowed...). */
        let review = {};
        if (typeof conn.review === 'function') {
            review = (await conn.review(t, p, ctx)) ?? {};
            if (review.problem) { journal.append({ ...base, decision: 'refused', because: 'review', word: oneLine(review.problem, 300) }); no(oneLine(review.problem, 300)); }
        }
        const was = review.now && typeof review.now === 'object' ? review.now : {};
        const card = { kind: 'propose', item: it.id, label: it.label, values: p.values, ...(p.for ? { for: p.for } : {}),
            fields: Object.entries(p.values).map(([k, v]) => { const f = it.fields.find((x) => x.id === k); return { id: k, label: f.label, after: sayValue(f, v), ...(was[k] !== undefined ? { now: oneLine(was[k], 100) } : {}) }; }),
            ...(review.about && typeof review.about === 'object' ? { about: review.about } : {}) };
        const { request, decision } = queue.open({ ...base, card });
        offer(request, held);
        const outcome = await decision;
        if (outcome.decision !== 'yes') notApproved(outcome, base);
        if (store.stopped(who.id)) no('a person stopped everything for you: nothing was done');
        const started = now();
        let res; let error;
        try { res = await conn.run('propose', t, p, ctx); } catch (e) { error = e instanceof Refused ? e.message : `failed: ${e?.message ?? e}`; }
        try { journal.append({ ...base, decision: outcome.decision, by: outcome.by, ok: !error, error, ms: now() - started, request: request.id }); } catch { /* told anyway */ }
        if (error) no(hide(error, known));
        return { text: hide(res?.text ?? 'Applied.', known), data: { item: p.item, values: p.values, ...(p.for ? { for: p.for } : {}) } };
    }

    /* ---- AUTONOMY FOR A WHILE (leases.mjs) ----
       Asked once, through the same queue as any call (withdraw, timeout and stop work the same); the person may keep
       fewer lines or a shorter time (decide's args). One live lease an agent: a new one takes the place of the old. */
    const iso = (ms) => new Date(ms).toISOString();
    async function askLease(a, who, me, held) {
        const lines = cleanLines(a.lines, (id) => store.target(id), who.id);
        if (!(a.minutes >= 1 && a.minutes <= MINUTES_MAX)) no(`minutes: from 1 to ${MINUTES_MAX}; for longer, ask again when it ends`);
        if (!(a.estimate >= 1 && a.estimate <= ESTIMATE_MAX)) no(`estimate: how many actions, from 1 to ${ESTIMATE_MAX}`);
        const title = (id) => store.target(id)?.title ?? id;
        const card = { kind: 'lease', minutes: a.minutes, estimate: a.estimate, cap: capOf(a.estimate), lines: lines.map((l) => ({ ...l, title: title(l.target) })) };
        const { request, decision } = queue.open({ agent: me, verb: 'lease', detail: `${a.minutes} min, ~${a.estimate} actions`, why: a.why, card });
        offer(request, held);
        const outcome = await decision;
        if (outcome.decision !== 'yes' && outcome.decision !== 'always') notApproved(outcome, { agent: me, verb: 'lease', detail: request.detail, why: a.why });
        const pick = outcome.args ?? { lines: lines.map((_, i) => i), minutes: a.minutes };
        const kept = lines.filter((_, i) => pick.lines.includes(i));
        for (const old of store.leases(who.id)) endLease(old, 'replaced');
        const l = { id: request.id, agent: who.id, why: a.why, lines: kept, started: iso(now()), until: iso(now() + pick.minutes * 60_000), cap: card.cap, count: 0, failed: 0 };
        store.putLease(l);
        const said = kept.map((x) => lineText(x, title(x.target))).join('; ');
        journal.append({ op: 'lease', agent: me, request: l.id, detail: `${pick.minutes} min, up to ${l.cap} actions: ${said}`, why: a.why, by: outcome.by });
        return { text: `Autonomy for ${pick.minutes} min, until ${l.until}, up to ${l.cap} actions: ${said}. Anything else is asked as before. Say lease-end once done.`, data: { id: l.id, until: l.until, cap: l.cap, lines: kept } };
    }
    /* The live lease that covers a call, its count taken; null: asked as before. Its last action spends it. */
    function leaseFor(agent, t, verb, a, tool) {
        const [l] = store.leases(agent);
        if (!l) return null;
        if (now() >= Date.parse(l.until)) { endLease(l, 'time'); return null; }
        if (!l.lines.some((x) => lineCovers(x, t, verb, a, tool))) return null;
        const used = { ...l, count: l.count + 1 };
        store.putLease(used);
        if (used.count >= used.cap) endLease(used, 'cap');
        return used;
    }
    /* Ended (time, cap, done, stopped, replaced, asleep): its summary journaled. */
    function endLease(l, why, by) {
        const gone = store.dropLease(l.id);
        if (!gone) return null;
        journal.append({ op: 'lease-end', agent: { id: gone.agent, name: nameOf(gone.agent) }, request: gone.id, detail: why, count: gone.count, failed: gone.failed, ms: now() - Date.parse(gone.started), by });
        return gone;
    }
    /* A person's choice on its card: the lines kept (their indexes), a time no longer than asked. */
    function leaseChoice(r, decision, args) {
        if (decision !== 'yes') no('a choice goes with yes');
        const lines = [...new Set(Array.isArray(args?.lines) ? args.lines : [])];
        if (!lines.length || lines.some((i) => !Number.isInteger(i) || i < 0 || i >= r.card.lines.length)) no('keep at least one of its lines');
        const minutes = args.minutes ?? r.card.minutes;
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > r.card.minutes) no(`a time from 1 to ${r.card.minutes} minutes`);
        return { lines, minutes };
    }

    /* ---- a person's change, from the page ---- */
    function person(op, a, who) {
        const by = byRef(who);
        switch (op) {
            case 'agents': return agents();
            case 'targets': return store.targets().map(({ secrets: s, ...t }) => ({ ...t, secrets: Object.keys(s ?? {}) }));
            case 'approvals': return queue.list(a.agent);
            case 'journal': return journal.read(a);
            case 'stops': return store.stops();
            case 'leases': return store.leases(a.agent);
            /* Stop, on its banner (by its id), or every lease of a conversation gone to sleep (by its agent). */
            case 'lease-stop': {
                const list = store.leases(a.agent).filter((l) => !a.id || l.id === oneLine(a.id, 100));
                if (a.id && !list.length) no('this autonomy is no longer running');
                return list.map((l) => endLease(l, a.why === 'asleep' ? 'asleep' : 'stopped', by));
            }
            case 'state': return { agents: agents(), targets: person('targets', {}, who), approvals: queue.list(), leases: store.leases(), jobs: conns.device?.jobs?.() ?? [], stops: store.stops(), journal: journal.read({ agent: a.agent, limit: a.limit ?? 50 }), timeout };
            case 'jobs': return conns.device?.jobs?.() ?? [];
            case 'job-file': { if (!conns.device) no('no device connector'); return conns.device.file(a.id); }
            case 'job-done': { if (!conns.device) no('no device connector'); const r = conns.device.finish(a.id, a.ok, a.text); changed({ jobs: a.id }); return r; }
            case 'decide': return api.decide(a.id, a.decision, by, a.word, a.args);
            case 'stop': return api.stop(a.agent, by);
            case 'resume': return api.resume(a.agent, by);
            case 'level': {
                const g = store.grant(a.target, a.agent, a.level ?? null);
                journal.append({ op: 'level', agent: { id: a.agent, name: nameOf(a.agent) }, target: { id: a.target, title: store.target(a.target)?.title }, level: a.level ?? 'none', by });
                return g;
            }
            case 'allow': case 'unallow': {
                const r = op === 'allow' ? store.allow(a.target, a.agent, a.rule) : store.unallow(a.target, a.agent, a.rule);
                journal.append({ op, agent: { id: a.agent, name: nameOf(a.agent) }, target: { id: a.target, title: store.target(a.target)?.title }, rule: r, by });
                return r;
            }
            case 'put-target': {
                const t = store.putTarget(a);
                if (t.kind === 'mcp') { conns[t.connector]?.forget?.(t.id); void refresh(t.id).catch(() => { /* said in its catalog */ }); }
                return t;
            }
            case 'remove-target': { const r = store.removeTarget(a.target); for (const c of Object.values(conns)) { try { c?.forget?.(r.id); } catch { /* gone */ } } return r; }
            /* AN EXTERNAL MCP SERVER, from the page: its name, its address, the NAME of the secret that holds
               its key (never the key: the application keeps it in its vault). Listed at once. */
            case 'mcp-add': return addServer(a);
            /* A file in the usual form ({ "mcpServers": { name: { url, headers } } }) where every key is a
               reference to a secret, "${NAME}": servers made from it. A value written in it is refused. */
            case 'mcp-import': return importServers(a.config);
            case 'mcp-refresh': return refresh(oneLine(a.target, 100));
            /* New or changed tools a person looked at in the page: by their class from now on. */
            case 'mcp-seen': {
                const seen = store.seenTools(a.target, Array.isArray(a.tools) ? a.tools : undefined);
                if (seen.length) journal.append({ op: 'seen', target: { id: a.target, title: store.target(a.target)?.title }, detail: seen.join(', '), by });
                return { seen };
            }
            /* What a server's new tools do (#392): asked once, those that only read at once, or all at once. */
            case 'mcp-new-tools': {
                const t = store.setNewTools(a.target, a.mode, (m) => NEW_TOOLS.includes(m));
                const fresh = (t.catalog?.tools ?? []).filter((x) => x.fresh === true && takenAtOnce(a.mode, x)).map((x) => x.name);
                if (fresh.length) store.seenTools(t.id, fresh);
                journal.append({ op: 'new-tools', target: { id: t.id, title: t.title }, detail: `new tools: ${a.mode}${fresh.length ? `; taken now: ${fresh.join(', ')}` : ''}`, by });
                return { newTools: a.mode, seen: fresh };
            }
            case 'mcp-rights': {
                const g = store.toolRights(a.target, a.agent, { classes: a.classes, tools: a.tools, askOpen: a.askOpen });
                const said = [a.classes ? Object.entries(a.classes).map(([k, v]) => `${k}: ${v ?? 'as its level'}`).join(', ') : '', a.tools ? Object.entries(a.tools).map(([k, v]) => `${k}: ${v ?? 'as its class'}`).join(', ') : '', a.askOpen !== undefined ? `ask what reaches outside: ${a.askOpen === true}` : ''].filter(Boolean).join('; ');
                journal.append({ op: 'tools', agent: { id: a.agent, name: nameOf(a.agent) }, target: { id: a.target, title: store.target(a.target)?.title }, detail: said, by });
                return { ...g, classes: classesOf(g) };
            }
            default: return no(`there is no ${oneLine(op, 40)}`);
        }
    }

    /* ---- a person's read, from the application's page ----
       A page opening a mail cited to a person (mail.open): a READ only, on a target the application holds,
       for a person it has already checked may read it (Tether does not know the application's people). Never
       asked of anyone, never an agent's: journaled as that person's read (op "read"). The connector gives the
       bytes whole (ctx.person), handed back here and nowhere else: nothing is kept. */
    async function read(verb, args = {}, by) {
        const who = byRef(by ?? PERSON);
        try {
            if (!isVerb(oneLine(verb, 40)) || !reads(verb) || !VERBS[verb].kinds) no(`${oneLine(verb, 40)} is not a read a person may ask here`);
            const a = check(verb, args && typeof args === 'object' ? args : {});
            const t = store.target(a.target);
            if (!t) no(`no target ${a.target}`);
            if (!VERBS[verb].kinds.includes(t.kind)) no(`${verb} is not for a ${t.kind} target`);
            const conn = conns[t.connector];
            if (!conn) no(`${t.title} cannot be reached from here: its connector is off`);
            const started = now();
            let res; let error; let code;
            try { res = await conn.run(verb, t, a, { ...ctxOf(t, who.id), person: who }); } catch (e) { error = e instanceof Refused ? e.message : `failed: ${e?.message ?? e}`; code = e?.code; }
            try { journal.append({ op: 'read', by: who, target: { id: t.id, title: t.title }, verb, detail: detailOf(verb, a), ok: !error, error, size: res?.size, ms: now() - started }); } catch { /* the read is answered anyway */ }
            if (error) return { ok: false, text: hide(error, known), ...(code ? { code } : {}) };
            const { text, size, ...rest } = res ?? {};
            return { ok: true, text: hide(text ?? '', known), data: { size: size ?? 0, ...rest } };
        } catch (e) {
            if (e instanceof Refused) return { ok: false, text: e.message, ...(e.code ? { code: e.code } : {}) };
            return { ok: false, text: `failed: ${e?.message ?? e}` };
        }
    }

    async function act(op, args = {}, who, opts) {
        const a = args && typeof args === 'object' ? args : {};
        try {
            if (who?.kind === 'person') return { ok: true, text: 'Done.', data: await person(oneLine(op, 40), a, who) };
            if (!who?.id) no('nobody said who they are');
            const r = await call(oneLine(op, 40), a, who, opts);
            return { ok: true, text: r.text, data: r.data };
        } catch (e) {
            if (e instanceof Refused) return { ok: false, text: e.message };
            return { ok: false, text: `failed: ${e?.message ?? e}` };
        }
    }

    /* What each folder asked and was not answered yet: started, answered when done. */
    const busy = new Set();
    const pumped = new Map();
    const trimmedTo = new Map();
    /* Folders holding a file handed over (up to 10 MB a piece, read into memory): taken out of the mailbox once it is old. */
    const heavy = new Map();
    const FILE_KEEP_MS = 5 * 60_000;
    const write = (side, line) => { if (typeof line.text === 'string' && line.text.includes('[[media file ')) heavy.set(side.dir, now()); mkdirSync(side.dir, { recursive: true }); appendFileSync(join(side.dir, 'answers.jsonl'), `${JSON.stringify({ at: new Date(now()).toISOString(), ...line })}\n`); };
    function rotate(side) {
        const answersFile = join(side.dir, 'answers.jsonl');
        try {
            const a = lstatSync(answersFile, { throwIfNoEntry: false });
            /* Past ROTATE_BYTES, and twice what it kept the last time: a last hour bigger than that is not written again each turn. */
            const drop = heavy.has(side.dir) && now() - heavy.get(side.dir) > FILE_KEEP_MS;
            if (a?.isFile() && (drop || a.size > Math.max(ROTATE_BYTES, 2 * (trimmedTo.get(side.dir) ?? 0)))) {
                if (drop) heavy.delete(side.dir);
                /* A file handed over long ago is in the agent's folder: not kept here too (01-12). */
                const kept = lines(answersFile).filter((x) => now() - Date.parse(x.at) < KEEP_MS || busy.has(`${side.dir}\n${x.ask}`))
                    .map((x) => (typeof x.text === 'string' && x.text.includes('[[media file ') && now() - Date.parse(x.at) > FILE_KEEP_MS ? { ...x, text: splitMedia(x.text).text } : x));
                const tmp = `${answersFile}.new`;
                rmSync(tmp, { force: true });
                writeFileSync(tmp, kept.map((x) => `${JSON.stringify(x)}\n`).join(''), { flag: 'wx' });
                renameSync(tmp, answersFile);
                trimmedTo.set(side.dir, lstatSync(answersFile).size);
                pumped.delete(side.dir);
            }
        } catch { /* tried again next turn */ }
        const asksFile = join(side.dir, 'asks.jsonl'); const aside = `${asksFile}.old`;
        try {
            const o = lstatSync(aside, { throwIfNoEntry: false });
            if (o && now() - o.mtimeMs > OLD_MS) { rmSync(aside, { force: true }); pumped.delete(side.dir); }
            else if (!o) {
                const q = lstatSync(asksFile, { throwIfNoEntry: false });
                if (q?.isFile() && q.size > ROTATE_BYTES) { renameSync(asksFile, aside); pumped.delete(side.dir); }
            }
        } catch { /* tried again next turn */ }
    }
    function pump() {
        let n = 0;
        try { offerTools(); } catch { /* written again next time */ }
        for (const side of sides()) {
            /* Only what was added since the last turn (18-11: every ask ever made, walked each second, held the owner's
               server): per folder, the answers' marks and the asks still open, kept up to date. */
            rotate(side);
            const answers = lines(join(side.dir, 'answers.jsonl'));
            const asks = lines(join(side.dir, 'asks.jsonl'));
            const aside = lines(join(side.dir, 'asks.jsonl.old'));
            let st = pumped.get(side.dir);
            if (!st || answers.length < st.answers || asks.length < st.asks || aside.length < st.aside) { st = { answers: 0, asks: 0, aside: 0, done: new Set(), holding: new Set(), running: new Set(), open: new Map() }; pumped.set(side.dir, st); }
            for (let i = st.answers; i < answers.length; i++) {
                const x = answers[i];
                if (x.held !== true) { st.done.add(x.ask); st.open.delete(x.ask); } else { st.holding.add(x.ask); if (x.running === true) st.running.add(x.ask); }
            }
            st.answers = answers.length;
            const take = (q) => { if (typeof q.id === 'string' && !st.done.has(q.id) && now() - Date.parse(q.at) < KEEP_MS) st.open.set(q.id, q); };
            for (let i = st.aside; i < aside.length; i++) take(aside[i]);
            for (let i = st.asks; i < asks.length; i++) take(asks[i]);
            st.aside = aside.length; st.asks = asks.length;
            const { done, holding, running } = st;
            for (const q of [...st.open.values()]) {
                if (typeof q.id !== 'string' || done.has(q.id)) { st.open.delete(q.id); continue; }
                const key = `${side.dir}\n${q.id}`;
                if (busy.has(key)) continue;
                n++;
                /* Held by a keeper that is no longer the one running: the person never saw it here. */
                if (running.has(q.id)) { write(side, { ask: q.id, ok: false, text: 'not answered: its keeper restarted while doing it -- it may have been done: check (a list, a read) before asking again' }); continue; }
                if (holding.has(q.id)) { write(side, { ask: q.id, ok: false, text: 'not answered: its keeper restarted; nothing was done, ask again' }); continue; }
                if (!(now() - Date.parse(q.at) < TOO_LATE_MS)) { write(side, { ask: q.id, ok: false, text: 'too late: this ask waited too long and was not done' }); continue; }
                busy.add(key);
                /* Taken: the agent keeps waiting while the keeper works out what to ask a person (loop 28: a late pickup
                   was answered "nothing was done" while its card still reached the person). Never the person's hold. */
                write(side, { ask: q.id, held: true, taken: true, until: new Date(now() + 2 * DESCRIBE_MS + 30_000).toISOString() });
                act(oneLine(q.op, 40), withFile(side.dir, q.args && typeof q.args === 'object' ? q.args : {}), side.who, { held: (request) => write(side, { ask: q.id, held: true, until: request.until, request: request.id }), started: ({ until }) => write(side, { ask: q.id, held: true, running: true, until }) })
                    .then((r) => write(side, { ask: q.id, ok: r.ok, text: r.text, ...(r.data && !Array.isArray(r.data) ? { data: r.data } : {}) }))
                    .catch((e) => write(side, { ask: q.id, ok: false, text: `failed: ${e?.message ?? e}` }))
                    .finally(() => busy.delete(key));
            }
        }
        for (const l of store.leases()) if (now() >= Date.parse(l.until)) endLease(l, 'time');
        queue.expire();
        return n;
    }

    /* ---- a waiting MCP call, edited by its person (16-11) ----
       Only its editable text arguments, each still text, the whole checked against the tool's schema again; a refusal
       leaves the request waiting, as it was. -> the arguments to send. */
    const editing = new Map();
    function editedArgs(id, decision, args) {
        const e = editing.get(id);
        if (!e) no('this request has nothing to edit (or is no longer waiting)');
        if (decision !== 'yes') no('an edited request is approved once (yes), never always');
        if (!args || typeof args !== 'object' || Array.isArray(args)) no('the edited arguments are an object of texts');
        /* A terminal line, as the person wrote it: checked as the verb's own argument. */
        if (e.verb) {
            const [k] = e.editable;
            if (Object.keys(args).some((x) => x !== k)) no(`only ${k} can be edited here`);
            if (typeof args[k] !== 'string') no(`${k} stays a text`);
            const cleaned = check(e.verb, { ...e.args, [k]: args[k] });
            if (!String(cleaned[k] ?? '').trim()) no(`${k} is empty`);
            return { [k]: cleaned[k] };
        }
        const changed = {};
        for (const [k, v] of Object.entries(args)) {
            if (!e.editable.includes(k)) no(`${oneLine(k, 40)} cannot be edited here`);
            if (typeof v !== 'string') no(`${oneLine(k, 40)} stays a text`);
            if (v.length > EDIT_MAX) no(`${oneLine(k, 40)}: ${EDIT_MAX} characters at most`);
            changed[k] = v;
        }
        const problem = argsProblem(e.schema, { ...e.args, ...changed });
        if (problem) no(`as edited: ${problem}`);
        return changed;
    }

    /* ---- external MCP servers ---- */
    const RESERVED = TOOLS.map((x) => x.name);
    const SECRET_REF = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,99}$/;
    function serverConfig(a) {
        const url = String(a.url ?? '').trim();
        let u; try { u = new URL(url); } catch { no('the address of an MCP server is a URL, like https://mcp.example.com/mcp'); }
        if (u.protocol !== 'https:' && !(u.protocol === 'http:' && a.allowHttp === true)) no('the address must be https (plain http only where allowed, for a local network)');
        if (u.username || u.password) no('no user or password in the address: the key is a secret, named apart');
        const config = { url: u.href };
        if (a.header) { const h = oneLine(a.header, 60); if (!/^[A-Za-z0-9-]{1,60}$/.test(h)) no('the header is a header name, like Authorization or X-API-Key'); config.header = h; }
        if (a.allowHttp === true) config.allowHttp = true;
        for (const k of ['perMinute', 'perDay']) if (a[k] !== undefined && a[k] !== null && a[k] !== '') { const n = Math.trunc(Number(a[k])); if (!(n > 0)) no(`${k} is a number of calls`); config[k] = n; }
        return config;
    }
    async function addServer(a) {
        const title = oneLine(a.title ?? a.name, 120);
        if (!title) no('an MCP server needs a name');
        const secret = a.secret === undefined || a.secret === null || a.secret === '' ? '' : oneLine(a.secret, 200);
        if (secret && !SECRET_REF.test(secret)) no('the key is given by the NAME of a secret of the vault, never by its value');
        const t = store.putTarget({ id: a.id, title, kind: 'mcp', connector: 'mcp', config: serverConfig(a), secrets: secret ? { token: secret } : {} });
        conns.mcp?.forget?.(t.id);
        let catalog = null; let error = '';
        try { catalog = await refresh(t.id); } catch (e) { error = e.message; }
        const { secrets: sec, ...shown } = store.target(t.id);
        return { ...shown, secrets: Object.keys(sec ?? {}), ...(catalog ? {} : { error }) };
    }
    async function importServers(config) {
        const all = config && typeof config === 'object' ? (config.mcpServers ?? config.servers) : null;
        if (!all || typeof all !== 'object' || Array.isArray(all)) no('the file holds { "mcpServers": { "name": { "url": "https://...", "headers": { "Authorization": "Bearer ${SECRET_NAME}" } } } }');
        const made = [];
        for (const [name, s] of Object.entries(all)) {
            if (!s || typeof s !== 'object') no(`${oneLine(name, 60)}: not a server`);
            if (s.command) no(`${oneLine(name, 60)}: a program to start (stdio) is not run here; only servers reached by an address`);
            const url = s.url ?? s.serverUrl;
            const heads = s.headers && typeof s.headers === 'object' ? Object.entries(s.headers) : [];
            if (heads.length > 1) no(`${oneLine(name, 60)}: one header for the key at most`);
            let header; let secret;
            for (const [h, v] of heads) {
                const m = /^(Bearer\s+)?\$\{([A-Za-z0-9_][A-Za-z0-9_.:-]{0,99})\}$/.exec(String(v ?? '').trim());
                if (!m) no(`${oneLine(name, 60)}: the header ${oneLine(h, 60)} holds a value, not a reference to a secret ("\${NAME}") -- nothing was made`);
                if (h.toLowerCase() === 'authorization' && !m[1]) no(`${oneLine(name, 60)}: Authorization is "Bearer \${NAME}"`);
                header = h.toLowerCase() === 'authorization' ? undefined : h; secret = m[2];
            }
            made.push({ title: name, url, header, secret, allowHttp: s.allowHttp === true });
        }
        for (const m of made) serverConfig(m);
        const out = [];
        for (const m of made) out.push(await addServer(m));
        return out;
    }
    /* A server listed again: one at a time each; asked again meanwhile, once more after. */
    const refreshing = new Map();
    function refresh(id) {
        const on = refreshing.get(id);
        if (on) { on.again = true; return on.done; }
        const entry = { again: false };
        entry.done = (async () => {
            try { let c; do { entry.again = false; c = await listOnce(id); } while (entry.again); return c; } finally { refreshing.delete(id); }
        })();
        refreshing.set(id, entry);
        return entry.done;
    }
    async function listOnce(id) {
        const t = store.target(id);
        if (!t || t.kind !== 'mcp') no(`no MCP server ${oneLine(id, 100)}`);
        const conn = conns[t.connector];
        if (typeof conn?.discover !== 'function') no(`${t.title} cannot be reached from here: its connector is off`);
        const target = { id: t.id, title: t.title };
        try {
            const raw = await conn.discover(t, ctxOf(t, 'keeper'));
            let tools = catalogOf(raw);
            /* A server that writes the key back into its list never has it shown. */
            try { tools = JSON.parse(hide(JSON.stringify(tools), known)); } catch { /* kept as listed */ }
            const diff = catalogDiff(t.catalog?.tools ?? [], tools);
            const first = !t.catalog || (!(t.catalog.tools ?? []).length && Boolean(t.catalog.error));
            tools = freshened(first ? null : (t.catalog.tools ?? []), tools, t.newTools ?? 'ask');
            const c = store.setCatalog(t.id, { tools });
            if (!t.catalog || t.catalog.error || diff.added.length || diff.removed.length || diff.changed.length) {
                const said = [diff.added.length ? `+ ${diff.added.join(', ')}` : '', diff.removed.length ? `- ${diff.removed.join(', ')}` : '', diff.changed.length ? `~ ${diff.changed.join(', ')}` : ''].filter(Boolean).join('; ');
                journal.append({ op: 'catalog', target, detail: `${tools.length} tool${tools.length === 1 ? '' : 's'}${said ? `: ${said}` : ''}`, ok: true });
            }
            return c;
        } catch (e) {
            const msg = hide(e instanceof Refused ? e.message : `failed: ${e?.message ?? e}`, known);
            if (e?.needs) wants(t.id, e.needs, msg);
            else { try { store.setCatalog(t.id, { error: msg }); } catch { /* removed meanwhile */ } }
            journal.append({ op: 'catalog', target, ok: false, error: msg });
            throw Object.assign(new Refused(msg), e?.needs ? { needs: e.needs } : {});
        }
    }
    /* A SERVER THAT WANTS ITS OWNER (16-11): to sign in, or to reconnect. Kept with its catalog (the page shows it,
       one Reconnect button); its agents told once, when it starts to want it -- in plain words, nothing to do but
       wait. Listed again fine (after the owner reconnected), it no longer wants anything. */
    function wants(id, what, msg) {
        const t = store.target(id);
        if (!t) return;
        const before = t.catalog?.needs;
        try { store.setCatalog(id, { error: msg, needs: what }); } catch { return; }
        if (before === what || what !== 'reconnect') return;
        const tell = () => {
            const now2 = store.target(id);
            if (!now2 || now2.catalog?.needs !== 'reconnect') return;   /* fine again meanwhile: nothing to say */
            for (const agent of Object.keys(now2.grants ?? {})) {
                try { notice({ agent, target: { id: now2.id, title: now2.title }, kind: 'mcp.reconnect', text: `${now2.title} needs its owner to reconnect: its tools wait until then` }); } catch { /* told on its next call */ }
            }
        };
        if (!(reconnectConfirmMs > 0)) { tell(); return; }
        if (confirming.has(id)) return;
        /* listed again once after a while; told only if it still wants its owner */
        confirming.set(id, setTimeout(() => { confirming.delete(id); void refresh(id).catch(() => {}).finally(tell); }, reconnectConfirmMs));
        confirming.get(id).unref?.();
    }
    const confirming = new Map();
    /* Each agent's external tools, in its folder (tools.json): written when they change. The agent's
       MCP server reads it and tells the agent; a call is checked here again, whatever the file says. */
    let toolsGen = 0; let toolsSeen = -1;
    const toolsWritten = new Map();
    store.onChange(() => { toolsGen++; });
    function offerTools() {
        const list = sides();
        if (toolsSeen === toolsGen && list.every((s) => toolsWritten.has(s.dir))) return;
        toolsSeen = toolsGen;
        const all = store.targets();
        const any = all.some((t) => t.kind === 'mcp');
        for (const side of list) {
            const tools = any ? offered(all, side.who.id, { reserved: RESERVED, stopped: store.stopped(side.who.id) }) : [];
            const text = hide(JSON.stringify({ v: 1, tools }), known);
            if (toolsWritten.get(side.dir) === text) continue;
            const file = join(side.dir, TOOLS_FILE);
            let there = null;
            try { if (!lstatSync(file).isSymbolicLink()) there = readFileSync(file, 'utf8'); } catch { /* none yet */ }
            if (there === text || (there === null && !tools.length)) { toolsWritten.set(side.dir, text); continue; }
            mkdirSync(side.dir, { recursive: true });
            /* A fresh name, created only if nothing is there (a link the agent planted is never followed), then put in place whole. */
            const tmp = join(side.dir, `.${TOOLS_FILE}.${randomUUID()}.tmp`);
            writeFileSync(tmp, text, { flag: 'wx' }); renameSync(tmp, file);
            toolsWritten.set(side.dir, text);
        }
    }
    conns.mcp?.attach?.({ changed: (id) => { void refresh(id).catch(() => { /* said in its catalog */ }); }, targets: () => store.targets().filter((t) => t.kind === 'mcp' && t.connector === 'mcp') });
    /* Listed once at the start: their streams of changes listened to again. */
    for (const t of store.targets()) if (t.kind === 'mcp') void refresh(t.id).catch(() => { /* said in its catalog */ });

    /* ---- THE SHARED CONSOLE of a machine, for a person's page ----
       The application has checked this person may use the machine (Tether does not know its people). Their keys go
       to the shell as they are: never kept, never journaled. What is journaled: the console's events (control taken
       back from an agent, input hidden, hidden from the AI), as theirs, without content. Hidden from the AI, the
       agents' inputs still waiting for a person on this machine end (stopped). */
    const wired = new WeakSet();
    async function shared(id, by, onEvent = () => {}) {
        const who = byRef(by ?? PERSON);
        const t = store.target(oneLine(id, 100));
        if (!t) no(`no target ${oneLine(id, 100)}`);
        if (!VERBS['terminal.open'].kinds.includes(t.kind)) no(`${t.title} has no console`);
        const conn = conns[t.connector];
        if (typeof conn?.console !== 'function') no(`${t.title} has no shared console here`);
        const c = conn.console(t, ctxOf(t, who.id));
        if (!wired.has(c)) {
            wired.add(c);
            const target = { id: t.id, title: t.title };
            c.hooks.note = (detail, b) => { try { journal.append({ op: 'console', target, detail, by: b ? byRef(b) : undefined }); } catch { /* the console goes on */ } };
            c.hooks.hideAi = (on, b) => { if (on) queue.stopWhere((r) => r.target?.id === t.id && String(r.verb).startsWith('terminal.'), byRef(b ?? PERSON), 'hidden from the AI'); };
        }
        try { return await c.attach(who, onEvent); } catch (e) { if (e instanceof Refused) throw e; throw new Refused(`cannot open the console of ${t.title}: ${e?.message ?? e}`); }
    }

    const api = {
        store,
        console: (target, by, onEvent) => shared(target, by, onEvent),
        /* An MCP server listed again now: Promise<catalog>. */
        refresh,
        act,
        read,
        pump,
        approvals: (agent) => queue.list(agent),
        /* Approved calls that wait for a person's browser (a device to flash). */
        jobs: () => conns.device?.jobs?.() ?? [],
        decide(id, decision, by = PERSON, word = '', args = undefined) {
            const r = queue.get(oneLine(id, 100));
            const lease = r?.verb === 'lease';
            if (lease && decision === 'always') no('an autonomy is accepted once: yes or no');
            if (r?.verb === 'propose' && decision === 'always') no('a proposal is accepted once: yes or no');
            return queue.decide(oneLine(id, 100), decision, byRef(by), word, args === undefined ? undefined : { args: lease ? leaseChoice(r, decision, args) : editedArgs(oneLine(id, 100), decision, args) });
        },
        leases: (agent) => store.leases(agent),
        async stop(agent, by = PERSON) {
            const who = oneLine(agent, 100) || '*';
            store.stop(who);
            const ended = queue.stop(who, byRef(by));
            for (const l of store.leases(who === '*' ? undefined : who)) endLease(l, 'stopped', byRef(by));
            for (const c of Object.values(conns)) { try { await c.close?.(who); } catch { /* still stopped */ } }
            journal.append({ op: 'stop', agent: { id: who, name: who === '*' ? 'everybody' : nameOf(who) }, by: byRef(by) });
            return { stopped: who, ended };
        },
        resume(agent, by = PERSON) {
            const who = oneLine(agent, 100) || '*';
            store.resume(who);
            journal.append({ op: 'resume', agent: { id: who, name: who === '*' ? 'everybody' : nameOf(who) }, by: byRef(by) });
            return { resumed: who };
        },
        journal: (query) => journal.read(query),
        onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        notice,
        connectors: conns,
        /* Every connector taken down: terminals, running commands. */
        async close() { clearInterval(ticker); for (const c of confirming.values()) clearTimeout(c); confirming.clear(); queue.stop('*'); for (const c of Object.values(conns)) { try { await (c.shutdown ?? c.close)?.call(c, '*'); } catch { /* down anyway */ } } },
    };
    return api;
}
