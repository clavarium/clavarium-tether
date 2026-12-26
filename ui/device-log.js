/* READ A DEVICE'S SERIAL JOURNAL FROM THIS BROWSER: a device plugged into this computer
 * (or this Android phone or tablet) by USB is listened to for a few seconds, and what it
 * prints is said back to the agent as text, to diagnose it. Web Serial (Chrome, Edge), or
 * WebUSB where only that exists (Chrome on Android).
 *
 *   const r = await run(args, { root, words, serial })   // called from a click: the browser
 *                                                  // only lets a click choose a port
 *   args: { seconds: 5..120 (30), name }
 *   r:    { ok, text }                             // said back to the agent as it is
 *
 * READ ONLY: the port is opened at 115200 baud and only read. Nothing is written, and the
 * DTR/RTS lines are never set by this code (the browser or the system may still raise them
 * when the port opens: some boards restart then).
 *
 * What the agent gets is the last 200 lines, 24 KB at most, with the value after password,
 * pass, pwd, psk, key, token or secret masked (`journal`, also run again by the keeper).
 */

import { isLent, lend, openRefusal } from './usb-port.js';

export const SECONDS = Object.freeze([5, 120]);
export const SECONDS_DEFAULT = 30;
export const LINES_MAX = 200;
export const BYTES_MAX = 24 * 1024;
export const MASK = '⟨masqué⟩';

/* "password=abc", "psk: abc", {"api_key": "abc"}: the value goes, the name stays. */
const SECRET = /(password|passwd|passphrase|pass|pwd|psk|key|token|secret)((?:_?(?:hash|value))?["']?[ \t]*[=:][ \t]*)("[^"\n]*"|'[^'\n]*'|[^\s,;&}"']+)/gi;
export function redact(text) {
    return String(text ?? '').replace(SECRET, (m, k, sep, v) => `${k}${sep}${v[0] === '"' || v[0] === "'" ? `${v[0]}${MASK}${v[0]}` : MASK}`);
}

/* The text the agent gets: colours and control characters out, secrets masked, the last lines, bounded. */
export function journal(raw) {
    const clean = String(raw ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, (c) => (c === '\r' ? '\n' : ''));
    let lines = clean.split('\n').map((l) => redact(l.slice(0, 1000).trimEnd())).filter((l) => l.trim());
    lines = lines.slice(-LINES_MAX);
    let size = lines.reduce((n, l) => n + byteLength(l) + 1, -1);
    while (lines.length > 1 && size > BYTES_MAX) size -= byteLength(lines.shift()) + 1;
    let text = lines.join('\n');
    while (byteLength(text) > BYTES_MAX) text = text.slice(Math.ceil((byteLength(text) - BYTES_MAX) / 4) + 1);
    return text;
}
const byteLength = (s) => new TextEncoder().encode(s).length;

const WORDS = {
    'log-choose': 'Choose the device in the list.',
    'log-no-serial': 'Use Chrome or Edge to reach USB',
    'log-reading': 'Reading…',
    'log-done': 'Done',
    'log-no-device': 'No device chosen',
    'log-nothing': 'Nothing received: replug the device',
};

export async function run(args = {}, { root = null, words = {}, serial = null, tick = 1000, port: lent = undefined, expect = null } = {}) {
    const w = (k) => String(words[k] ?? WORDS[k] ?? k);
    const view = paneIn(root);
    const fail = (text, kind) => { view.line(text, true); return kind ? { ok: false, kind, text } : { ok: false, text }; };
    const seconds = args.seconds === undefined ? SECONDS_DEFAULT : Number(args.seconds);
    if (!Number.isInteger(seconds) || seconds < SECONDS[0] || seconds > SECONDS[1]) return fail(`seconds: a whole number from ${SECONDS[0]} to ${SECONDS[1]}`);
    let port; let reader; let opened = false;
    try {
        if (isLent(lent)) {
            const got = await lend(lent, expect);
            if (!got.port) return fail(got.text, got.kind);
            port = got.port;
        } else {
            serial ??= await (await import('./device-flash.js')).serialApi();
            if (!serial) return fail(w('log-no-serial'));
            view.line(w('log-choose'));
            port = await serial.requestPort();
        }
        try { await port.open({ baudRate: 115200 }); opened = true; } catch (error) {
            const r = isLent(lent) ? openRefusal(error) : null;
            if (r) { port = null; return fail(r.text, r.kind); }
            throw error;
        }
        view.line(w('log-reading'));
        reader = port.readable.getReader();
        const decoder = new TextDecoder();
        let raw = '';
        let over = false;
        const timer = setTimeout(() => { over = true; void reader.cancel().catch(() => {}); }, seconds * tick);
        try {
            while (!over) {
                const { value, done } = await reader.read();
                if (done) break;
                raw += decoder.decode(value, { stream: true });
                if (raw.length > 512 * 1024) raw = raw.slice(raw.indexOf('\n', raw.length - 256 * 1024) + 1);
            }
        } finally { clearTimeout(timer); }
        const text = journal(raw);
        if (!text) return fail(w('log-nothing'));
        view.line(w('log-done'));
        return { ok: true, text };
    } catch (error) {
        return fail(error?.name === 'NotFoundError' ? w('log-no-device') : String(error?.message ?? error));
    } finally {
        try { await reader?.cancel(); } catch { /* done */ }
        try { reader?.releaseLock(); } catch { /* released */ }
        try { if (opened) await port?.close(); } catch { /* closed already */ }
    }
}

/* The one line it draws. Without a root (tests, a host that draws its own), it draws nothing. */
function paneIn(root) {
    if (!root) return { line() {} };
    const text = document.createElement('p');
    text.className = 'tether-flash-line'; text.setAttribute('role', 'status');
    const box = document.createElement('div');
    box.className = 'tether-flash'; box.append(text);
    root.replaceChildren(box);
    return { line(t, bad = false) { text.textContent = t; text.classList.toggle('tether-flash-bad', bad); } };
}
