/* THE GOOGLE DRIVE CONNECTOR, against an in-memory Drive API v3 (no network).
 * The `fetch` is injected (`gdrive({ fetch })`); a tiny store of items by id backs
 * the files endpoints, so list/read/search/write/move/delete run their real code.
 * The ids below are placeholders: nothing here names a real drive.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gdrive, READ_MAX, FOLDER } from '../host/connectors/gdrive.mjs';
import { keeper } from '../host/keeper.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'tether-gdrive-'));
const BOT = { id: 'agent:site', kind: 'agent', name: 'Assistant' };
const ME = { id: 'person:owner', kind: 'person', name: 'Owner' };
const TOKEN = 'gdrive-bearer-token-long-enough-to-mask';
const DOC = 'application/vnd.google-apps.document';
const SHEET = 'application/vnd.google-apps.spreadsheet';

/* An in-memory Drive. `seed`: path -> content | { dir: true } | { mime, content }, under My Drive
   (or the shared drive `shared`). Items are kept by id, with one parent each. */
function server({ token = TOKEN, seed = {}, shared = '' } = {}) {
    const rootId = shared || 'myroot-0001';
    const items = new Map([[rootId, { id: rootId, name: shared ? 'Team' : 'My Drive', mimeType: FOLDER, parents: [], trashed: false }]]);
    let n = 0;
    const add = (name, parent, mimeType, content) => { const id = `id-${++n}`; items.set(id, { id, name, parents: [parent], mimeType, content, trashed: false }); return id; };
    const byPath = new Map([['', rootId]]);
    for (const [p, v] of Object.entries(seed)) {
        const names = p.split('/'); let parent = rootId;
        for (let i = 0; i < names.length - 1; i++) { const key = names.slice(0, i + 1).join('/'); if (!byPath.has(key)) byPath.set(key, add(names[i], parent, FOLDER)); parent = byPath.get(key); }
        const mime = v?.dir ? FOLDER : v?.mime ?? 'text/plain';
        byPath.set(p, add(names.at(-1), parent, mime, v?.dir ? undefined : (v?.content ?? v)));
    }
    const calls = [];
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
    const meta = (it, fields) => { const out = {}; for (const f of String(fields || 'id,name,mimeType').replace(/^.*files\(|\)$/g, '').split(',')) { if (f === 'size') { if (it.mimeType !== FOLDER && !it.mimeType.startsWith('application/vnd.google-apps.')) out.size = String(Buffer.byteLength(it.content ?? '')); } else if (f in it) out[f] = it[f]; } return out; };
    const live = () => [...items.values()].filter((x) => !x.trashed && x.id !== rootId);
    const resolveId = (id) => (id === 'root' ? rootId : id);
    const fetchImpl = async (url, opts = {}) => {
        const u = new URL(url); const method = opts.method || 'GET';
        calls.push({ method, path: u.pathname, q: u.searchParams.get('q') });
        if ((opts.headers?.Authorization || '') !== `Bearer ${token}`) return json({ error: { message: 'bad token' } }, 401);
        if (u.searchParams.get('supportsAllDrives') !== 'true' && !u.pathname.endsWith('/export')) return json({ error: { message: 'supportsAllDrives missing' } }, 400);
        const upload = u.pathname.startsWith('/upload/');
        const m = /\/files(?:\/([^/]+))?(\/export)?$/.exec(u.pathname);
        if (!m) return json({ error: { message: 'no route' } }, 400);
        const id = m[1] ? resolveId(decodeURIComponent(m[1])) : null;
        if (!id && method === 'GET') {
            if (shared && (u.searchParams.get('corpora') !== 'drive' || u.searchParams.get('driveId') !== shared)) return json({ error: { message: 'not kept to the drive' } }, 400);
            const q = u.searchParams.get('q');
            const unq = (s) => s.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
            const parent = /'((?:[^'\\]|\\.)*)' in parents/.exec(q)?.[1];
            const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q)?.[1];
            const text = /name contains '((?:[^'\\]|\\.)*)'/.exec(q)?.[1];
            let hits = live();
            if (parent) hits = hits.filter((x) => x.parents[0] === resolveId(unq(parent)));
            if (name !== undefined) hits = hits.filter((x) => x.name === unq(name));
            if (text !== undefined) { const t = unq(text).toLowerCase(); hits = hits.filter((x) => x.name.toLowerCase().includes(t) || String(x.content ?? '').toLowerCase().includes(t)); }
            hits.sort((a, b) => ((b.mimeType === FOLDER) - (a.mimeType === FOLDER)) || a.name.localeCompare(b.name));
            return json({ files: hits.map((x) => meta(x, u.searchParams.get('fields'))) });
        }
        if (!id && method === 'POST') {
            if (upload) {
                const body = String(opts.body); const b = /boundary=(\S+)/.exec(opts.headers['Content-Type'])[1];
                const [, metaPart, dataPart] = body.split(`--${b}`);
                const md = JSON.parse(metaPart.split('\r\n\r\n')[1].trim());
                const data = dataPart.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
                return json({ id: add(md.name, resolveId(md.parents[0]), 'text/plain', data) });
            }
            const md = JSON.parse(opts.body);
            return json({ id: add(md.name, resolveId(md.parents[0]), md.mimeType) });
        }
        const it = items.get(id);
        if (!it || it.trashed) return json({ error: { message: 'File not found' } }, 404);
        if (m[2]) {
            const as = u.searchParams.get('mimeType');
            if (!it.mimeType.startsWith('application/vnd.google-apps.')) return json({ error: { message: 'not exportable' } }, 403);
            return new Response(`${as}:${it.content}`, { status: 200 });
        }
        if (method === 'GET') {
            if (u.searchParams.get('alt') === 'media') return new Response(it.content, { status: 200, headers: { 'content-length': String(Buffer.byteLength(it.content)) } });
            return json(meta(it, u.searchParams.get('fields')));
        }
        if (method === 'PATCH') {
            if (upload) { it.content = String(opts.body); return json({ id }); }
            const body = JSON.parse(opts.body || '{}');
            if (body.trashed) it.trashed = true;
            if (body.name) it.name = body.name;
            const addP = u.searchParams.get('addParents'); const rem = u.searchParams.get('removeParents');
            if (addP) { if (rem !== it.parents.join(',')) return json({ error: { message: 'wrong removeParents' } }, 400); it.parents = [resolveId(addP)]; }
            return json({ id });
        }
        return json({ error: { message: 'no route' } }, 400);
    };
    return { fetchImpl, items, calls, byPath, rootId, find: (name) => live().find((x) => x.name === name) };
}

const target = (over = {}) => ({ id: 'gd', title: 'Google Drive', kind: 'files', connector: 'gdrive', config: { root: '/work', ...over.config }, secrets: { token: 'gdrive-token' } });
const ctxOf = (over = {}) => ({ agent: BOT.id, secret: async (k) => (k === 'token' ? (over.token ?? TOKEN) : '') });

test('gdrive: write, read, list, search, move, delete, and the root is not left', async () => {
    const s = server({ seed: { work: { dir: true }, 'outside.txt': 'todo elsewhere' } });
    const c = gdrive({ fetch: s.fetchImpl }); const t = target(); const ctx = ctxOf();
    assert.match((await c.run('files.write', t, { path: 'notes/todo.txt', text: 'hello world' }, ctx)).text, /Written: ~\/notes\/todo\.txt/);
    assert.equal(s.find('todo.txt').content, 'hello world');
    assert.equal(s.find('notes').mimeType, FOLDER, 'the missing folder was made');
    assert.equal((await c.run('files.read', t, { path: '~/notes/todo.txt' }, ctx)).text, 'hello world');
    await c.run('files.write', t, { path: 'notes/todo.txt', text: 'hello again' }, ctx);
    assert.equal(s.find('todo.txt').content, 'hello again', 'a file there is replaced, not doubled');
    assert.equal([...s.items.values()].filter((x) => x.name === 'todo.txt').length, 1);
    assert.match((await c.run('files.list', t, { path: 'notes' }, ctx)).text, /todo\.txt  11/);
    const found = (await c.run('files.search', t, { path: '.', text: 'todo' }, ctx)).text;
    assert.match(found, /~\/notes\/todo\.txt/);
    assert.doesNotMatch(found, /outside/, 'a hit outside the root is left out');
    await c.run('files.move', t, { from: 'notes/todo.txt', to: 'done.txt' }, ctx);
    assert.equal(s.find('done.txt').parents[0], s.byPath.get('work'));
    assert.match((await c.run('files.list', t, { path: '.' }, ctx)).text, /notes\/\ndone\.txt/);
    await c.run('files.move', t, { from: 'done.txt', to: 'finished.txt' }, ctx);
    assert.ok(s.find('finished.txt'), 'renamed in place');
    await assert.rejects(c.run('files.read', t, { path: '/etc/passwd' }, ctx), /outside the folder/);
    await assert.rejects(c.run('files.read', t, { path: '../secret' }, ctx), /climbs above/);
    await assert.rejects(c.run('files.delete', t, { path: 'missing' }, ctx), /nothing there/);
    await c.run('files.delete', t, { path: 'finished.txt' }, ctx);
    assert.equal(s.find('finished.txt'), undefined, 'in the bin');
    assert.equal([...s.items.values()].find((x) => x.name === 'finished.txt').trashed, true, 'trashed, not erased');
    await assert.rejects(c.run('files.delete', t, { path: '.' }, ctx), /folder itself/);
});

test('gdrive: a folder that is not empty is not deleted', async () => {
    const s = server({ seed: { 'work/a/b.txt': 'B' } });
    const c = gdrive({ fetch: s.fetchImpl });
    await assert.rejects(c.run('files.delete', target(), { path: 'a' }, ctxOf()), /not empty/);
});

test('gdrive: Google Docs and Sheets are read by export, said so, and never replaced', async () => {
    const s = server({ seed: { 'work/Plan': { mime: DOC, content: 'the plan' }, 'work/Budget': { mime: SHEET, content: 'a,b' }, 'work/Form': { mime: 'application/vnd.google-apps.form', content: '' } } });
    const c = gdrive({ fetch: s.fetchImpl }); const t = target(); const ctx = ctxOf();
    assert.equal((await c.run('files.read', t, { path: 'Plan' }, ctx)).text, '[a Google Doc, read as plain text]\ntext/plain:the plan');
    assert.match((await c.run('files.read', t, { path: 'Budget' }, ctx)).text, /^\[a Google Sheet, its first sheet read as CSV\]\ntext\/csv:a,b/);
    await assert.rejects(c.run('files.read', t, { path: 'Form' }, ctx), /not readable here/);
    assert.match((await c.run('files.list', t, { path: '.' }, ctx)).text, /Budget  \(Google Sheet\)[\s\S]*Plan  \(Google Doc\)/);
    await assert.rejects(c.run('files.write', t, { path: 'Plan', text: 'x' }, ctx), /Google Doc: not replaced/);
});

test('gdrive: a file over the read cap is refused by its reported size', async () => {
    const s = server({ seed: { 'work/big.bin': 'x'.repeat(READ_MAX + 500) } });
    const c = gdrive({ fetch: s.fetchImpl });
    await assert.rejects(c.run('files.read', target(), { path: 'big.bin' }, ctxOf()), /too big to read/);
});

test('gdrive: a move onto something already there is refused', async () => {
    const s = server({ seed: { 'work/a.txt': 'A', 'work/b.txt': 'B' } });
    const c = gdrive({ fetch: s.fetchImpl });
    await assert.rejects(c.run('files.move', target(), { from: 'a.txt', to: 'b.txt' }, ctxOf()), /already/);
});

test('gdrive: a name with a quote is quoted in the query', async () => {
    const s = server({ seed: { "work/l'été.txt": 'soleil' } });
    const c = gdrive({ fetch: s.fetchImpl });
    assert.equal((await c.run('files.read', target(), { path: "l'été.txt" }, ctxOf())).text, 'soleil');
    assert.ok(s.calls.some((x) => x.q?.includes("name = 'l\\'été.txt'")));
});

test('gdrive: a shared drive keeps every query to it', async () => {
    const s = server({ shared: 'shared-drive-1', seed: { 'Docs/r.txt': 'report' } });
    const c = gdrive({ fetch: s.fetchImpl }); const t = target({ config: { drive: 'shared-drive-1', root: '' } }); const ctx = ctxOf();
    assert.equal((await c.run('files.read', t, { path: 'Docs/r.txt' }, ctx)).text, 'report');
    assert.match((await c.run('files.search', t, { path: '/', text: 'report' }, ctx)).text, /~\/Docs\/r\.txt/);
    await c.run('files.write', t, { path: 'new.txt', text: 'n' }, ctx);
    assert.equal(s.find('new.txt').parents[0], 'shared-drive-1');
});

test('gdrive: a folder found once is not looked up again within the minute', async () => {
    const s = server({ seed: { 'work/deep/er/a.txt': 'A', 'work/deep/er/b.txt': 'B' } });
    const c = gdrive({ fetch: s.fetchImpl }); const t = target(); const ctx = ctxOf();
    await c.run('files.read', t, { path: 'deep/er/a.txt' }, ctx);
    const before = s.calls.length;
    await c.run('files.read', t, { path: 'deep/er/b.txt' }, ctx);
    assert.equal(s.calls.length - before, 2, 'one lookup of the name, one read');
});

test('gdrive: a bad token is a clear Refused; a rate limit says so', async () => {
    const s = server({ seed: { work: { dir: true } } });
    const c = gdrive({ fetch: s.fetchImpl });
    await assert.rejects(c.run('files.list', target(), { path: '.' }, ctxOf({ token: 'not-the-token' })), /not authorized/);
    const limited = gdrive({ fetch: async () => new Response(JSON.stringify({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }), { status: 403 }) });
    await assert.rejects(limited.run('files.list', target(), { path: '.' }, ctxOf()), /limiting calls/);
});

/* ---- through the keeper: rights and the secret ---- */
const keeperWith = (level, s, opts = {}) => {
    const k = keeper(tmp(), { connectors: { gdrive: gdrive({ fetch: s.fetchImpl }) }, secrets: async (name) => (name === 'gdrive-token' ? TOKEN : ''), ask: opts.ask ?? (() => undefined) });
    k.store.putTarget({ id: 'gd', title: 'Google Drive', kind: 'files', connector: 'gdrive', config: { root: '/work' }, secrets: { token: 'gdrive-token' } });
    if (level) k.store.grant('gd', BOT.id, level);
    return k;
};

test('gdrive through the keeper: watch refuses a write, propose asks before writing', async () => {
    const watch = keeperWith('watch', server({ seed: { work: { dir: true } } }));
    assert.match((await watch.act('files.write', { target: 'gd', path: 'x.txt', text: 'hi' }, BOT)).text, /level watch/);
    await watch.close();

    const asked = [];
    const k = keeperWith('propose', server({ seed: { work: { dir: true } } }), { ask: (r) => { asked.push(r); return undefined; } });
    const p = k.act('files.write', { target: 'gd', path: 'x.txt', text: 'hi', why: 'Save it.' }, BOT);
    await new Promise((r) => setImmediate(r));
    assert.equal(asked.length, 1, 'a person is asked');
    k.decide(k.approvals()[0].id, 'yes', ME);
    assert.equal((await p).ok, true);
    await k.close();
});

test('gdrive through the keeper: the token is never in the result or the journal', async () => {
    const s = server({ seed: { 'work/leak.txt': `the token is ${TOKEN}` } });
    const k = keeperWith('free', s);
    const r = await k.act('files.read', { target: 'gd', path: 'leak.txt' }, BOT);
    assert.equal(r.ok, true);
    assert.doesNotMatch(r.text, /gdrive-bearer-token/);
    assert.match(r.text, /\[secret\]/);
    const raw = readFileSync(join(k.store.dir, 'journal.jsonl'), 'utf8') + readFileSync(join(k.store.dir, 'state.json'), 'utf8');
    assert.doesNotMatch(raw, /gdrive-bearer-token/);
    assert.match(raw, /gdrive-token/);
    await k.close();
});
