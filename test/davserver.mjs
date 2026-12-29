/* A REAL WebDAV server on a local port, for the tests that stream (files.download): Basic auth, PROPFIND (depth 0/1,
 * with type and size), GET with Content-Length, Range, or chunked; a connection that can be cut once after N bytes.
 * A file is bytes, or a generated one of any size (`{ size }`): never held whole, so a 600 MB file costs no memory here.
 * Nothing here names a real server: the host is localhost. */
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { posix } from 'node:path';

const BLOCK = 1 << 20;
const pattern = Buffer.alloc(BLOCK);
for (let i = 0; i < BLOCK; i++) pattern[i] = (i * 7 + (i >>> 8)) & 255;
/* The bytes [start, end) of a generated file: a pattern whose first 8 bytes of every block say the block's number. */
export function generated(start, end) {
    const out = Buffer.allocUnsafe(end - start);
    let pos = start;
    while (pos < end) {
        const block = Math.floor(pos / BLOCK);
        const inBlock = pos - block * BLOCK;
        const take = Math.min(BLOCK - inBlock, end - pos);
        const b = Buffer.from(pattern.subarray(inBlock, inBlock + take));
        for (let k = 0; k < 8; k++) { const at = k - inBlock; if (at >= 0 && at < take) b[at] = (block >>> (8 * (k % 4))) & 255; }
        b.copy(out, pos - start);
        pos += take;
    }
    return out;
}
export function generatedHash(size) {
    const h = createHash('sha256');
    for (let pos = 0; pos < size; pos += BLOCK) h.update(generated(pos, Math.min(size, pos + BLOCK)));
    return h.digest('hex');
}
const sizeOf = (f) => (f.buf ? f.buf.length : f.size);
const sliceOf = (f, a, b) => (f.buf ? f.buf.subarray(a, b) : generated(a, b));

export async function davServer({ user = 'alice', password = 'app-password-token-long-enough-to-mask', files = {}, ranges = true, chunked = false, cutAfter = null, cutTimes = 1, announce = null, changeAfterCut = false, etags = true } = {}) {
    const nodes = new Map([['/', { dir: true }]]);
    const put = (path, f) => { nodes.set(path, f); let d = posix.dirname(path); while (d !== '/' && !nodes.has(d)) { nodes.set(d, { dir: true }); d = posix.dirname(d); } };
    for (const [p, f] of Object.entries(files)) put(p, f.dir ? { dir: true } : f);
    const seen = { gets: [], cuts: 0 };
    /* a file's validator, as a real server gives (an ETag); `changeAfterCut`: the file is another one once the first cut has happened */
    const tagOf = (n) => `"v${n.v ?? 1}-${sizeOf(n)}"`;
    let cuts = cutTimes;
    const prop = (abs, n) => `<d:response><d:href>/dav${abs.split('/').map(encodeURIComponent).join('/')}${n.dir && abs !== '/' ? '/' : ''}</d:href><d:propstat><d:prop><d:resourcetype>${n.dir ? '<d:collection/>' : ''}</d:resourcetype>${n.dir ? '' : `<d:getcontentlength>${sizeOf(n)}</d:getcontentlength><d:getcontenttype>${n.type ?? 'application/octet-stream'}</d:getcontenttype>`}<d:getlastmodified>Mon, 28 Dec 2026 10:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    const server = createServer((req, res) => {
        const auth = req.headers.authorization ?? '';
        if (auth !== `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`) { res.writeHead(401); res.end('no'); return; }
        const url = new URL(req.url, 'http://localhost');
        let abs = url.pathname.split('/').map((s) => decodeURIComponent(s)).join('/');
        abs = abs.replace(/^\/dav/, '').replace(/\/+$/, '') || '/';
        const node = nodes.get(abs);
        if (req.method === 'PROPFIND') {
            if (!node) { res.writeHead(404); res.end(); return; }
            const parts = [prop(abs, node)];
            if (req.headers.depth !== '0' && node.dir) for (const k of nodes.keys()) if (k !== abs && posix.dirname(k) === abs) parts.push(prop(k, nodes.get(k)));
            res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' });
            res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${parts.join('')}</d:multistatus>`);
            return;
        }
        if (req.method === 'GET') {
            seen.gets.push({ abs, range: req.headers.range ?? null, encoding: req.headers['accept-encoding'] ?? null, ifRange: req.headers['if-range'] ?? null });
            if (!node) { res.writeHead(404); res.end(); return; }
            if (node.dir) { res.writeHead(405); res.end(); return; }
            const total = sizeOf(node);
            let start = 0; let status = 200;
            const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
            const ifRange = req.headers['if-range'];
            if (m && ranges && (!ifRange || ifRange === tagOf(node))) { start = Number(m[1]); status = 206; }
            const head = { 'content-type': node.type ?? 'application/octet-stream' };
            if (etags) head.etag = tagOf(node);
            if (status === 206) { head['content-range'] = `bytes ${start}-${total - 1}/${total}`; head['content-length'] = String(total - start); }
            else if (!chunked) head['content-length'] = String(announce ?? total);
            res.writeHead(status, head);
            let pos = start;
            const stopAt = cutAfter !== null && cuts > 0 && start === 0 ? cutAfter : total;
            const pump = () => {
                while (pos < stopAt) {
                    const end = Math.min(stopAt, pos + BLOCK);
                    const ok = res.write(sliceOf(node, pos, end));
                    pos = end;
                    if (!ok) { res.once('drain', pump); return; }
                }
                if (stopAt < total) { cuts--; seen.cuts++; if (changeAfterCut && node.buf) { node.buf = randomBytes(node.buf.length); node.v = (node.v ?? 1) + 1; } res.destroy(); return; }
                res.end();
            };
            pump();
            return;
        }
        res.writeHead(405); res.end();
    });
    await new Promise((r) => server.listen(0, 'localhost', r));
    const { port } = server.address();
    return { url: `http://localhost:${port}/dav`, user, password, seen, put, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
