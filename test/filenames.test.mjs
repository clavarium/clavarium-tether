/* FILE NAMES ARE KEPT EXACTLY: a name with two spaces in a row, a space at either end, accents, + % # ? ...
 * goes from the agent's arguments (check) to the WebDAV request unchanged, for every verb that takes a path,
 * and a path that list or search shows is a path that read, download, move and delete accept (round trip).
 * Bug seen: "a  b.txt" was listed and searched, but download said "no such file" (the double space was folded). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { webdav } from '../host/connectors/webdav.mjs';
import { check, oneLine } from '../server/verbs.mjs';
import { normalPath } from '../server/rights.mjs';

const BASE = 'https://cloud.example.com/remote.php/dav/files/alice';
const AUTH = `Basic ${Buffer.from('alice:pw').toString('base64')}`;
const NAMES = ['a  b.txt', ' lead.txt', 'trail.txt ', 'a   b   c.txt', 'é à ü  ñ.txt', 'p+lus%20 and#hash?q=1&x.txt', '100%.txt', 'dir  two/in  ner.txt'];

/* A strict in-memory server: the exact path (decoded once, per segment) must exist. */
function fake(names) {
    const root = new URL(BASE).pathname;
    const nodes = new Map([['/', { dir: true }]]);
    const put = (p, v) => { nodes.set(p, v); let d = posix.dirname(p); while (d !== '/' && !nodes.has(d)) { nodes.set(d, { dir: true }); d = posix.dirname(d); } };
    for (const n of names) put(`/${n}`, { dir: false, content: `content of ${n}` });
    const abs = (url) => { const p = new URL(url).pathname.split('/').map(decodeURIComponent).join('/').slice(root.length).replace(/\/+$/, ''); return p || '/'; };
    const entry = (p, n) => `<d:response><d:href>${root}${p.split('/').map(encodeURIComponent).join('/')}${n.dir && p !== '/' ? '/' : ''}</d:href><d:propstat><d:prop><d:resourcetype>${n.dir ? '<d:collection/>' : ''}</d:resourcetype>${n.dir ? '' : `<d:getcontentlength>${Buffer.byteLength(n.content)}</d:getcontentlength>`}</d:prop></d:propstat></d:response>`;
    const fetch = async (url, o = {}) => {
        if (o.headers.Authorization !== AUTH) return new Response('', { status: 401 });
        const p = abs(url); const n = nodes.get(p); const m = o.method || 'GET';
        if (m === 'PROPFIND') {
            if (!n) return new Response('', { status: 404 });
            const parts = [entry(p, n)];
            if (o.headers.Depth !== '0' && n.dir) for (const [k, v] of nodes) if (k !== p && posix.dirname(k) === p) parts.push(entry(k, v));
            return new Response(`<d:multistatus xmlns:d="DAV:">${parts.join('')}</d:multistatus>`, { status: 207 });
        }
        if (m === 'GET') return !n ? new Response('', { status: 404 }) : n.dir ? new Response('', { status: 405 }) : new Response(n.content, { status: 200, headers: { 'content-length': String(Buffer.byteLength(n.content)) } });
        if (m === 'PUT') { put(p, { dir: false, content: String(o.body) }); return new Response('', { status: 201 }); }
        if (m === 'MKCOL') { if (n) return new Response('', { status: 405 }); nodes.set(p, { dir: true }); return new Response('', { status: 201 }); }
        if (m === 'MOVE') { if (!n) return new Response('', { status: 404 }); nodes.set(abs(o.headers.Destination), n); nodes.delete(p); return new Response('', { status: 201 }); }
        if (m === 'DELETE') { if (!n) return new Response('', { status: 404 }); nodes.delete(p); return new Response(null, { status: 204 }); }
        return new Response('', { status: 405 });
    };
    return { fetch, nodes };
}
const target = { id: 'box', title: 'Cloud', kind: 'files', connector: 'webdav', config: { url: BASE, user: 'alice' }, secrets: { password: 'x' } };
const saved = () => { const s = { name: null, data: [] }; return { s, sink: { free: async () => 1e9, begin: async (name) => { s.name = name; let n = 0; return { write: async (b) => { s.data.push(Buffer.from(b)); n += b.length; }, size: () => n, commit: async () => 'saved', abort: async () => {} }; } } }; };
const ctxOf = (sink) => ({ agent: 'a', secret: async () => 'pw', ...(sink ? { sink } : {}) });
/* The verb as the keeper runs it: arguments cleaned by check() first. */
const run = (c, verb, args, sink) => c.run(verb, target, check(verb, { target: 'box', ...args }), ctxOf(sink));

test('check keeps a path exactly: inner double spaces, leading and trailing space, accents', () => {
    for (const n of NAMES) {
        for (const verb of ['files.read', 'files.download', 'files.delete']) assert.equal(check(verb, { target: 'box', path: n }).path, n, `${verb} ${JSON.stringify(n)}`);
        assert.equal(check('files.write', { target: 'box', path: n, text: 'x' }).path, n);
        assert.deepEqual([check('files.move', { target: 'box', from: n, to: n }).from, check('files.move', { target: 'box', from: n, to: n }).to], [n, n]);
    }
    assert.equal(check('files.search', { target: 'box', text: 'a  b', path: 'x  y' }).text, 'a  b');
    assert.equal(normalPath('/a  b/ c '), '/a  b/ c ');
    assert.equal(oneLine('a  b'), 'a b', 'oneLine stays for display text');
});

test('round trip: what list and search show, read, download, move and delete accept', async () => {
    const f = fake(NAMES); const c = webdav({ fetch: f.fetch });
    const listed = (await run(c, 'files.list', { path: '/' })).text.split('\n').slice(1).map((l) => l.replace(/\/$/, '').replace(/  \d+$/, ''));
    for (const n of NAMES.filter((x) => !x.includes('/'))) assert.ok(listed.includes(n), `list shows ${JSON.stringify(n)}`);
    for (const n of NAMES) {
        const found = (await run(c, 'files.search', { path: '/', text: posix.basename(n).toLowerCase() })).text.split('\n').map((l) => l.replace(/^~/, ''));
        assert.ok(found.includes(`/${n}`), `search shows ${JSON.stringify(n)}; got ${JSON.stringify(found)}`);
        assert.equal((await run(c, 'files.read', { path: `/${n}` })).text, `content of ${n}`, `read ${JSON.stringify(n)}`);
        const { s, sink } = saved();
        await run(c, 'files.download', { path: `/${n}` }, sink);
        assert.equal(Buffer.concat(s.data).toString(), `content of ${n}`, `download ${JSON.stringify(n)}`);
        assert.equal(s.name, posix.basename(n));
    }
    /* the path the listing shows (~/...) is accepted as it is */
    const { s, sink } = saved(); await run(c, 'files.download', { path: '~/a  b.txt' }, sink); assert.equal(Buffer.concat(s.data).toString(), 'content of a  b.txt');
    await run(c, 'files.write', { path: 'new  one .txt', text: 'w' });
    assert.equal(f.nodes.get('/new  one .txt').content, 'w');
    await run(c, 'files.move', { from: 'new  one .txt', to: 'moved  two.txt' });
    assert.ok(f.nodes.has('/moved  two.txt') && !f.nodes.has('/new  one .txt'));
    await run(c, 'files.delete', { path: 'moved  two.txt' });
    assert.ok(!f.nodes.has('/moved  two.txt'));
});

test('a tab in a name is never turned into a space: it is read as it is, and download refuses it plainly', async () => {
    const f = fake(['t\tab.txt']); const c = webdav({ fetch: f.fetch });
    assert.equal(check('files.read', { target: 'box', path: 't\tab.txt' }).path, 't\tab.txt');
    assert.equal((await run(c, 'files.read', { path: 't\tab.txt' })).text, 'content of t\tab.txt');
    await assert.rejects(run(c, 'files.download', { path: 't\tab.txt' }, saved().sink), (e) => !/no such file/.test(e.message));
});

test('a path rule or lease scope with a double space covers that very path', async () => {
    const { cleanRule, covers } = await import('../server/rights.mjs');
    const r = cleanRule({ kind: 'path', value: '/Docs/a  b' });
    assert.equal(r.value, '/Docs/a  b');
    assert.equal(covers(r, 'files.write', { path: '/Docs/a  b/x  y.txt' }), true);
    assert.equal(covers(r, 'files.write', { path: '/Docs/a b/x.txt' }), false);
});
