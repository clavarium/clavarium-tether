/* THE WEBDAV CONNECTOR: an online folder on a server the person already runs --
 * Nextcloud, ownCloud, or any WebDAV endpoint. The keeper reaches it as an
 * ordinary WebDAV client over HTTPS; nothing is installed on the server, and the
 * agent never connects. It serves the `files.*` verbs (kind `files`): list,
 * read, search, write, move, delete.
 *
 *   target.config.url     the WebDAV collection this target is anchored at, e.g.
 *                         https://cloud.example.com/remote.php/dav/files/alice
 *   target.config.user    the user name for Basic auth (not a secret)
 *   target.config.root    optional: a sub-folder files.* may not leave ("/" by default)
 *   target.secrets.password   the NAME of the password in the host's secret store
 *                         (a Nextcloud app password / app token, or a Basic-auth password)
 *
 * THE PASSWORD NEVER TOUCHES THIS CODE'S OUTPUT. It is fetched per call from the
 * host through `ctx.secret("password")`, put only into the Authorization header,
 * and never returned to the agent, journalled or logged; the keeper also masks
 * any secret it handed out, as a second lock.
 *
 * STATELESS: this connector holds no connection and no credential between calls,
 * so close()/shutdown() have nothing to take down. A host that does not want it
 * passes `connectors: { webdav: null }`.
 *
 * `fetch` is injected for tests (`webdav({ fetch })`); it defaults to Node's own.
 */
import { posix } from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { no, Refused } from '../../server/verbs.mjs';
import { NAME } from '../../server/name.mjs';
import { normalPath } from '../../server/rights.mjs';

export const READ_MAX = 512 * 1024;
export const WRITE_MAX = 4 * 1024 * 1024; // simple PUT only; see docs
const LIST_MAX = 500;
const HITS_MAX = 100;
const WALK_MAX = 5000;

const PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?>'
    + '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getcontenttype/><d:getlastmodified/></d:prop></d:propfind>';

const isBinary = (buf) => buf.includes(0);
const decodeEntities = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/&amp;/g, '&');
/* One tag's text (namespace prefix ignored). */
const tagText = (xml, name) => { const m = new RegExp(`<(?:\\w+:)?${name}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i').exec(xml); return m ? decodeEntities(m[1].trim()) : null; };
/* Each <response> of a multistatus body: its href, whether it is a collection, its size. */
function responses(xml) {
    const out = [];
    const re = /<(?:\w+:)?response[\s>]([\s\S]*?)<\/(?:\w+:)?response>/gi;
    let m;
    while ((m = re.exec(xml))) {
        const body = m[1];
        const href = tagText(body, 'href');
        if (href === null) continue;
        const isDir = /<(?:[\w.-]+:)?collection(?:\s[^>]*)?\/?>/i.test(body);
        const len = tagText(body, 'getcontentlength');
        out.push({ href, isDir, size: len && /^\d+$/.test(len) ? Number(len) : null, type: isDir ? null : (tagText(body, 'getcontenttype') || null), modified: tagText(body, 'getlastmodified') || null });
    }
    return out;
}

export function webdav({ fetch: fetchImpl = globalThis.fetch } = {}) {
    /* ---- paths, kept inside config.root ---- */
    const baseOf = (target) => { const u = target.config?.url; if (!u) no(`${target.title} has no url set`); return String(u).replace(/\/+$/, ''); };
    /* The root as an absolute path in the base's namespace: "/", or "/a/b". */
    const rootOf = (target) => {
        const r = target.config?.root;
        if (!r) return '/';
        const p = normalPath(r.startsWith('/') || r.startsWith('~') ? r : `/${r}`);
        if (p === null || p === '~') return '/';
        return p.startsWith('~/') ? `/${p.slice(2)}` : p;
    };
    /* A path of the agent's, as an absolute path under the base, inside the root. */
    const place = (target, given) => {
        const root = rootOf(target);
        const p = normalPath(given);
        if (p === null) no('that path climbs above the folder');
        const abs = posix.normalize(p === '~' ? root : p.startsWith('~/') ? (root === '/' ? `/${p.slice(2)}` : `${root}/${p.slice(2)}`) : p);
        const inside = abs === root || (root === '/' ? abs.startsWith('/') : abs.startsWith(`${root}/`));
        if (!inside) no('that path is outside the folder');
        return abs;
    };
    /* A double bracket is never shown as it is: the text ends with the marker, which a remote name must not imitate. */
    const shown = (target, abs) => {
        const root = rootOf(target);
        const path = abs === root ? '~' : root === '/' ? `~${abs}` : abs.startsWith(`${root}/`) ? `~/${abs.slice(root.length + 1)}` : abs;
        return path.replace(/\[\[/g, '[ [');
    };
    /* An absolute path as a URL under the base (each segment encoded). */
    const urlOf = (base, abs) => base + abs.split('/').map(encodeURIComponent).join('/');
    /* A response's href back to a path in the base's namespace. */
    const basePathOf = (base) => { try { return decodeURIComponent(new URL(base).pathname).replace(/\/+$/, ''); } catch { return ''; } };
    const hrefToAbs = (base, href) => {
        let p;
        try { p = new URL(href, base).pathname; } catch { return null; }
        p = p.split('/').map((seg) => { try { return decodeURIComponent(seg); } catch { return seg; } }).join('/');
        const bp = basePathOf(base);
        if (bp && (p === bp || p.startsWith(`${bp}/`))) p = p.slice(bp.length);
        p = p.replace(/\/+$/, '');
        return p === '' ? '/' : p;
    };

    async function headers(target, ctx, extra = {}) {
        const user = target.config?.user ?? '';
        const password = await ctx.secret('password');
        return { Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`, ...extra };
    }
    async function send(target, ctx, method, abs, { extra = {}, body } = {}) {
        const base = baseOf(target);
        let res;
        try { res = await fetchImpl(urlOf(base, abs), { method, headers: await headers(target, ctx, extra), ...(body !== undefined ? { body } : {}) }); } catch (e) {
            if (e instanceof Refused) throw e;
            no(`cannot reach ${target.title}: ${e?.message ?? e}`);
        }
        if (res.status === 401 || res.status === 403) no(`${target.title}: not authorized — check its password`);
        return res;
    }
    /* PROPFIND depth N; { ok, status, items } with items in the base's namespace. */
    async function propfind(target, ctx, abs, depth) {
        const res = await send(target, ctx, 'PROPFIND', abs, { extra: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' }, body: PROPFIND_BODY });
        if (res.status === 404) return { ok: false, status: 404, items: [] };
        if (res.status !== 207 && res.status !== 200) no(`${target.title}: ${res.status} ${res.statusText || ''}`.trim());
        const base = baseOf(target);
        const items = responses(await res.text()).map((r) => ({ ...r, abs: hrefToAbs(base, r.href) })).filter((r) => r.abs !== null);
        return { ok: true, status: res.status, items };
    }

    async function readCapped(res, max, title) {
        const len = Number(res.headers.get('content-length'));
        if (Number.isFinite(len) && len > max) no(`${len} bytes: too big to read here (${max} at most). Save it with files-download (${NAME} files TARGET download PATH).`);
        const reader = res.body?.getReader?.();
        if (!reader) { const buf = Buffer.from(await res.arrayBuffer()); if (buf.length > max) no(`too big to read here (${max} at most)`); return buf; }
        const chunks = []; let total = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (total > max) { try { await reader.cancel(); } catch { /* done with it */ } no(`${title} is too big to read here (${max} bytes at most). Save it with files-download (${NAME} files TARGET download PATH).`); }
            chunks.push(Buffer.from(value));
        }
        return Buffer.concat(chunks);
    }
    /* The collections leading to a path, made if missing (MKCOL), the ones at or
       above the root left alone (they exist). Each failure is ignored: a
       collection already there answers 405, and the PUT/MOVE that follows says
       the real outcome. */
    async function mkcolp(target, ctx, abs) {
        const root = rootOf(target);
        const rootDepth = root === '/' ? 0 : root.split('/').filter(Boolean).length;
        const parts = abs.split('/').filter(Boolean);
        let cur = '';
        for (let i = 0; i < parts.length - 1; i++) {
            cur += `/${parts[i]}`;
            if (i < rootDepth) continue;
            try { await send(target, ctx, 'MKCOL', cur); } catch (e) { if (e instanceof Refused && /not authorized/.test(e.message)) throw e; /* else keep going */ }
        }
    }

    const verbs = {
        async 'files.list'(target, a, ctx) {
            const at = place(target, a.path);
            const r = await propfind(target, ctx, at, 1);
            if (!r.ok) no('no such folder');
            const self = r.items.find((x) => x.abs === at);
            if (self && !self.isDir) no('that is a file, not a folder');
            const kids = r.items.filter((x) => x.abs !== at);
            kids.sort((x, y) => (y.isDir - x.isDir) || posix.basename(x.abs).localeCompare(posix.basename(y.abs)));
            const lines = [];
            for (const d of kids.slice(0, LIST_MAX)) { const name = posix.basename(d.abs); lines.push(d.isDir ? `${name}/` : `${name}${d.size !== null ? `  ${d.size}` : ''}${d.type ? `  ${d.type}` : ''}`); }
            if (kids.length > LIST_MAX) lines.push(`... and ${kids.length - LIST_MAX} more`);
            const text = `${shown(target, at)}: ${kids.length} entr${kids.length === 1 ? 'y' : 'ies'}${lines.length ? `\n${lines.join('\n')}` : ''}`;
            /* For a person's page (a browse): the same, structured. */
            const entries = ctx.person ? kids.slice(0, LIST_MAX).map((d) => ({ name: posix.basename(d.abs), dir: d.isDir, size: d.isDir ? null : d.size, type: d.type ?? null, modified: d.modified ?? null })) : undefined;
            return { text, size: Buffer.byteLength(text), ...(entries ? { entries, path: shown(target, at), more: Math.max(0, kids.length - LIST_MAX) } : {}) };
        },
        async 'files.read'(target, a, ctx) {
            const at = place(target, a.path);
            const res = await send(target, ctx, 'GET', at);
            if (res.status === 404) no('no such file');
            if (res.status === 405 || res.status === 409) no('that is a folder: list it');
            if (!res.ok) no(`${target.title}: ${res.status} ${res.statusText || ''}`.trim());
            const buf = await readCapped(res, READ_MAX, shown(target, at));
            if (isBinary(buf)) return { text: `a binary file of ${buf.length} bytes: not shown. Save it with files-download (${NAME} files TARGET download PATH).`, size: buf.length };
            return { text: buf.toString('utf8'), size: buf.length };
        },
        async 'files.download'(target, a, ctx) {
            /* An encoded dot, slash or backslash is no name of a file: refused, never decoded (the server might). */
            if (/%(2e|2f|5c)/i.test(a.path) || /[\u0000-\u001f]/.test(a.path)) no('encoded dots or slashes are not accepted in a path');
            const at = place(target, a.path);
            if (at === rootOf(target)) no('that is a folder, not a file');
            const name = posix.basename(at);
            const base = {};
            /* Never compressed: the length said must be the length of what comes. */
            const get = async (from, ifRange = '') => {
                const res = await send(target, ctx, 'GET', at, { extra: { 'Accept-Encoding': 'identity', ...(from > 0 ? { Range: `bytes=${from}-`, ...(ifRange ? { 'If-Range': ifRange } : {}) } : base) } });
                if (res.status === 404) no('no such file');
                if (res.status === 405 || res.status === 409) no('that is a folder: list it');
                if (!res.ok) no(`${target.title}: ${res.status} ${res.statusText || ''}`.trim());
                return res;
            };
            const res = await get(0);
            const type = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
            const length = Number(res.headers.get('content-length'));
            const known = Number.isFinite(length) && res.headers.get('content-length') !== null;
            /* What says the file is the same one when the rest is asked after a cut (a changed file must never be mixed). */
            const etag = res.headers.get('etag') || '';
            const validator = etag && !etag.startsWith('W/') ? etag : (res.headers.get('last-modified') || '');
            /* A PERSON's download (the page's button): the stream itself, to hand on; nothing is kept here. */
            if (ctx.person) {
                const stream = res.body ? Readable.fromWeb(res.body) : Readable.from([]);
                return { text: `${shown(target, at)}: ${known ? length : '?'} bytes`, size: known ? length : 0, stream, name, type, length: known ? length : null };
            }
            if (!ctx.sink) { try { await res.body?.cancel(); } catch { /* done */ } no('there is no place to save a file here'); }
            const MB = (n) => `${(n / 1048576).toFixed(1)} MB`;
            const room = (need, free) => no(`not enough room here: ${MB(need)} needed, ${MB(free)} free`);
            let free = Infinity; try { free = await ctx.sink.free(); } catch (e) { try { await res.body?.cancel(); } catch { /* done */ } no(`cannot write here: ${e.code ?? e.message}`); }
            if (known && free < length) { try { await res.body?.cancel(); } catch { /* done */ } room(length, free); }
            /* Never more is written than was said, or, when nothing was said, than there is room for. */
            const cap = known ? length : free;
            let over = false;
            let out;
            try { out = await ctx.sink.begin(name); } catch (e) { try { await res.body?.cancel(); } catch { /* done */ } no(`cannot write here: ${e.code ?? e.message}`); }
            const hash = createHash('sha256');
            let current = res; let cuts = 0;
            try {
                for (;;) {
                    const reader = current.body?.getReader?.();
                    let broke = null;
                    if (!reader) broke = new Error('no body');
                    else {
                        try {
                            for (;;) {
                                const { done, value } = await reader.read();
                                if (done) break;
                                const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                                if (out.size() + buf.length > cap) { over = true; try { await reader.cancel(); } catch { /* gone */ } break; }
                                hash.update(buf);
                                await out.write(buf);
                            }
                        } catch (e) { if (e?.code === 'ENOSPC' || e?.code === 'EDQUOT') throw e; broke = e; try { await reader.cancel(); } catch { /* gone */ } }
                    }
                    const got = out.size();
                    if (over) { if (known) no('the server sent more than it said'); room(got + 1, free); }
                    if (!broke && (!known || got === length)) break;
                    /* Cut short (a dropped connection, a proxy): ask the rest, from where it stopped. */
                    if (++cuts > 3) no(`the download was cut after ${got} bytes and could not be resumed`);
                    if (!validator) no(`the download was cut after ${got} bytes and the server gives nothing to tell the file is unchanged: not resumed`);
                    const next = await get(got, validator).catch((e) => { throw e instanceof Refused ? e : new Refused(`the download was cut after ${got} bytes: ${e?.message ?? e}`); });
                    if (next.status !== 206 || !new RegExp(`^bytes ${got}-`).test(next.headers.get('content-range') ?? '')) { try { await next.body?.cancel(); } catch { /* done */ } no(`the download was cut after ${got} bytes and the server cannot resume it (or the file changed)`); }
                    current = next;
                }
                const final = await out.commit();
                const bytes = out.size();
                return { text: `Downloaded ${shown(target, at)}: ${bytes} bytes (${type}), sha256 ${hash.digest('hex')}.\n[[saved ${final}]]`, size: bytes };
            } catch (e) {
                try { await out.abort(); } catch { /* nothing left to clean */ }
                if (e?.code === 'ENOSPC' || e?.code === 'EDQUOT') no('not enough room here: the disk is full');
                throw e;
            }
        },
        async 'files.search'(target, a, ctx) {
            const top = place(target, a.path);
            const q = a.text.toLowerCase();
            const hits = []; let seen = 0;
            const walk = async (dir, depth) => {
                if (depth > 8 || hits.length >= HITS_MAX || seen >= WALK_MAX) return;
                const r = await propfind(target, ctx, dir, 1);
                if (!r.ok) return;
                for (const d of r.items) {
                    if (d.abs === dir) continue;
                    if (hits.length >= HITS_MAX || ++seen > WALK_MAX) return;
                    const name = posix.basename(d.abs);
                    if (name === '.git' || name === 'node_modules') continue;
                    if (name.toLowerCase().includes(q)) hits.push(`${shown(target, d.abs)}${d.isDir ? '/' : ''}`);
                    if (d.isDir) await walk(d.abs, depth + 1);
                }
            };
            await walk(top, 0);
            const text = hits.length ? hits.join('\n') : 'Nothing found.';
            return { text, size: Buffer.byteLength(text) };
        },
        async 'files.write'(target, a, ctx) {
            const at = place(target, a.path);
            const bytes = Buffer.byteLength(a.text);
            if (bytes > WRITE_MAX) no(`${bytes} bytes: too big to write here (${WRITE_MAX} at most)`);
            await mkcolp(target, ctx, at);
            const res = await send(target, ctx, 'PUT', at, { extra: { 'Content-Type': 'application/octet-stream' }, body: a.text });
            if (res.status === 405 || res.status === 409) no('that is a folder, or its parent is missing');
            if (!res.ok) no(`${target.title}: ${res.status} ${res.statusText || ''}`.trim());
            return { text: `Written: ${shown(target, at)} (${bytes} bytes).`, size: bytes };
        },
        async 'files.move'(target, a, ctx) {
            const from = place(target, a.from);
            const to = place(target, a.to);
            await mkcolp(target, ctx, to);
            const res = await send(target, ctx, 'MOVE', from, { extra: { Destination: urlOf(baseOf(target), to), Overwrite: 'F' } });
            if (res.status === 404) no('nothing there to move');
            if (res.status === 412) no('something is there already');
            if (!res.ok) no(`${target.title}: ${res.status} ${res.statusText || ''}`.trim());
            return { text: `Moved: ${shown(target, from)} → ${shown(target, to)}.`, size: 0 };
        },
        async 'files.delete'(target, a, ctx) {
            const at = place(target, a.path);
            if (at === rootOf(target)) no('the folder itself is not deleted');
            const r = await propfind(target, ctx, at, 1);
            if (!r.ok) no('nothing there');
            const self = r.items.find((x) => x.abs === at);
            if (self?.isDir && r.items.some((x) => x.abs !== at)) no('that folder is not empty');
            const res = await send(target, ctx, 'DELETE', at);
            if (res.status === 404) no('nothing there');
            if (!res.ok) no(`${target.title}: ${res.status} ${res.statusText || ''}`.trim());
            return { text: `Deleted: ${shown(target, at)}.`, size: 0 };
        },
    };

    return {
        name: 'webdav',
        verbs: Object.keys(verbs),
        run(verb, target, a, ctx) {
            if (!verbs[verb]) no(`${verb} is not done by this connector`);
            return verbs[verb](target, a, ctx);
        },
        /* Nothing is held between calls. */
        close() {},
        shutdown() {},
    };
}
