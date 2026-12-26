/* TALK TO A DEVICE FROM THIS BROWSER: a device plugged into this computer (or this Android
 * phone or tablet) by USB is sent the lines an agent proposed -- which a person SAW on a card
 * and approved, then started with a click -- and what it answers is said back to the agent
 * as text. Web Serial (Chrome, Edge), or WebUSB where only that exists (Chrome on Android).
 *
 *   const r = await run(args, { root, words, serial })   // called from a click
 *   args: { lines, seconds: 5..60 (10), name }
 *   r:    { ok, text }                                     // said back to the agent as it is
 *
 * A LINE is one of: a text (sent with a line end), { hex: "49 4d 50" } (these bytes, as they
 * are), { improv: { cmd, strings } } (an Improv serial command framed as the device expects;
 * never command 1, which carries a Wi-Fi password). At most 20 lines and 1024 bytes in all.
 *
 * Only the approved lines are written, one after the other (a short pause between them), then
 * the port is listened to for `seconds` after the last. The DTR/RTS lines are never set by this
 * code (the browser or the system may still raise them when the port opens: some boards
 * restart then). What the agent gets back is bounded and masked like a journal (device-log.js),
 * the device's Improv packets said in words.
 */
import { command, reader, result, TYPE, CMD, STATE } from './improv.js';
import { journal } from './device-log.js';
import { isLent, lend, openRefusal } from './usb-port.js';

export const LINES_MAX = 20;
export const BYTES_MAX = 1024;
export const LINE_CHARS = 200;
export const SECONDS = Object.freeze([5, 60]);
export const SECONDS_DEFAULT = 10;

const enc = new TextEncoder();
const bad = (m) => { throw new Error(m); };

/* The lines as bytes, each with how a person reads it. Refused whole at the first thing wrong, nothing sent short. */
export function plan(lines) {
    if (!Array.isArray(lines) || !lines.length) bad(`lines: a list of 1 to ${LINES_MAX} lines`);
    if (lines.length > LINES_MAX) bad(`lines: ${LINES_MAX} at most, got ${lines.length}`);
    let total = 0;
    const out = lines.map((x, i) => {
        const at = `line ${i + 1}`;
        let bytes; let shows;
        if (typeof x === 'string') {
            if (!x.trim()) bad(`${at} is empty`);
            if (x.length > LINE_CHARS) bad(`${at} is ${x.length} characters; ${LINE_CHARS} at most`);
            if (/[\u0000-\u001F\u007F]/.test(x)) bad(`${at} holds a control character: a text line is one line (use hex for raw bytes)`);
            bytes = enc.encode(`${x}\n`); shows = x;
        } else if (x && typeof x === 'object' && typeof x.hex === 'string' && Object.keys(x).length === 1) {
            const h = x.hex.replace(/\s+/g, '');
            if (!h || h.length % 2 || /[^0-9a-f]/i.test(h)) bad(`${at}: hex is pairs of 0-9 a-f`);
            if (h.length / 2 > 256) bad(`${at}: hex is 256 bytes at most`);
            bytes = Uint8Array.from(h.match(/../g), (b) => parseInt(b, 16)); shows = `hex ${h.match(/../g).join(' ')}`;
        } else if (x && typeof x === 'object' && x.improv && typeof x.improv === 'object' && Object.keys(x).length === 1) {
            const { cmd, strings = [] } = x.improv;
            if (!Number.isInteger(cmd) || cmd < 0 || cmd > 255) bad(`${at}: improv cmd is a whole number from 2 to 255`);
            if (cmd === CMD.WIFI) bad(`${at}: improv command 1 carries a Wi-Fi password: it is never sent through here`);
            if (cmd < 2) bad(`${at}: improv cmd is a whole number from 2 to 255`);
            if (!Array.isArray(strings) || strings.length > 8 || strings.some((s) => typeof s !== 'string')) bad(`${at}: improv strings is a list of up to 8 texts`);
            try { bytes = command(cmd, strings); } catch (e) { bad(`${at}: ${e.message}`); }
            shows = `improv ${cmd}${strings.length ? ` ${strings.join(' | ')}` : ''}`;
        } else bad(`${at} is a text, { hex } or { improv: { cmd, strings } }`);
        total += bytes.length;
        return { bytes, shows };
    });
    if (total > BYTES_MAX) bad(`lines: ${total} bytes; ${BYTES_MAX} bytes at most`);
    return out;
}

const WORDS = {
    'log-choose': 'Choose the device in the list.',
    'log-no-serial': 'Use Chrome or Edge to reach USB',
    'log-no-device': 'No device chosen',
    'talk-sending': 'Sending…',
    'talk-listening': 'Listening…',
    'talk-done': 'Done',
    'talk-silence': 'nothing received',
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/* The device's Improv packets taken out of what it sent, said in words. */
function unframe(bytes) {
    const packets = reader().push(bytes);
    const MAGIC = [73, 77, 80, 82, 79, 86];
    const keep = [];
    for (let i = 0; i < bytes.length;) {
        const len = bytes[i + 8];
        if (i + 10 <= bytes.length && MAGIC.every((m, k) => bytes[i + k] === m) && i + 10 + len <= bytes.length) { i += 10 + len; continue; }
        keep.push(bytes[i++]);
    }
    const lines = packets.map((p) => {
        if (p.bad) return 'improv: a packet with a wrong sum';
        if (p.type === TYPE.STATE) return `improv state ${p.data[0]}${p.data[0] === STATE.PROVISIONED ? ' (on a Wi-Fi)' : ''}`;
        if (p.type === TYPE.ERROR) return `improv error ${p.data[0]}`;
        if (p.type === TYPE.RESULT) { const r = result(p.data); return `improv result ${r.cmd}${r.strings.length ? `: ${r.strings.join(' | ')}` : ' (empty)'}`; }
        return `improv packet type ${p.type}`;
    });
    return { text: new TextDecoder().decode(Uint8Array.from(keep)), lines };
}

export async function run(args = {}, { root = null, words = {}, serial = null, tick = 1000, gap = 200, port: lent = undefined, expect = null } = {}) {
    const w = (k) => String(words[k] ?? WORDS[k] ?? k);
    const view = paneIn(root);
    const fail = (text, kind) => { view.line(text, true); return kind ? { ok: false, kind, text } : { ok: false, text }; };
    const seconds = args.seconds === undefined ? SECONDS_DEFAULT : Number(args.seconds);
    if (!Number.isInteger(seconds) || seconds < SECONDS[0] || seconds > SECONDS[1]) return fail(`seconds: a whole number from ${SECONDS[0]} to ${SECONDS[1]}`);
    let items;
    try { items = plan(args.lines); } catch (error) { return fail(error.message); }
    let port; let rd; let writer; let opened = false;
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
        rd = port.readable.getReader();
        const chunks = [];
        let size = 0;
        const reading = (async () => {
            for (;;) {
                const { value, done } = await rd.read();
                if (done) break;
                chunks.push(value); size += value.length;
                while (size > 512 * 1024 && chunks.length > 1) size -= chunks.shift().length;
            }
        })().catch(() => {});
        view.line(w('talk-sending'));
        writer = port.writable.getWriter();
        for (let i = 0; i < items.length; i++) {
            await writer.write(items[i].bytes);
            if (i < items.length - 1 && gap > 0) await new Promise((r) => { setTimeout(r, gap); });
        }
        view.line(w('talk-listening'));
        await new Promise((r) => { setTimeout(r, seconds * tick); });
        await rd.cancel().catch(() => {});
        await reading;
        const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let at = 0; for (const c of chunks) { all.set(c, at); at += c.length; }
        const got = unframe(all);
        const heard = journal([got.text, ...got.lines].join('\n'));
        const sent = `sent ${plural(items.length, 'line')}, ${plural(items.reduce((n, x) => n + x.bytes.length, 0), 'byte')}`;
        view.line(w('talk-done'));
        return { ok: true, text: heard ? `${sent}\n${heard}` : `${sent}; ${w('talk-silence')}` };
    } catch (error) {
        return fail(error?.name === 'NotFoundError' ? w('log-no-device') : String(error?.message ?? error));
    } finally {
        try { writer?.releaseLock(); } catch { /* released */ }
        try { await rd?.cancel(); } catch { /* done */ }
        try { rd?.releaseLock(); } catch { /* released */ }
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
