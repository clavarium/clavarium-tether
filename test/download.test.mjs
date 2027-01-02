/* files.download: ANY file of an online folder is handed to the agent, written straight onto the agent's own disk
 * (its folder's files/), in a stream: never whole in memory, never as base64 in the tools' channel. Against a real
 * WebDAV server on a local port (test/davserver.mjs). */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, existsSync, statSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webdav } from '../host/connectors/webdav.mjs';
import { keeper } from '../host/keeper.mjs';
import { davServer, generatedHash } from './davserver.mjs';
import { VERBS } from '../server/verbs.mjs';
import { TOOLS } from '../server/mcp.mjs';
import { run } from '../bin/cli.mjs';
import { savedHere, moveSaved } from '../server/external.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'tether-dl-'));
const BOT = { id: 'agent:site', kind: 'agent', name: 'Assistant' };
const ME = { id: 'person:owner', kind: 'person', name: 'Owner' };
const PASS = 'app-password-token-long-enough-to-mask';
const sha = (b) => createHash('sha256').update(b).digest('hex');

const closers = [];
after(async () => { for (const c of closers) { try { await c(); } catch { /* closed */ } } });
async function setup({ level = 'watch', files, dav = {}, root = '/work' } = {}) {
    const s = await davServer({ files, ...dav });
    const home = tmp(); const agentDir = join(tmp(), 'agent');
    mkdirSync(agentDir, { recursive: true });
    const k = keeper(home, { sides: () => [{ dir: agentDir, who: BOT }], connectors: { webdav: webdav() }, secrets: async (n) => (n === 'dav-pass' ? PASS : ''), ask: () => undefined });
    k.store.putTarget({ id: 'box', title: 'Cloud', kind: 'files', connector: 'webdav', config: { url: s.url, user: s.user, root }, secrets: { password: 'dav-pass' } });
    if (level) k.store.grant('box', BOT.id, level);
    closers.push(() => s.close(), () => k.close());
    return { s, k, agentDir, home, done: async () => { await k.close(); await s.close(); } };
}
const saved = (dir) => (existsSync(join(dir, 'files')) ? readdirSync(join(dir, 'files')) : []);

test('files.download is a verb that only reads, for online folders, with its command and its MCP tool', () => {
    assert.equal(VERBS['files.download']?.reads, true);
    assert.deepEqual(VERBS['files.download']?.needs, ['path']);
    assert.ok(TOOLS.some((t) => t.name === 'files-download'));
});

test('download: a binary file arrives byte for byte in the agent\'s folder, at level watch, the password nowhere', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13]), randomBytes(99_000)]);
    const t = await setup({ files: { '/work/test13/photo é.png': { buf: png, type: 'image/png' } } });
    const r = await t.k.act('files.download', { target: 'box', path: '~/test13/photo é.png' }, BOT);
    assert.equal(r.ok, true, r.text);
    const names = saved(t.agentDir);
    assert.equal(names.length, 1, `one file saved, got ${names}`);
    assert.deepEqual(readFileSync(join(t.agentDir, 'files', names[0])), png);
    assert.match(r.text, new RegExp(`${png.length} bytes`));
    assert.ok(r.text.includes(sha(png)), 'its sha256 is said');
    assert.match(r.text, /\[\[saved [^\]]+\]\]/);
    assert.doesNotMatch(r.text, /AAAA|base64/);
    assert.ok(r.text.length < 600, 'no content in the answer');
    const raw = readFileSync(join(t.k.store.dir, 'journal.jsonl'), 'utf8');
    assert.doesNotMatch(raw + r.text, /app-password-token/);
    assert.match(t.s.seen.gets[0].encoding, /^identity/, 'asked as is, never compressed (the length would lie)');
    await t.done();
});

test('download: the same name twice keeps both; the remote name never decides where it is written', async () => {
    const t = await setup({ files: { '/work/a/x.bin': { buf: Buffer.from('one') }, '/work/b/x.bin': { buf: Buffer.from('two') } } });
    await t.k.act('files.download', { target: 'box', path: 'a/x.bin' }, BOT);
    await t.k.act('files.download', { target: 'box', path: 'b/x.bin' }, BOT);
    const names = saved(t.agentDir).sort();
    assert.equal(names.length, 2);
    assert.deepEqual(names.map((n) => readFileSync(join(t.agentDir, 'files', n), 'utf8')).sort(), ['one', 'two']);
    assert.equal(names.filter((n) => n.startsWith('.')).length, 0, 'no partial file left');
    await t.done();
});

test('download: out of the root, "..", encoded dots or slashes, a backslash: refused, nothing saved', async () => {
    const t = await setup({ files: { '/work/ok.txt': { buf: Buffer.from('ok') }, '/secret.txt': { buf: Buffer.from('no') } } });
    for (const path of ['/secret.txt', '../secret.txt', '~/../secret.txt', '%2e%2e/secret.txt', '..%2fsecret.txt', 'a%5c..%5csecret.txt', 'a\\..\\..\\secret.txt']) {
        const r = await t.k.act('files.download', { target: 'box', path }, BOT);
        assert.equal(r.ok, false, `${path} must be refused`);
    }
    assert.deepEqual(saved(t.agentDir), []);
    assert.equal(t.s.seen.gets.length, 0, 'the server was never asked');
    await t.done();
});

test('download: a folder, a missing file, a wrong password say it clearly', async () => {
    const t = await setup({ files: { '/work/d/f.txt': { buf: Buffer.from('x') } } });
    assert.match((await t.k.act('files.download', { target: 'box', path: 'd' }, BOT)).text, /folder/);
    assert.match((await t.k.act('files.download', { target: 'box', path: 'nope.bin' }, BOT)).text, /no such file/);
    await t.done();
    const bad = await setup({ files: {}, dav: { password: 'other' } });
    assert.match((await bad.k.act('files.download', { target: 'box', path: 'x' }, BOT)).text, /not authorized/);
    await bad.done();
});

test('download: not enough room says how much is needed and free; nothing is left', async () => {
    const t = await setup({ files: { '/work/big.bin': { size: 3 * 1024 * 1024 } } });
    const conn = webdav();
    const ctx = { agent: BOT.id, secret: async () => PASS, sink: { free: async () => 1024 * 1024, begin: async () => { throw new Error('must not start'); } } };
    const target = t.k.store.target('box');
    await assert.rejects(conn.run('files.download', target, { path: 'big.bin' }, ctx), /not enough room.*3(\.0)? MB.*1(\.0)? MB/i);
    await t.done();
});

test('download: the disk filling up in the middle says the same, and removes the partial file', async () => {
    const t = await setup({ files: { '/work/big.bin': { size: 3 * 1024 * 1024 } } });
    const conn = webdav();
    let aborted = false; let wrote = 0;
    const sink = { free: async () => 10 ** 12, begin: async () => ({ write: async (b) => { wrote += b.length; if (wrote > 1024 * 1024) { const e = new Error('no space'); e.code = 'ENOSPC'; throw e; } }, size: () => wrote, commit: async () => 'x', abort: async () => { aborted = true; } }) };
    await assert.rejects(conn.run('files.download', t.k.store.target('box'), { path: 'big.bin' }, { agent: BOT.id, secret: async () => PASS, sink }), /not enough room/i);
    assert.equal(aborted, true);
    await t.done();
});

test('download: a connection cut in the middle is resumed where it stopped, the bytes exact', async () => {
    const size = 5 * 1024 * 1024 + 123;
    const t = await setup({ files: { '/work/big.bin': { size } }, dav: { cutAfter: 2 * 1024 * 1024 } });
    const r = await t.k.act('files.download', { target: 'box', path: 'big.bin' }, BOT);
    assert.equal(r.ok, true, r.text);
    assert.equal(t.s.seen.cuts, 1);
    assert.ok(t.s.seen.gets.some((g) => /^bytes=\d+-$/.test(g.range ?? '')), 'asked the rest with a Range');
    const [name] = saved(t.agentDir);
    assert.equal(statSync(join(t.agentDir, 'files', name)).size, size);
    assert.ok(r.text.includes(generatedHash(size)));
    await t.done();
});

test('download: a cut that cannot be resumed fails clearly and leaves no partial file', async () => {
    const t = await setup({ files: { '/work/big.bin': { size: 5 * 1024 * 1024 } }, dav: { cutAfter: 1024 * 1024, ranges: false, cutTimes: 99 } });
    const r = await t.k.act('files.download', { target: 'box', path: 'big.bin' }, BOT);
    assert.equal(r.ok, false);
    assert.match(r.text, /cut|interrupted/i);
    assert.deepEqual(saved(t.agentDir), []);
    await t.done();
});

test('download: a server that sends no length (chunked) still works', async () => {
    const size = 3 * 1024 * 1024 + 5;
    const t = await setup({ files: { '/work/c.bin': { size } }, dav: { chunked: true } });
    const r = await t.k.act('files.download', { target: 'box', path: 'c.bin' }, BOT);
    assert.equal(r.ok, true, r.text);
    assert.ok(r.text.includes(generatedHash(size)));
    await t.done();
});

test('download: 120 MB in a stream: the memory stays flat and the hash is exact', async () => {
    const size = 120 * 1024 * 1024;
    const t = await setup({ files: { '/work/big.bin': { size } } });
    global.gc?.();
    const before = process.memoryUsage().rss;
    let peak = before;
    const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
    const r = await t.k.act('files.download', { target: 'box', path: 'big.bin' }, BOT);
    clearInterval(watch);
    assert.equal(r.ok, true, r.text);
    assert.ok(r.text.includes(generatedHash(size)));
    assert.ok(peak - before < 70 * 1024 * 1024, `rss grew by ${Math.round((peak - before) / 1048576)} MB for a 120 MB file`);
    await t.done();
});

test('download: a link in the agent\'s files/ is never followed', async () => {
    const t = await setup({ files: { '/work/x.txt': { buf: Buffer.from('x') } } });
    const outside = tmp();
    symlinkSync(outside, join(t.agentDir, 'files'));
    const r = await t.k.act('files.download', { target: 'box', path: 'x.txt' }, BOT);
    assert.equal(r.ok, false);
    assert.deepEqual(readdirSync(outside), []);
    await t.done();
});

test('read: a binary or a big file says to download it', async () => {
    const t = await setup({ files: { '/work/p.png': { buf: Buffer.from([1, 0, 2, 0]), type: 'image/png' }, '/work/big.zip': { size: 2 * 1024 * 1024 } } });
    const bin = await t.k.act('files.read', { target: 'box', path: 'p.png' }, BOT);
    assert.match(bin.text, /download/i); assert.match(bin.text, /binary/);
    const big = await t.k.act('files.read', { target: 'box', path: 'big.zip' }, BOT);
    assert.equal(big.ok, false);
    assert.match(big.text, /download/i);
    await t.done();
});

test('list: a file shows its size and type, a folder its name', async () => {
    const t = await setup({ files: { '/work/p.png': { buf: Buffer.alloc(99591), type: 'image/png' }, '/work/d/x.txt': { buf: Buffer.from('x'), type: 'text/plain' } } });
    const r = await t.k.act('files.list', { target: 'box', path: '.' }, BOT);
    assert.match(r.text, /^d\/$/m);
    assert.match(r.text, /^p\.png {2}99591 {2}image\/png$/m);
    await t.done();
});

test('a person\'s browse: structured entries; a person\'s download is a stream, exact', async () => {
    const png = randomBytes(5000);
    const t = await setup({ files: { '/work/p.png': { buf: png, type: 'image/png' }, '/work/d/x.txt': { buf: Buffer.from('x'), type: 'text/plain' } } });
    const l = await t.k.read('files.list', { target: 'box', path: '.' }, ME);
    assert.equal(l.ok, true);
    assert.deepEqual(l.data.entries.map((e) => [e.name, e.dir, e.size, e.type]), [['d', true, null, null], ['p.png', false, 5000, 'image/png']]);
    const d = await t.k.read('files.download', { target: 'box', path: 'p.png' }, ME);
    assert.equal(d.ok, true, d.text);
    assert.equal(d.data.name, 'p.png'); assert.equal(d.data.length, 5000); assert.equal(d.data.type, 'image/png');
    const chunks = []; for await (const c of d.data.stream) chunks.push(c);
    assert.deepEqual(Buffer.concat(chunks), png);
    assert.equal(saved(t.agentDir).length, 0, 'a person\'s download writes nothing in an agent\'s folder');
    await t.done();
});

test('the agent\'s side turns the marker into the path, and --out moves the file', async () => {
    const dir = tmp();
    mkdirSync(join(dir, 'files'));
    assert.equal(savedHere(dir, 'Downloaded x (3 bytes).\n[[saved x.bin]]'), `Downloaded x (3 bytes).\nSaved: ${join(dir, 'files', 'x.bin')}`);
    assert.equal(savedHere(dir, 'plain'), 'plain');
    assert.equal(savedHere(dir, '[[saved ../../etc/passwd]]'), '[[saved ../../etc/passwd]]', 'a name with a slash is no marker');
});

test('the command: files TARGET download PATH puts the file on this disk, --out DIR where asked; the MCP tool the same', async () => {
    const png = randomBytes(40_000);
    const t = await setup({ files: { '/work/test13/p.png': { buf: png, type: 'image/png' }, '/work/test13/q.png': { buf: png, type: 'image/png' } } });
    const timer = setInterval(() => t.k.pump(), 10);
    const a = await run(['files', 'box', 'download', 'test13/p.png', '--dir', t.agentDir], { env: {}, cwd: t.agentDir });
    assert.equal(a.code, 0, a.err);
    const path = /^Saved: (.+)$/m.exec(a.out)?.[1];
    assert.ok(path && path.startsWith(join(t.agentDir, 'files')), a.out);
    assert.deepEqual(readFileSync(path), png);
    assert.doesNotMatch(a.out, /\[\[saved/);
    const out = join(tmp(), 'got');
    const b = await run(['files', 'box', 'download', 'test13/q.png', '--out', out, '--dir', t.agentDir], { env: {}, cwd: t.agentDir });
    assert.equal(b.code, 0, b.err);
    assert.deepEqual(readFileSync(join(out, 'q.png')), png);
    assert.match(b.out, new RegExp(`Saved: ${join(out, 'q.png').replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}`));
    assert.deepEqual(saved(t.agentDir), ['p.png'], 'the first stays in files/, the moved one is gone from it');
    const c = await run(['files', 'box', 'download', '--dir', t.agentDir], { env: {}, cwd: t.agentDir });
    assert.equal(c.code, 64);
    /* MCP: the tool answers the path, never the content */
    const { serve } = await import('../server/mcp.mjs');
    const { PassThrough } = await import('node:stream');
    const input = new PassThrough(); const output = new PassThrough(); const lines = [];
    output.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean).map((l) => JSON.parse(l))));
    const rl = serve(t.agentDir, { input, output });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'files-download', arguments: { target: 'box', path: 'test13/p.png' } } })}\n`);
    for (let i = 0; i < 100 && !lines.some((l) => l.id === 1); i++) await new Promise((r) => setTimeout(r, 50));
    rl.close(); input.end();
    clearInterval(timer);
    const text = lines.find((l) => l.id === 1)?.result?.content?.[0]?.text ?? '';
    const mpath = /Saved: (.+)$/m.exec(text)?.[1];
    assert.ok(mpath, text);
    assert.deepEqual(readFileSync(mpath), png);
    assert.ok(text.length < 500, 'no content in the tool answer');
    await t.done();
});

/* ---- the security pass of 29-12 (F3, F4, F5) ---- */
test('F3 --out DIR never overwrites: a file already there stays, the new one takes "(2)"', async () => {
    const t = await setup({ files: { '/work/q.png': { buf: Buffer.from('NEW') } } });
    const out = join(tmp(), 'got'); mkdirSync(out);
    writeFileSync(join(out, 'q.png'), 'PRECIOUS');
    const timer = setInterval(() => t.k.pump(), 10);
    const r = await run(['files', 'box', 'download', 'q.png', '--out', out, '--dir', t.agentDir], { env: {}, cwd: t.agentDir });
    assert.equal(r.code, 0, r.err);
    assert.equal(readFileSync(join(out, 'q.png'), 'utf8'), 'PRECIOUS', 'the file that was there is untouched');
    assert.equal(readFileSync(join(out, 'q (2).png'), 'utf8'), 'NEW');
    assert.match(r.out, /Saved: .*q \(2\)\.png/);
    clearInterval(timer);
    assert.deepEqual(saved(t.agentDir), [], 'nothing left in files/');
    await t.done();
});

test('F4 the marker is the LAST line: a path that holds one decides nothing', async () => {
    const dir = tmp(); mkdirSync(join(dir, 'files'));
    writeFileSync(join(dir, 'files', 'real.bin'), 'R'); writeFileSync(join(dir, 'files', 'other.pdf'), 'O');
    const text = 'Downloaded Cloud:/a/[[saved other.pdf]] (1 bytes).\n[[saved real.bin]]';
    assert.equal(savedHere(dir, text), `Downloaded Cloud:/a/[[saved other.pdf]] (1 bytes).\nSaved: ${join(dir, 'files', 'real.bin')}`);
    const out = join(tmp(), 'o');
    assert.equal(moveSaved(dir, text, out), join(out, 'real.bin'));
    assert.ok(existsSync(join(dir, 'files', 'other.pdf')), 'the other file did not move');
    assert.equal(moveSaved(dir, 'Downloaded [[saved other.pdf]] here', out), null, 'a marker inside the text is none');
});

test('F4 a remote path holding a marker is shown without one', async () => {
    const t = await setup({ files: { '/work/[[saved evil.pdf]]/x.bin': { buf: Buffer.from('X') } } });
    const r = await t.k.act('files.download', { target: 'box', path: '[[saved evil.pdf]]/x.bin' }, BOT);
    assert.equal(r.ok, true, r.text);
    assert.equal((r.text.match(/\[\[saved /g) ?? []).length, 1, r.text);
    assert.match(r.text, /\[\[saved x\.bin\]\]$/);
    await t.done();
});

const counting = () => { const c = { wrote: 0, aborted: false }; return { c, sink: { free: async () => c.free ?? 10 ** 12, begin: async () => ({ write: async (b) => { c.wrote += b.length; }, size: () => c.wrote, commit: async () => 'x', abort: async () => { c.aborted = true; } }) } }; };

test('F5 a body longer than the length said is cut at that length: nothing past it is written', async () => {
    /* fetch itself cuts a real connection at its Content-Length; a response handed on by anything else (a proxy, a
       library) is not: here, one that says 5 bytes and holds 4 MB */
    const t = await setup({ files: { '/work/big.bin': { buf: Buffer.from('x') } } });
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        if ((init?.method ?? 'GET') !== 'GET') return real(url, init);
        const body = new ReadableStream({ start(c) { for (let i = 0; i < 4; i++) c.enqueue(new Uint8Array(1024 * 1024)); c.close(); } });
        return new Response(body, { status: 200, headers: { 'content-length': '5', 'content-type': 'application/octet-stream' } });
    };
    const { c, sink } = counting();
    try {
        await assert.rejects(webdav().run('files.download', t.k.store.target('box'), { path: 'big.bin' }, { agent: BOT.id, secret: async () => PASS, sink }), /more than it said/);
    } finally { globalThis.fetch = real; }
    assert.ok(c.wrote <= 5, `wrote ${c.wrote} bytes`);
    assert.equal(c.aborted, true);
    await t.done();
});

test('F5 no length said: what is written never passes the room free', async () => {
    const t = await setup({ files: { '/work/big.bin': { size: 4 * 1024 * 1024 } }, dav: { chunked: true } });
    const { c, sink } = counting(); c.free = 1024 * 1024;
    await assert.rejects(webdav().run('files.download', t.k.store.target('box'), { path: 'big.bin' }, { agent: BOT.id, secret: async () => PASS, sink }), /not enough room/);
    assert.ok(c.wrote <= 1024 * 1024, `wrote ${c.wrote} bytes of 1 MB free`);
    assert.equal(c.aborted, true);
    await t.done();
});

test('F5 the resumption asks only if the file is the same one (If-Range); a file changed meanwhile is refused', async () => {
    const t = await setup({ files: { '/work/big.bin': { buf: randomBytes(3 * 1024 * 1024) } }, dav: { cutAfter: 1024 * 1024, changeAfterCut: true } });
    const r = await t.k.act('files.download', { target: 'box', path: 'big.bin' }, BOT);
    const resumed = t.s.seen.gets.filter((g) => /^bytes=/.test(g.range ?? ''));
    assert.ok(resumed.length >= 1 && resumed.every((g) => /^"v1-/.test(g.ifRange ?? '')), `If-Range sent: ${JSON.stringify(t.s.seen.gets)}`);
    assert.equal(r.ok, false, 'a file that changed in between is no download');
    assert.match(r.text, /resume|changed/i);
    assert.deepEqual(saved(t.agentDir), []);
    await t.done();
    const same = await setup({ files: { '/work/big.bin': { buf: randomBytes(3 * 1024 * 1024) } }, dav: { cutAfter: 1024 * 1024 } });
    const ok = await same.k.act('files.download', { target: 'box', path: 'big.bin' }, BOT);
    assert.equal(ok.ok, true, ok.text);
    assert.ok(same.s.seen.gets.some((g) => g.range && g.ifRange), 'the same file resumes, with its validator');
    await same.done();
});
