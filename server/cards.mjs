/* WHAT A WAITING CALL IS, AS FACTS A PAGE CAN SHOW. A person approves an act from a
 * card -- who, when, where, what -- not from a verb name: so each request carries
 * `card`, plain fields taken from the call's arguments (never a file's bytes, a body
 * kept short), and, where the connector can tell, what the act is about (the mail
 * answered, the invitation). The page words it in its own language.
 *
 *   { kind: 'mail' | 'calendar' | 'contacts' | 'terminal' | 'files' | 'browser' | 'screen' | 'device' | 'mcp' | 'other',
 *     action: 'send' | 'reply' | 'forward' | 'create' | 'respond' | ...,  ...fields }
 */
/* A mail's text is approved as it will leave: whole, up to a long mail's size (06-11: cut at 600, a person could not read the end). */
const BODY_MAX = 600;
const MAIL_BODY_MAX = 20000;
const list = (v) => String(v ?? '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
const short = (v, n = BODY_MAX) => { const s = String(v ?? '').replace(/\r\n?/g, '\n').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const kb = (b64) => Math.max(1, Math.round((String(b64 ?? '').replace(/\s+/g, '').length * 3 / 4) / 1024));
const filesOf = (a) => (Array.isArray(a.attachments) ? a.attachments.map((f) => ({ name: String(f?.name || 'attachment'), kb: kb(f?.bytes) }))
    : a.attach ? [{ name: String(a.attachName || 'attachment'), kb: kb(a.attach) }] : []);
const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));

/* An external tool's arguments as a person reads them: each name and its value, plainly (a text as it
   is, anything else as JSON), each bounded; never more than 40. */
const ARG_MAX = 2000;
const argsOf = (args) => Object.entries(args && typeof args === 'object' && !Array.isArray(args) ? args : {}).slice(0, 40)
    .map(([name, v]) => ({ name: String(name).slice(0, 100), value: short(typeof v === 'string' ? v : (JSON.stringify(v, null, 2) ?? ''), ARG_MAX) }));

/* `tool`: for an MCP server's call, the tool as its catalog has it ({ name, title, class, open }). */
import { talkShows } from './verbs.mjs';

export function cardOf(verb, a = {}, target = {}, tool = null) {
    const [area, act] = String(verb).split('.');
    const self = String(target?.config?.user ?? '').trim().toLowerCase() || undefined;
    switch (area) {
        case 'mail': {
            const base = { kind: 'mail', action: act, self };
            if (act === 'send' || act === 'reply' || act === 'forward') {
                return drop({ ...base, to: list(a.to), cc: list(a.cc), bcc: list(a.bcc), subject: a.subject, body: short(a.body, MAIL_BODY_MAX), files: filesOf(a),
                    all: a.all === true || undefined, keep: a.keep, draft: a.draft === true || undefined, at: a.at, uid: a.uid });
            }
            return drop({ ...base, uid: a.uid, mailbox: a.mailbox, from: a.from, flag: a.flag, text: a.text });
        }
        case 'calendar': {
            const base = { kind: 'calendar', action: act, self };
            if (act === 'create' || act === 'update') {
                /* Microsoft adds a Teams meeting by default once there are invitees: shown before it is approved (loop 28). */
                const teams = a.online === undefined && act === 'create' && target?.config?.provider === 'microsoft' && list(a.with).length ? 'teams (by default)' : a.online;
                /* A field emptied is a change a person must see (loop 32): named, since an empty value leaves no trace. */
                const cleared = act === 'update' ? ['title', 'where', 'notes', 'with'].filter((k) => a[k] !== undefined && !String(a[k]).trim()).concat(Array.isArray(a.categories) && !a.categories.length ? ['categories'] : []) : [];
                return drop({ ...base, cleared, id: a.id, title: a.title, start: a.start, end: a.end, where: a.where, with: list(a.with), online: teams,
                    notes: a.notes === undefined ? undefined : short(a.notes, 300), categories: Array.isArray(a.categories) ? a.categories : undefined });
            }
            if (act === 'respond') return drop({ ...base, id: a.id, answer: a.answer, comment: a.comment });
            if (act === 'attach') return drop({ ...base, id: a.id, files: filesOf(a), share: a.share === true || undefined });
            return drop({ ...base, id: a.id, which: a.which, name: a.name, to: a.to, color: a.color, who: list(a.who) });
        }
        /* An email or a phone emptied with its type is a removal: named on the card (loop 34). */
        case 'contacts': return drop({ kind: 'contacts', action: act, id: a.id, name: a.name, email: a.email, phone: a.phone, type: a.type, photo: a.attach ? true : undefined,
            cleared: [...(a.name !== undefined && !String(a.name).trim() ? ['name'] : []), ...['email', 'phone'].filter((k) => a[k] !== undefined && !String(a[k]).trim()).map((k) => `${k}${a.type ? ` (${a.type})` : ''}`)] });
        case 'terminal': return drop({ kind: 'terminal', action: act, command: a.command, text: a.text });
        case 'files': return drop({ kind: 'files', action: act, path: a.path, from: a.from, to: a.to, bytes: a.text !== undefined ? Buffer.byteLength(String(a.text)) : undefined });
        case 'browser': return drop({ kind: 'browser', action: act, url: a.url, selector: a.selector, text: a.text, key: a.key });
        case 'voicebox': return drop({ kind: 'voicebox', action: act, level: a.level, text: a.text, version: a.version, device: a.device, url: a.url, type: a.type, kb: a.image ? kb(a.image) : undefined });
        case 'device': return drop({ kind: 'device', action: act, firmware: a.firmware, kb: a.image ? kb(a.image) : undefined, name: a.name, wifi: a.wifi === false ? false : undefined, pair: a.pair === true || undefined, app: a.app?.url, room: a.room ?? a.app?.room, seconds: a.seconds, lines: Array.isArray(a.lines) ? talkShows(a.lines) : undefined });
        case 'screen': return drop({ kind: 'screen', action: act, text: a.text, key: a.key });
        /* "The server CRM: tool delete_contact", its class (an amber edge when destructive), its arguments shown plainly. */
        case 'mcp': return drop({ kind: 'mcp', action: 'call', server: String(target?.title ?? ''), tool: String(a.tool ?? ''), title: tool?.title,
            class: tool?.class ?? 'destructive', open: tool?.open === true || undefined, fresh: tool?.fresh === true || undefined, args: argsOf(a.arguments) });
        default: return { kind: 'other', action: String(verb) };
    }
}
