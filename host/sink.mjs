/* THE AGENT'S OWN DISK, where a downloaded file is written (files.download). A connector streams a file into
 * `sink.begin(name)`: chunk after chunk, never whole in memory, never as base64 in the tools' channel. The file
 * goes into the agent's folder, files/, under a temporary name, and takes its real one only once whole: a cut, a
 * full disk or a refusal leaves nothing behind. Two files with one name keep both. A link in the way is never
 * followed: files/ must be a real folder, and the file is made new (never over another one).
 *
 *   sink.free()          -> the bytes free on that disk
 *   sink.begin(name)     -> { write(chunk), size(), commit() -> the name it took, abort() }
 */
import { open, mkdir, lstat, link, unlink, rm, statfs } from 'node:fs/promises';
import { join, extname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';

/* A plain file name, from what a server calls the file: no folder, no control character, never hidden, never empty. */
export function plainName(given) {
    let n = basename(String(given ?? '').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim().replace(/^\.+/, '').trim();
    if (!n) n = 'download';
    if (Buffer.byteLength(n) > 180) {
        const ext = extname(n).slice(0, 20); const stem = n.slice(0, n.length - ext.length);
        let cut = stem.slice(0, 150); while (Buffer.byteLength(cut + ext) > 180) cut = cut.slice(0, -1);
        n = cut + ext;
    }
    return n;
}

export function sinkIn(dir) {
    const place = join(dir, 'files');
    async function ready() {
        await mkdir(dir, { recursive: true });
        let info = null;
        try { info = await lstat(place); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (info && (info.isSymbolicLink() || !info.isDirectory())) throw Object.assign(new Error('the files folder is not a plain folder'), { code: 'ELINK' });
        if (!info) await mkdir(place, { recursive: true });
    }
    return {
        async free() { await ready(); const s = await statfs(place); return Number(s.bavail) * Number(s.bsize); },
        async begin(name) {
            await ready();
            const want = plainName(name);
            const part = join(place, `.part-${randomUUID()}`);
            const fh = await open(part, 'wx');
            let size = 0; let closed = false;
            return {
                async write(chunk) { await fh.write(chunk, 0, chunk.length); size += chunk.length; },
                size: () => size,
                async commit() {
                    await fh.sync?.().catch(() => {});
                    await fh.close(); closed = true;
                    const ext = extname(want); const stem = want.slice(0, want.length - ext.length);
                    for (let i = 1; i < 1000; i++) {
                        const final = i === 1 ? want : `${stem} (${i})${ext}`;
                        try { await link(part, join(place, final)); await unlink(part); return final; } catch (e) { if (e.code !== 'EEXIST') throw e; }
                    }
                    throw new Error('too many files with that name');
                },
                async abort() { if (!closed) { try { await fh.close(); } catch { /* done */ } closed = true; } await rm(part, { force: true }); },
            };
        },
    };
}
