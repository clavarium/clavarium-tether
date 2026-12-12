/* THE GOOGLE DRIVE CONNECTOR: an online folder on Google Drive (My Drive, or a
 * shared drive), reached through the Drive API v3. The keeper is an ordinary
 * Drive client over HTTPS; nothing is installed, and the agent never connects.
 * It serves the `files.*` verbs (kind `files`): list, read, search, write, move,
 * delete.
 *
 *   target.config.drive   optional: a shared drive's id; without it, My Drive.
 *                         `driveId` is accepted as an alias.
 *   target.config.root    optional: a sub-folder files.* may not leave ("/" by default)
 *   target.config.api     optional: the Drive base (https://www.googleapis.com/drive/v3)
 *   target.config.upload  optional: the upload base (https://www.googleapis.com/upload/drive/v3)
 *   target.secrets.token  the NAME of a bearer token in the host's secret store
 *
 * PATHS, NOT IDS. Drive keeps files by id, a name being only a label (two files may
 * even share one). The agent says paths, as for any folder; each is resolved here,
 * name by name from the drive's root, the first match taken (a folder preferred on
 * the way). A name holding "/" cannot be reached by path.
 *
 * GOOGLE DOCS, SHEETS AND SLIDES have no bytes of their own: read exports them
 * (a Doc and Slides as plain text, a Sheet's first sheet as CSV) and says so on its
 * first line. Write never replaces one: it is refused, so a Doc is not lost to a
 * text file of the same name.
 *
 * DELETE MOVES TO THE BIN (trashed: true), where the person can take it back for
 * 30 days; a folder that is not empty is refused, as elsewhere.
 *
 * HOW THE TOKEN FLOWS. A bearer token the host keeps fresh: the keeper fetches it
 * per call through `ctx.secret("token")` and puts it only into the Authorization
 * header; the host refreshes it (Google's last an hour). The token never reaches
 * the agent, the journal or a log; the keeper masks any secret it handed out as a
 * second lock.
 *
 * LEAN CALLS. Google meters the Drive API per call: every request asks only the
 * fields it uses (`fields=`), lists by pages of 200, and a folder's id, once found,
 * is kept a minute (dropped for the target at any move or delete).
 *
 * WHAT V1 DOES NOT DO. Uploads are one multipart request, up to WRITE_MAX; resumable
 * uploads are left for later. Shortcuts are not followed.
 *
 * `fetch` is injected for tests (`gdrive({ fetch })`); it defaults to Node's own.
 */
import { posix } from 'node:path';
import { no, Refused } from '../../server/verbs.mjs';
import { normalPath } from '../../server/rights.mjs';

export const READ_MAX = 512 * 1024;
export const WRITE_MAX = 4 * 1024 * 1024; // one multipart upload; see above
const LIST_MAX = 500;
const HITS_MAX = 100;
const DEPTH_MAX = 40;
const FOLDER_TTL = 60_000;
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
export const FOLDER = 'application/vnd.google-apps.folder';
/* Google's own formats: what each is exported as, and what it is called. */
export const EXPORTS = {
    'application/vnd.google-apps.document': { as: 'text/plain', name: 'Google Doc', note: 'a Google Doc, read as plain text' },
    'application/vnd.google-apps.spreadsheet': { as: 'text/csv', name: 'Google Sheet', note: 'a Google Sheet, its first sheet read as CSV' },
    'application/vnd.google-apps.presentation': { as: 'text/plain', name: 'Google Slides', note: 'Google Slides, read as plain text' },
};
const isGoogle = (mime) => String(mime ?? '').startsWith('application/vnd.google-apps.');
const isFolder = (it) => it?.mimeType === FOLDER;
const isBinary = (buf) => buf.includes(0);
/* A value inside a Drive query's single quotes. */
const quoted = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export function gdrive({ fetch: fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
    const folders = new Map(); // `${target.id}\n${abs}` -> { id, exp }
    const roots = new Map(); // target.id -> My Drive's real root id (search walks up to it)

    const sharedOf = (target) => { const d = target.config?.drive ?? target.config?.driveId; return d ? String(d) : ''; };
    const apiOf = (target) => String(target.config?.api || API).replace(/\/+$/, '');
    const uploadOf = (target) => String(target.config?.upload || UPLOAD).replace(/\/+$/, '');
    /* Every call: shared drives allowed; a shared drive's queries kept to it. */
    const qs = (target, params = {}, { query = false } = {}) => {
        const u = new URLSearchParams({ supportsAllDrives: 'true', ...params });
        const shared = sharedOf(target);
        if (query) {
            if (shared) { u.set('corpora', 'drive'); u.set('driveId', shared); u.set('includeItemsFromAllDrives', 'true'); }
            else u.set('corpora', 'user');
        }
        return u.toString();
    };

    /* ---- paths, kept inside config.root (drive-relative, "/" is the drive root) ---- */
    const rootOf = (target) => {
        const r = target.config?.root;
        if (!r) return '/';
        const p = normalPath(r.startsWith('/') || r.startsWith('~') ? r : `/${r}`);
        if (p === null || p === '~') return '/';
        return p.startsWith('~/') ? `/${p.slice(2)}` : p;
    };
    const place = (target, given) => {
        const root = rootOf(target);
        const p = normalPath(given);
        if (p === null) no('that path climbs above the folder');
        const abs = posix.normalize(p === '~' ? root : p.startsWith('~/') ? (root === '/' ? `/${p.slice(2)}` : `${root}/${p.slice(2)}`) : p);
        const inside = abs === root || (root === '/' ? abs.startsWith('/') : abs.startsWith(`${root}/`));
        if (!inside) no('that path is outside the folder');
        return abs;
    };
    const shown = (target, abs) => {
        const root = rootOf(target);
        if (abs === root) return '~';
        if (root === '/') return `~${abs}`;
        return abs.startsWith(`${root}/`) ? `~/${abs.slice(root.length + 1)}` : abs;
    };
    const parts = (abs) => abs.split('/').filter(Boolean);

    async function call(target, ctx, method, url, { extra = {}, body, json } = {}) {
        const token = await ctx.secret('token');
        if (!token) no(`${target.title}: its token is empty`);
        const headers = { Authorization: `Bearer ${token}`, ...extra };
        if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
        let res;
        try { res = await fetchImpl(url, { method, headers, ...(body !== undefined ? { body } : {}) }); } catch (e) {
            if (e instanceof Refused) throw e; no(`cannot reach ${target.title}: ${e?.message ?? e}`);
        }
        if (res.status === 401) no(`${target.title}: not authorized — check its token`);
        if (res.status === 429) no(`${target.title}: Google is limiting calls; try again later`);
        if (res.status === 403) {
            const j = await res.json().catch(() => ({}));
            const reason = `${j?.error?.errors?.[0]?.reason ?? ''} ${j?.error?.status ?? ''}`;
            if (/rate|quota/i.test(reason)) no(`${target.title}: Google is limiting calls; try again later`);
            no(`${target.title}: not allowed${j?.error?.message ? ` (${j.error.message})` : ''}`);
        }
        return res;
    }
    const failed = async (target, res) => { let m = ''; try { m = (await res.json())?.error?.message || ''; } catch { /* none */ } no(`${target.title}: ${res.status} ${m}`.trim()); };
    const getJson = async (target, ctx, url) => { const res = await call(target, ctx, 'GET', url); if (res.status === 404) return null; if (!res.ok) await failed(target, res); return res.json(); };

    /* The items of a folder named `name` (or all, without one), by pages. */
    async function childrenOf(target, ctx, parentId, { name, max = LIST_MAX + 1, fields = 'files(id,name,mimeType,size)' } = {}) {
        const q = [`${quoted(parentId)} in parents`, 'trashed = false', ...(name !== undefined ? [`name = ${quoted(name)}`] : [])].join(' and ');
        const out = [];
        let pageToken = '';
        for (let page = 0; page < 50; page++) {
            const params = { q, fields: `nextPageToken,${fields}`, pageSize: String(Math.min(200, max)), ...(name === undefined ? { orderBy: 'folder,name' } : {}), ...(pageToken ? { pageToken } : {}) };
            const j = await getJson(target, ctx, `${apiOf(target)}/files?${qs(target, params, { query: true })}`);
            if (!j) return null;
            for (const it of j.files || []) { out.push(it); if (out.length >= max) return out; }
            pageToken = j.nextPageToken || '';
            if (!pageToken) break;
        }
        return out;
    }

    const driveRootId = (target) => sharedOf(target) || 'root';
    const cacheKey = (target, abs) => `${target.id}\n${abs}`;
    const forget = (target) => { for (const k of folders.keys()) if (k.startsWith(`${target.id}\n`)) folders.delete(k); };

    /* A path to its item: { id, name, mimeType, size, parents }, or null. "/" is the drive's root. */
    async function resolve(target, ctx, abs) {
        if (abs === '/') return { id: driveRootId(target), name: '', mimeType: FOLDER, parents: [] };
        const names = parts(abs);
        /* The deepest folder already known, to start from. */
        let at = 0; let id = driveRootId(target);
        for (let i = names.length - 1; i > 0; i--) {
            const c = folders.get(cacheKey(target, `/${names.slice(0, i).join('/')}`));
            if (c && c.exp > now()) { at = i; id = c.id; break; }
        }
        let item = null;
        for (let i = at; i < names.length; i++) {
            const last = i === names.length - 1;
            const found = await childrenOf(target, ctx, id, { name: names[i], max: 10, fields: 'files(id,name,mimeType,size,parents)' });
            if (!found?.length) return null;
            item = (last ? found[0] : found.find(isFolder)) ?? null;
            if (!item) return null;
            if (!last && !isFolder(item)) return null;
            if (isFolder(item)) folders.set(cacheKey(target, `/${names.slice(0, i + 1).join('/')}`), { id: item.id, exp: now() + FOLDER_TTL });
            id = item.id;
        }
        return item;
    }

    /* The folders leading to a path, made where missing; the root itself must be there. */
    async function ensureParents(target, ctx, abs) {
        const root = rootOf(target);
        const rootItem = await resolve(target, ctx, root);
        if (!rootItem || !isFolder(rootItem)) no(`${target.title}: its folder ${root} is missing`);
        let id = rootItem.id;
        const names = parts(abs);
        const from = parts(root).length;
        for (let i = from; i < names.length - 1; i++) {
            const sub = `/${names.slice(0, i + 1).join('/')}`;
            const got = await resolve(target, ctx, sub);
            if (got && !isFolder(got)) no(`${shown(target, sub)} is a file, not a folder`);
            if (got) { id = got.id; continue; }
            const res = await call(target, ctx, 'POST', `${apiOf(target)}/files?${qs(target, { fields: 'id' })}`, { json: { name: names[i], mimeType: FOLDER, parents: [id] } });
            if (!res.ok) await failed(target, res);
            id = (await res.json()).id;
            folders.set(cacheKey(target, sub), { id, exp: now() + FOLDER_TTL });
        }
        return id;
    }

    async function readCapped(res, max, title) {
        const len = Number(res.headers.get('content-length'));
        if (Number.isFinite(len) && len > max) no(`${len} bytes: too big to read here (${max} at most)`);
        const reader = res.body?.getReader?.();
        if (!reader) { const buf = Buffer.from(await res.arrayBuffer()); if (buf.length > max) no(`too big to read here (${max} at most)`); return buf; }
        const chunks = []; let total = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (total > max) { try { await reader.cancel(); } catch { /* done with it */ } no(`${title} is too big to read here (${max} bytes at most)`); }
            chunks.push(Buffer.from(value));
        }
        return Buffer.concat(chunks);
    }

    /* My Drive's real root id (what an item's `parents` says), once per target. */
    async function realRoot(target, ctx) {
        if (sharedOf(target)) return sharedOf(target);
        if (roots.has(target.id)) return roots.get(target.id);
        const j = await getJson(target, ctx, `${apiOf(target)}/files/root?${qs(target, { fields: 'id' })}`);
        if (!j?.id) no(`${target.title}: its drive did not answer`);
        roots.set(target.id, j.id);
        return j.id;
    }

    const multipart = (meta, text) => {
        const b = `tether${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
        const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/octet-stream\r\n\r\n${text}\r\n--${b}--`;
        return { body, type: `multipart/related; boundary=${b}` };
    };

    const verbs = {
        async 'files.list'(target, a, ctx) {
            const at = place(target, a.path);
            const dir = await resolve(target, ctx, at);
            if (!dir) no('no such folder');
            if (!isFolder(dir)) no('that is a file: read it');
            const kids = await childrenOf(target, ctx, dir.id);
            if (kids === null) no('no such folder');
            const lines = [];
            for (const d of kids.slice(0, LIST_MAX)) {
                if (isFolder(d)) lines.push(`${d.name}/`);
                else if (isGoogle(d.mimeType)) lines.push(`${d.name}  (${EXPORTS[d.mimeType]?.name ?? 'Google file'})`);
                else lines.push(`${d.name}${d.size !== undefined ? `  ${d.size}` : ''}`);
            }
            if (kids.length > LIST_MAX) lines.push(`... and more`);
            const n = Math.min(kids.length, LIST_MAX);
            const text = `${shown(target, at)}: ${n}${kids.length > LIST_MAX ? '+' : ''} entr${n === 1 ? 'y' : 'ies'}${lines.length ? `\n${lines.join('\n')}` : ''}`;
            return { text, size: Buffer.byteLength(text) };
        },
        async 'files.read'(target, a, ctx) {
            const at = place(target, a.path);
            if (at === rootOf(target)) no('that is a folder: list it');
            const it = await resolve(target, ctx, at);
            if (!it) no('no such file');
            if (isFolder(it)) no('that is a folder: list it');
            const exp = EXPORTS[it.mimeType];
            if (isGoogle(it.mimeType) && !exp) no(`a ${it.mimeType.split('.').pop()} of Google's: not readable here`);
            const url = exp
                ? `${apiOf(target)}/files/${encodeURIComponent(it.id)}/export?${new URLSearchParams({ mimeType: exp.as })}`
                : `${apiOf(target)}/files/${encodeURIComponent(it.id)}?${qs(target, { alt: 'media' })}`;
            if (!exp && Number(it.size) > READ_MAX) no(`${it.size} bytes: too big to read here (${READ_MAX} at most)`);
            const res = await call(target, ctx, 'GET', url);
            if (res.status === 404) no('no such file');
            if (!res.ok) await failed(target, res);
            const buf = await readCapped(res, READ_MAX, shown(target, at));
            if (exp) { const text = `[${exp.note}]\n${buf.toString('utf8')}`; return { text, size: buf.length }; }
            if (isBinary(buf)) return { text: `a binary file of ${buf.length} bytes: not shown`, size: buf.length };
            return { text: buf.toString('utf8'), size: buf.length };
        },
        async 'files.search'(target, a, ctx) {
            const top = place(target, a.path);
            const text = String(a.text ?? '');
            if (!text.trim()) no('search for some text');
            const rootId = await realRoot(target, ctx);
            const q = `trashed = false and (name contains ${quoted(text)} or fullText contains ${quoted(text)})`;
            /* Each folder met on the way up, once: id -> { name, parents }. */
            const seen = new Map();
            const pathOf = async (it) => {
                const names = [it.name];
                let parent = it.parents?.[0];
                for (let d = 0; d < DEPTH_MAX && parent; d++) {
                    if (parent === rootId) return `/${names.reverse().join('/')}`;
                    let p = seen.get(parent);
                    if (!p) {
                        p = await getJson(target, ctx, `${apiOf(target)}/files/${encodeURIComponent(parent)}?${qs(target, { fields: 'name,parents' })}`) ?? { name: null, parents: [] };
                        seen.set(parent, p);
                    }
                    if (p.name === null) return null;
                    names.push(p.name);
                    parent = p.parents?.[0];
                }
                return null; // not in this drive (shared with the person from elsewhere)
            };
            const hits = [];
            let pageToken = '';
            for (let page = 0; page < 4 && hits.length < HITS_MAX; page++) {
                const params = { q, fields: 'nextPageToken,files(id,name,mimeType,parents)', pageSize: '100', ...(pageToken ? { pageToken } : {}) };
                const j = await getJson(target, ctx, `${apiOf(target)}/files?${qs(target, params, { query: true })}`);
                for (const it of j?.files || []) {
                    if (hits.length >= HITS_MAX) break;
                    const abs = await pathOf(it);
                    if (!abs || !(abs === top || top === '/' || abs.startsWith(`${top}/`))) continue;
                    hits.push(`${shown(target, abs)}${isFolder(it) ? '/' : ''}`);
                }
                pageToken = j?.nextPageToken || '';
                if (!pageToken) break;
            }
            const out = hits.length ? hits.join('\n') : 'Nothing found.';
            return { text: out, size: Buffer.byteLength(out) };
        },
        async 'files.write'(target, a, ctx) {
            const at = place(target, a.path);
            if (at === rootOf(target)) no('that is a folder');
            const bytes = Buffer.byteLength(a.text);
            if (bytes > WRITE_MAX) no(`${bytes} bytes: too big to write here (${WRITE_MAX} at most; resumable upload is not in this version)`);
            const parentId = await ensureParents(target, ctx, at);
            const there = await childrenOf(target, ctx, parentId, { name: posix.basename(at), max: 10 });
            const same = there?.[0];
            if (same && isFolder(same)) no('that is a folder');
            if (same && isGoogle(same.mimeType)) no(`that is a ${EXPORTS[same.mimeType]?.name ?? 'Google file'}: not replaced here`);
            let res;
            if (same) {
                res = await call(target, ctx, 'PATCH', `${uploadOf(target)}/files/${encodeURIComponent(same.id)}?${qs(target, { uploadType: 'media', fields: 'id' })}`, { extra: { 'Content-Type': 'application/octet-stream' }, body: a.text });
            } else {
                const m = multipart({ name: posix.basename(at), parents: [parentId] }, a.text);
                res = await call(target, ctx, 'POST', `${uploadOf(target)}/files?${qs(target, { uploadType: 'multipart', fields: 'id' })}`, { extra: { 'Content-Type': m.type }, body: m.body });
            }
            if (!res.ok) await failed(target, res);
            return { text: `Written: ${shown(target, at)} (${bytes} bytes).`, size: bytes };
        },
        async 'files.move'(target, a, ctx) {
            const from = place(target, a.from);
            const to = place(target, a.to);
            if (from === rootOf(target)) no('the folder itself is not moved');
            if (to === rootOf(target)) no('something is there already');
            const it = await resolve(target, ctx, from);
            if (!it) no('nothing there to move');
            if (await resolve(target, ctx, to)) no('something is there already');
            const dir = await resolve(target, ctx, posix.dirname(to));
            if (!dir || !isFolder(dir)) no('no such folder to move it into');
            const old = (it.parents ?? []).join(',');
            const moving = !(it.parents ?? []).includes(dir.id) && !(dir.id === 'root' && posix.dirname(from) === '/');
            const params = { fields: 'id', ...(moving ? { addParents: dir.id, ...(old ? { removeParents: old } : {}) } : {}) };
            const res = await call(target, ctx, 'PATCH', `${apiOf(target)}/files/${encodeURIComponent(it.id)}?${qs(target, params)}`, { json: { name: posix.basename(to) } });
            forget(target);
            if (res.status === 404) no('nothing there to move');
            if (!res.ok) await failed(target, res);
            return { text: `Moved: ${shown(target, from)} → ${shown(target, to)}.`, size: 0 };
        },
        async 'files.delete'(target, a, ctx) {
            const at = place(target, a.path);
            if (at === rootOf(target)) no('the folder itself is not deleted');
            const it = await resolve(target, ctx, at);
            if (!it) no('nothing there');
            if (isFolder(it)) {
                const kids = await childrenOf(target, ctx, it.id, { max: 1, fields: 'files(id)' });
                if (kids?.length) no('that folder is not empty');
            }
            const res = await call(target, ctx, 'PATCH', `${apiOf(target)}/files/${encodeURIComponent(it.id)}?${qs(target, { fields: 'id' })}`, { json: { trashed: true } });
            forget(target);
            if (res.status === 404) no('nothing there');
            if (!res.ok) await failed(target, res);
            return { text: `Deleted: ${shown(target, at)} (in the Drive bin).`, size: 0 };
        },
    };

    return {
        name: 'gdrive',
        verbs: Object.keys(verbs),
        run(verb, target, a, ctx) {
            if (!verbs[verb]) no(`${verb} is not done by this connector`);
            return verbs[verb](target, a, ctx);
        },
        /* Only folder ids are held; drop them. */
        close() { folders.clear(); roots.clear(); },
        shutdown() { folders.clear(); roots.clear(); },
    };
}
