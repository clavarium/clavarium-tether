/* THE VERBS: what an agent may ask of a target, shared by the command, the MCP
 * server and the keeper. One table, so the three never disagree on a name, on
 * which verbs only read, or on what a verb needs.
 *
 * A verb is the same across kinds wherever the action is the same: `files.read`
 * reads a file on a computer, over SSH or in an online folder alike. A kind is
 * reached by a connector; adding one adds only "how to connect".
 *
 * READS are what a target at level `watch` allows without asking: they change
 * nothing. Everything else ACTS.
 */

import * as TALK from '../ui/device-talk.js';

export const KINDS = ['computer', 'ssh', 'browser', 'files', 'screen', 'mail', 'calendar', 'contacts', 'device', 'voicebox', 'mcp'];
const SHELLS = ['computer', 'ssh'];
const FOLDERS = ['computer', 'ssh', 'files'];

/* Sizes an agent may send. What a target sends back is capped by its connector. */
export const COMMAND_MAX = 4000;
export const TEXT_MAX = 1_000_000;
/* The total base64 of a message's attachments (~22 MB of real files). Over it, the send is refused, not sent short. */
export const ATTACH_MAX = 30 * 1024 * 1024;
export const PATH_MAX = 1000;
/* A firmware handed over, as base64 (16 MB of image). */
/* A file set on a page's file input (browser.upload). */
export const UPLOAD_MAX = 25 * 1024 * 1024;
export const IMAGE_B64_MAX = Math.ceil(16 * 1024 * 1024 / 3) * 4;
/* What a voice box casts: a file of 20 MB at most, of a kind or an exact type the device plays. */
export const CAST_B64_MAX = Math.ceil(20 * 1024 * 1024 / 3) * 4;
const CAST_TYPE = /^(image|video|audio)(\/[a-z0-9.+-]{1,60})?$/;
export const WHY_MAX = 300;
/* The arguments of an external tool, as JSON: refused whole above this, never cut. */
export const TOOL_ARGS_MAX = 100_000;

/* name: { reads, kinds, needs: [arg names], done: false when declared only } */
export const VERBS = Object.freeze({
    targets: { reads: true, kinds: null, needs: [] },
    pending: { reads: true, kinds: null, needs: [] },
    /* What happened later to what the agent did (a mail returned...): read in its own folder. */
    notices: { reads: true, kinds: null, needs: [] },
    withdraw: { reads: true, kinds: null, needs: ['id'] },
    /* Autonomy for a while (leases.mjs): asked once of a person; ended by the agent when it is done. */
    lease: { reads: true, kinds: null, needs: ['why', 'minutes', 'estimate', 'lines'] },
    'lease.end': { reads: true, kinds: null, needs: [] },
    /* A change of one of the host's own settings, proposed (settings.mjs): checked against what the target accepts,
       always asked of a person, applied by its connector once approved -- whatever the agent's level on it. */
    propose: { reads: true, kinds: null, needs: ['target', 'item', 'values', 'why'] },
    /* Opening a terminal changes nothing: on a machine it joins its one shared console (console.mjs), which an
       agent at watch reads too. Typing in it acts. */
    'terminal.open': { reads: true, kinds: SHELLS, needs: [] },
    'terminal.read': { reads: true, kinds: SHELLS, needs: [] },
    'terminal.type': { reads: false, kinds: SHELLS, needs: ['text'] },
    'terminal.run': { reads: false, kinds: SHELLS, needs: ['command'] },
    'files.list': { reads: true, kinds: FOLDERS, needs: [] },
    'files.read': { reads: true, kinds: FOLDERS, needs: ['path'] },
    'files.search': { reads: true, kinds: FOLDERS, needs: ['text'] },
    /* Any file of an online folder, written onto the agent's own disk in a stream (never whole in memory, never as base64). */
    'files.download': { reads: true, kinds: ['files'], needs: ['path'] },
    'files.write': { reads: false, kinds: FOLDERS, needs: ['path', 'text'] },
    'files.move': { reads: false, kinds: FOLDERS, needs: ['from', 'to'] },
    'files.delete': { reads: false, kinds: FOLDERS, needs: ['path'] },
    /* The browser: tabs a person grants to an agent through the Tether extension.
       Reached by the `browser` connector, which the extension connects out to. */
    'browser.tabs': { reads: true, kinds: ['browser'], needs: [] },
    'browser.open': { reads: false, kinds: ['browser'], needs: ['url'] },
    'browser.shot': { reads: true, kinds: ['browser'], needs: [] },
    'browser.html': { reads: true, kinds: ['browser'], needs: [] },
    'browser.console': { reads: true, kinds: ['browser'], needs: [] },
    'browser.eval': { reads: false, kinds: ['browser'], needs: ['script'] },
    'browser.click': { reads: false, kinds: ['browser'], needs: [] },
    'browser.type': { reads: false, kinds: ['browser'], needs: ['text'] },
    'browser.key': { reads: false, kinds: ['browser'], needs: ['key'] },
    'browser.scroll': { reads: false, kinds: ['browser'], needs: [] },
    'browser.drag': { reads: false, kinds: ['browser'], needs: ['from', 'to'] },
    'browser.upload': { reads: false, kinds: ['browser'], needs: ['selector', 'file'] },
    /* THE SCREEN OF A MACHINE, A SLOT: these verbs and their rights are settled here,
       but Tether writes no engine for them. A host plugs one in (connectors: { screen }),
       speaking a standard such as VNC/RFB; without one, a screen target says its
       connector is off. See docs/protocol.md, "Plug in a screen engine". */
    /* A device plugged into a person's computer: done in that person's browser (connectors/device.mjs). */
    'device.flash': { reads: false, kinds: ['device'], needs: [] },
    /* Its serial journal, read in that browser: nothing written to the device. */
    'device.log': { reads: false, kinds: ['device'], needs: [] },
    /* Lines sent to it by its serial port, and what it answers: shown to a person, approved, run by a click. */
    'device.talk': { reads: false, kinds: ['device'], needs: ['lines'] },
    /* A voice box in a room (an application's own device): its volume, an alert it sounds. */
    'voicebox.volume': { reads: false, kinds: ['voicebox'], needs: ['level'] },
    'voicebox.alert': { reads: false, kinds: ['voicebox'], needs: [] },
    'voicebox.update': { reads: false, kinds: ['voicebox'], needs: [] },
    'voicebox.play': { reads: false, kinds: ['voicebox'], needs: [] },
    'voicebox.listen': { reads: false, kinds: ['voicebox'], needs: ['url'] },
    'voicebox.stop': { reads: false, kinds: ['voicebox'], needs: [] },
    'voicebox.speak': { reads: false, kinds: ['voicebox'], needs: ['text'] },
    /* What it can cast to on its Wi-Fi (screens, speakers, groups), and something shown or played on one of them. */
    /* Its log lines, read from the application: the last N (1 to 400). */
    'voicebox.log': { reads: true, kinds: ['voicebox'], needs: [] },
    'voicebox.cast-find': { reads: true, kinds: ['voicebox'], needs: [] },
    'voicebox.cast': { reads: false, kinds: ['voicebox'], needs: ['device'] },
    'screen.shot': { reads: true, kinds: ['screen'], needs: [] },
    'screen.move': { reads: false, kinds: ['screen'], needs: ['x', 'y'] },
    'screen.click': { reads: false, kinds: ['screen'], needs: [] },
    'screen.drag': { reads: false, kinds: ['screen'], needs: ['from', 'to'] },
    'screen.scroll': { reads: false, kinds: ['screen'], needs: [] },
    'screen.type': { reads: false, kinds: ['screen'], needs: ['text'] },
    'screen.key': { reads: false, kinds: ['screen'], needs: ['key'] },
    /* MAIL (and later agenda, contacts): a mailbox reached by the keeper over IMAP
       with a token the agent never holds. Reads at level watch; send/move/flag act. */
    'mail.list': { reads: true, kinds: ['mail'], needs: [] },
    'mail.read': { reads: true, kinds: ['mail'], needs: ['uid'] },
    'mail.source': { reads: true, kinds: ['mail'], needs: ['uid'] },
    /* A mail found by its reference (mail:TARGET/MESSAGE-ID), in whatever folder it is now: its raw source. */
    'mail.open': { reads: true, kinds: ['mail'], needs: ['ref'] },
    'mail.attachment': { reads: true, kinds: ['mail'], needs: ['uid', 'which'] },
    'mail.search': { reads: true, kinds: ['mail'], needs: ['text'] },
    'mail.move': { reads: false, kinds: ['mail'], needs: ['uid', 'mailbox'] },
    'mail.flag': { reads: false, kinds: ['mail'], needs: ['uid', 'flag'] },
    'mail.delete': { reads: false, kinds: ['mail'], needs: ['uid'] },
    'mail.send': { reads: false, kinds: ['mail'], needs: ['to', 'subject', 'body'] },
    'mail.reply': { reads: false, kinds: ['mail'], needs: ['uid', 'body'] },
    'mail.forward': { reads: false, kinds: ['mail'], needs: ['uid', 'to'] },
    'calendar.list': { reads: true, kinds: ['calendar'], needs: [] },
    'calendar.calendars': { reads: true, kinds: ['calendar'], needs: [] },
    'calendar.read': { reads: true, kinds: ['calendar'], needs: ['id'] },
    'calendar.freebusy': { reads: true, kinds: ['calendar'], needs: ['who'] },
    'calendar.create': { reads: false, kinds: ['calendar'], needs: ['title', 'start', 'end'] },
    'calendar.attach': { reads: false, kinds: ['calendar'], needs: ['id', 'attach'] },
    'calendar.detach': { reads: false, kinds: ['calendar'], needs: ['id', 'which'] },
    'calendar.delete': { reads: false, kinds: ['calendar'], needs: ['id'] },
    'calendar.respond': { reads: false, kinds: ['calendar'], needs: ['id', 'answer'] },
    'calendar.update': { reads: false, kinds: ['calendar'], needs: ['id'] },
    'calendar.categories': { reads: true, kinds: ['calendar'], needs: [] },
    'calendar.category-add': { reads: false, kinds: ['calendar'], needs: ['name'] },
    'calendar.category-rename': { reads: false, kinds: ['calendar'], needs: ['name'] },
    'calendar.category-delete': { reads: false, kinds: ['calendar'], needs: ['name'] },
    'contacts.list': { reads: true, kinds: ['contacts'], needs: [] },
    'contacts.search': { reads: true, kinds: ['contacts'], needs: ['text'] },
    'contacts.read': { reads: true, kinds: ['contacts'], needs: ['id'] },
    'contacts.create': { reads: false, kinds: ['contacts'], needs: [] },
    'contacts.update': { reads: false, kinds: ['contacts'], needs: ['id'] },
    'contacts.delete': { reads: false, kinds: ['contacts'], needs: ['id'] },
    'contacts.attach': { reads: false, kinds: ['contacts'], needs: ['id', 'attach'] },
    /* A TOOL OF AN EXTERNAL MCP SERVER, called by the keeper with a key the agent never holds.
       Not a read by its verb: whether it is asked depends on the tool's class (rights.mjs, toolDecide). */
    'mcp.call': { reads: false, kinds: ['mcp'], needs: ['tool'] },
});

export class Refused extends Error {}
export const no = (why) => { throw new Refused(why); };

const NOT_SHOWN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁩﻿]/gu;
export const oneLine = (text, max) => String(text ?? '').replace(/\r/g, '').replace(NOT_SHOWN, '').replace(/\s+/g, ' ').trim().slice(0, max);

export const isVerb = (verb) => Object.hasOwn(VERBS, verb);

/* A MAIL REFERENCE, the same whoever cites it (an agent, a card, a page):
 *
 *      mail:TARGET/MESSAGE-ID[?in=FOLDER&uid=N]
 *
 * TARGET is the Tether target's id; MESSAGE-ID the message's own Message-ID, without its <>, encoded as in
 * an address. It does not depend on the provider and survives a move to another folder (an IMAP uid and a
 * Graph id do not). `in` and `uid` are hints, where it was seen: tried first, checked against the
 * Message-ID, never trusted alone. */
export const MAIL_REF_MAX = 2000;
const bareId = (id) => String(id ?? '').trim().replace(/^<|>$/g, '').trim();
export function mailRef(target, messageId, { folder, uid } = {}) {
    const id = bareId(messageId); const t = String(target ?? '').trim();
    if (!id || !t || /[\s/?#]/.test(t) || /[\s<>]/.test(id)) return '';
    const hint = new URLSearchParams();
    if (folder) hint.set('in', String(folder));
    if (uid !== undefined && uid !== null && uid !== '') hint.set('uid', String(uid));
    const ref = `mail:${t}/${encodeURIComponent(id)}${hint.size ? `?${hint}` : ''}`;
    return ref.length > MAIL_REF_MAX ? `mail:${t}/${encodeURIComponent(id)}` : ref;
}
/* HOW THE PERSON OPENS IT (14-12): a Markdown link ready to copy, [Subject](mail:...), given beside each ref, so an AI
   that speaks of a mail links it rather than making the person ask for it again. Brackets and lines of the subject
   are made harmless; no ref, no link. */
export function mailLink(subject, ref) {
    if (!ref) return '';
    const s = oneLine(subject, 120).replace(/[[\]]/g, (c) => (c === '[' ? '(' : ')')) || 'the mail';
    return `[${s}](${ref})`;
}
/* A reference read back: { target, messageId: '<...>', folder?, uid? }, or null when it is not one. */
export function readMailRef(text) {
    const m = /^mail:([^/\s?#]{1,100})\/([^?\s#]{1,1000})(?:\?([^\s#]*))?$/.exec(String(text ?? '').trim());
    if (!m) return null;
    let id;
    try { id = bareId(decodeURIComponent(m[2])); } catch { return null; }
    if (!id || /[\s<>\r\n\0]/.test(id)) return null;
    const hint = new URLSearchParams(m[3] ?? '');
    const folder = hint.get('in') ?? ''; const uid = hint.get('uid') ?? '';
    return { target: m[1], messageId: `<${id}>`, ...(folder && !/[\r\n\0]/.test(folder) ? { folder } : {}), ...(uid && uid.length <= 1024 ? { uid } : {}) };
}
export const reads = (verb) => VERBS[verb]?.reads === true;

/* A date argument (mail since/before, calendar from/to) as a Date, or undefined
   if absent. Accepts a day (2026-01-31) or a full ISO instant. */
export function asDate(v, name) {
    if (v === undefined || v === null || v === '') return undefined;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) no(`${name} must be a date like 2026-01-31`);
    return d;
}

/* A verb's arguments, checked and cleaned: what the keeper works with. */
export function check(verb, a = {}) {
    if (!isVerb(verb)) no(`there is no verb ${oneLine(verb, 40)}`);
    const v = VERBS[verb];
    const out = {};
    /* A mail reference names its target: the target may be left out, never given another one. */
    if (verb === 'mail.open') {
        const r = readMailRef(a.ref);
        if (!r) no('ref is a mail reference, like mail:TARGET/MESSAGE-ID (as mail.list, mail.search or mail.read give it)');
        if (a.target !== undefined && a.target !== null && a.target !== '' && oneLine(a.target, 100) !== r.target) no(`this reference is of the target ${r.target}, not ${oneLine(a.target, 100)}`);
        a = { ...a, target: r.target };
    }
    if (v.kinds) { out.target = oneLine(a.target, 100); if (!out.target) no('say which target'); }
    /* What the agent writes is kept whole or refused, never cut in the middle: told its length and
       the limit, it shortens and asks again (the "why" is what a person reads before deciding). */
    const tooLong = (k, n, max) => no(`${k} is ${n} characters; ${max} at most -- nothing was done: shorten it and ask again`);
    const why = oneLine(a.why, Infinity); if (why.length > WHY_MAX) tooLong('why', why.length, WHY_MAX); if (why) out.why = why;
    /* keep: the text whole (a body). exact: a name of a file, kept character for character (no space folded or trimmed,
       a tab stays a tab), refused if it holds a control character other than the tab. */
    const str = (k, max, keep = false, exact = false) => {
        if (a[k] === undefined || a[k] === null) return;
        if (exact && /[\u0000-\u0008\u000A-\u001F\u007F]/.test(String(a[k]))) no(`${k} holds a control character: a file name has none`);
        const s = keep || exact ? String(a[k]) : oneLine(a[k], Infinity);
        if (s.length > max) tooLong(k, s.length, max);
        out[k] = s;
    };
    /* Which granted tab a browser verb acts on (optional: none means the agent's active one). */
    const tab = () => { if (a.tab !== undefined && a.tab !== null && a.tab !== '') out.tab = typeof a.tab === 'number' ? Math.trunc(a.tab) : oneLine(a.tab, 100); };
    /* Event categories: a clean list, up to 25, each short. An empty list is kept
       (it clears the categories on an update); undefined leaves them untouched. */
    const cats = () => { if (a.categories === undefined || a.categories === null) return; out.categories = (Array.isArray(a.categories) ? a.categories : [a.categories]).map((c) => oneLine(c, 200)).filter(Boolean).slice(0, 25); };
    /* A file's base64 is never cut: over its limit it is refused as too large, never "shorten it" (loop 38). */
    const file = (k, maxBytes) => {
        if (a[k] === undefined || a[k] === null) return;
        const b64 = String(a[k]).replace(/\s+/g, '');
        const bytes = Math.floor(b64.length * 3 / 4);
        if (bytes > maxBytes) no(`the file is too large (${Math.round(bytes / 1024)} KB; ${Math.round(maxBytes / 1024)} KB at most here) -- nothing was done; never cut its base64 (it would be broken)`);
        out[k] = b64;
    };
    /* An acting browser verb's pauses, in ms (0-2000): the extension's own, a little random, by default. */
    const pace = () => { if (a.delay !== undefined && a.delay !== null && a.delay !== '') { const n = Number(a.delay); if (!Number.isFinite(n) || n < 0) no('delay is a number of milliseconds'); out.delay = Math.min(2000, Math.trunc(n)); } };
    const num = (k) => { if (a[k] !== undefined && a[k] !== null && a[k] !== '') { const n = Number(a[k]); if (Number.isFinite(n)) out[k] = Math.trunc(n); } };
    switch (verb) {
        case 'terminal.read': if (a.lines !== undefined) out.lines = Math.max(1, Math.min(2000, Math.trunc(Number(a.lines)) || 0)); break;
        case 'terminal.type': str('text', COMMAND_MAX, true); out.enter = a.enter === true; break;
        case 'terminal.run':
            str('command', COMMAND_MAX);
            if (a.timeout !== undefined) { const t = Number(a.timeout); if (!(t > 0)) no('timeout is a number of seconds'); out.timeout = Math.min(600, t); }
            break;
        case 'files.list': str('path', PATH_MAX, false, true); if (!out.path) out.path = '.'; break;
        case 'files.read': case 'files.download': case 'files.delete': str('path', PATH_MAX, false, true); break;
        case 'files.search': str('path', PATH_MAX, false, true); if (!out.path) out.path = '.'; str('text', 200, false, true); break;
        case 'files.write': str('path', PATH_MAX, false, true); str('text', TEXT_MAX, true); break;
        case 'files.move': str('from', PATH_MAX, false, true); str('to', PATH_MAX, false, true); break;
        case 'device.flash': {
            str('firmware', PATH_MAX); str('name', 60); str('room', 40);
            if (a.image !== undefined && a.image !== null) { const b64 = String(a.image).replace(/\s+/g, ''); if (b64.length > IMAGE_B64_MAX) tooLong('image', b64.length, IMAGE_B64_MAX); out.image = b64; }
            if (a.pair === true) out.pair = true;
            if (a.wifi === false) out.wifi = false;
            if (a.app && typeof a.app === 'object') out.app = { url: oneLine(a.app.url, 200), room: oneLine(a.app.room ?? '', 40), code: oneLine(a.app.code, 20) };
            break;
        }
        case 'device.log': {
            const n = a.seconds === undefined || a.seconds === null || a.seconds === '' ? 30 : Number(a.seconds);
            if (!Number.isInteger(n) || n < 5 || n > 120) no('seconds is a whole number from 5 to 120');
            out.seconds = n; str('name', 60);
            break;
        }
        case 'device.talk': {
            const n = a.seconds === undefined || a.seconds === null || a.seconds === '' ? undefined : Number(a.seconds);
            if (n !== undefined && (!Number.isInteger(n) || n < TALK.SECONDS[0] || n > TALK.SECONDS[1])) no(`seconds is a whole number from ${TALK.SECONDS[0]} to ${TALK.SECONDS[1]}`);
            try { TALK.plan(a.lines); } catch (e) { no(e.message.startsWith('lines') ? e.message : `lines: ${e.message}`); }
            out.lines = JSON.parse(JSON.stringify(a.lines));
            if (n !== undefined) out.seconds = n;
            str('name', 60);
            break;
        }
        case 'voicebox.volume': { const n = Math.round(Number(a.level)); if (!Number.isFinite(n) || n < 0 || n > 100) no('level is a number from 0 to 100'); out.level = n; break; }
        case 'voicebox.alert': str('text', 300); break;
        case 'voicebox.speak': str('text', 300); break;
        case 'voicebox.listen': {
            const u = String(a.url ?? '').trim();
            if (!/^https?:\/\/[^\s]{3,2000}$/.test(u)) no('url: an http(s) address of a sound -- a radio stream, a podcast episode, a music file, a playlist (.m3u, .pls)');
            out.url = u; str('name', 120);
            break;
        }
        case 'voicebox.play': {
            const b64 = String(a.image ?? '').replace(/\s+/g, '');
            if (!b64) no('give the sound: a .wav file of your machine (path)');
            if (b64.length > 8 * 1024 * 1024) tooLong('sound', b64.length, 8 * 1024 * 1024);
            out.image = b64;
            break;
        }
        case 'voicebox.log':
            if (a.lines !== undefined && a.lines !== null && a.lines !== '') {
                const n = Number(a.lines);
                if (!Number.isInteger(n) || n < 1 || n > 400) no('lines is a whole number from 1 to 400');
                out.lines = n;
            }
            break;
        case 'voicebox.cast-find': break;
        case 'voicebox.cast': {
            str('device', 200);
            if (!out.device) no('device: its id, from voicebox-cast-find');
            const t = oneLine(a.type, 100).toLowerCase();
            if (t && !CAST_TYPE.test(t)) no('type: image, video or audio (or its exact type, e.g. image/png, video/mp4, audio/mpeg)');
            if (t) out.type = t;
            const b64 = String(a.image ?? '').replace(/\s+/g, '');
            const u = String(a.url ?? '').trim();
            if (b64 && u) no('give a file (path) or a url, not both');
            if (b64) { if (b64.length > CAST_B64_MAX) no(`the file is too large (${Math.round(b64.length * 3 / 4 / 1024 / 1024)} MB; 20 MB at most) -- give a url instead`); out.image = b64; }
            else if (u) { if (!/^https?:\/\/[^\s]{3,500}$/.test(u)) no('url: an http(s) address under 500 characters, one the device can fetch'); out.url = u; }
            else no('give what to show: a file of your machine (path) or an http(s) url');
            if (!out.type && !out.image) no('type: image, video or audio');
            break;
        }
        case 'voicebox.update': {
            str('version', 40);
            const b64 = String(a.image ?? '').replace(/\s+/g, '');
            if (!b64) no('give the firmware: a file of your machine (path), the program alone, not a merged image');
            if (b64.length > IMAGE_B64_MAX) tooLong('image', b64.length, IMAGE_B64_MAX);
            out.image = b64;
            break;
        }
        case 'browser.tabs': break;
        case 'browser.open': tab(); str('url', PATH_MAX); break;
        case 'browser.shot': tab(); break;
        case 'browser.html': tab(); str('selector', PATH_MAX); if (a.readable === true || a.readable === 'true') out.readable = true; break;
        case 'browser.console': tab(); if (a.lines !== undefined) out.lines = Math.max(1, Math.min(1000, Math.trunc(Number(a.lines)) || 0)); break;
        case 'browser.eval': tab(); str('script', COMMAND_MAX, true); break;
        case 'browser.click':
            tab(); pace(); str('selector', PATH_MAX); num('x'); num('y');
            if (a.button) out.button = oneLine(a.button, 10);
            if (out.selector === undefined && (out.x === undefined || out.y === undefined)) no('click needs a selector or x and y');
            break;
        case 'browser.type': tab(); pace(); str('text', COMMAND_MAX, true); str('selector', PATH_MAX); if (a.fast === true || a.fast === 'true') out.fast = true; break;
        case 'browser.key': tab(); pace(); str('key', 60); str('selector', PATH_MAX); break;
        case 'browser.scroll': tab(); pace(); num('dx'); num('dy'); str('selector', PATH_MAX); break;
        case 'browser.drag': tab(); pace(); str('from', PATH_MAX); str('to', PATH_MAX); break;
        /* A file of the agent's, handed over as base64 (MCP: a path, read on its side), set on a file input in the person's tab. */
        case 'browser.upload': {
            tab(); str('selector', PATH_MAX); str('name', 200); str('mime', 100);
            if (a.file === undefined && a.image !== undefined) a = { ...a, file: a.image };
            file('file', UPLOAD_MAX);
            if (out.name === undefined) out.name = 'file';
            break;
        }
        /* The screen of a machine: coordinates are numbers, a drag's ends are points
           like "12,40", a key is a name or chord. The engine clamps to the screen. */
        case 'screen.shot': break;
        case 'screen.move': num('x'); num('y'); break;
        case 'screen.click': num('x'); num('y'); if (a.button) out.button = oneLine(a.button, 10); break;
        case 'screen.drag': str('from', 100); str('to', 100); break;
        case 'screen.scroll': num('dx'); num('dy'); break;
        case 'screen.type': str('text', COMMAND_MAX, true); break;
        case 'screen.key': str('key', 60); break;
        case 'mail.list': str('mailbox', 200); str('since', 64); str('before', 64); break;
        case 'mail.read': str('uid', 1024); str('mailbox', 200); break;
        case 'mail.source': str('uid', 1024); str('mailbox', 200); break;
        case 'mail.open': str('ref', MAIL_REF_MAX); break;
        case 'mail.attachment': str('uid', 1024); str('which', 400); str('mailbox', 200); break;
        case 'mail.search': str('text', 400); str('mailbox', 200); break;
        case 'mail.move': str('uid', 1024); str('mailbox', 200); str('from', 200); break;
        case 'mail.flag': str('uid', 1024); str('flag', 40); str('mailbox', 200); break;
        case 'mail.delete': str('uid', 1024); str('mailbox', 200); break;
        case 'mail.send': case 'mail.reply': case 'mail.forward': {
            if (verb !== 'mail.send') { str('uid', 1024); str('mailbox', 200); }
            if (verb !== 'mail.reply') str('to', 1000);
            if (verb === 'mail.send') str('subject', 400);
            if (verb === 'mail.reply' && (a.all === true || a.all === 'true')) out.all = true;
            if (verb === 'mail.forward') str('keep', 1000);
            str('body', TEXT_MAX, true); str('cc', 1000); str('bcc', 1000); file('attach', Math.floor(ATTACH_MAX * 3 / 4)); str('attachName', 200);
            /* The one-file shorthand keeps the same promise as the list: a file with no bytes is refused (loop 20). */
            if (out.attach !== undefined && !out.attach.trim()) no(`${out.attachName || 'attach'}: no bytes -- nothing was done: give the file's base64`);
            if (a.format !== undefined && a.format !== null && a.format !== '') {
                const f = oneLine(a.format, 20).toLowerCase();
                if (f !== 'markdown' && f !== 'text') no('format is markdown (the default) or text');
                out.format = f;
            }
            if (a.draft === true || a.draft === 'true') out.draft = true;
            str('at', 64);
            if (a.signature === false || a.signature === 'false') out.signature = false;
            /* Anything else than a list is refused, never ignored with the files left out (loop 51). */
            if (a.attachments !== undefined && a.attachments !== null && !Array.isArray(a.attachments)) no('attachments is a list of { name, bytes } -- nothing was done');
            if (Array.isArray(a.attachments)) {
                let total = 0;
                /* More than kept: refused whole, never some dropped in silence (#51). */
                if (a.attachments.length > 50) no(`${a.attachments.length} attachments; 50 at most -- nothing was done: send them in several mails`);
                const files = a.attachments.map((f) => ({ name: oneLine(f?.name, 200) || 'attachment', bytes: String(f?.bytes ?? '') }));
                /* Files go all, or nothing is sent: an empty one is refused, never dropped in silence (loop 5). */
                const empty = files.filter((f) => !f.bytes.trim()).map((f) => f.name);
                if (empty.length) no(`${empty.join(', ')}: no bytes -- nothing was done: give each file's base64`);
                for (const f of files) total += f.bytes.length;
                if (total > ATTACH_MAX) no(`the attachments are too large to send together (over ${Math.round(ATTACH_MAX / 1024 / 1024)} MB of files)`);
                if (files.length) out.attachments = files;
            }
            /* Both forms given: the one file joins the list, never dropped in silence (loop 32). */
            if (out.attach !== undefined && Array.isArray(out.attachments)) {
                out.attachments = [...out.attachments, { name: out.attachName || 'attachment', bytes: out.attach }];
                if (out.attachments.reduce((k, f) => k + f.bytes.length, 0) > ATTACH_MAX) no(`the attachments are too large to send together (over ${Math.round(ATTACH_MAX / 1024 / 1024)} MB of files)`);
                delete out.attach; delete out.attachName;
            }
            break;
        }
        case 'withdraw': str('id', 100); str('reason', 300); break;
        case 'lease': num('minutes'); num('estimate'); if (Array.isArray(a.lines)) out.lines = a.lines.slice(0, 50); break;
        case 'lease.end': break;
        case 'propose': {
            out.target = oneLine(a.target, 100); if (!out.target) no('say which target');
            str('item', 40);
            const v = a.values ?? {};
            if (!v || typeof v !== 'object' || Array.isArray(v)) no('values is an object: {"field": "value"}');
            out.values = Object.fromEntries(Object.entries(v).slice(0, 12).map(([k, x]) => [oneLine(k, 40), typeof x === 'number' ? x : oneLine(x, 200)]));
            if (a.for !== undefined && a.for !== null && a.for !== '') str('for', 10);
            break;
        }
        case 'notices': if (a.all === true || a.all === 'true') out.all = true; break;
        case 'calendar.list': str('from', 64); str('to', 64); str('category', 200); str('calendar', 1024); break;
        case 'calendar.category-add': str('name', 200); str('color', 40); break;
        case 'calendar.category-rename': str('name', 200); str('to', 200); str('color', 40); break;
        case 'calendar.category-delete': str('name', 200); break;
        case 'calendar.read': str('id', 1024); str('calendar', 1024); break;
        case 'calendar.freebusy': str('who', 2000); str('from', 64); str('to', 64); break;
        case 'calendar.create': str('title', 400); str('start', 64); str('end', 64); str('where', 400); str('notes', TEXT_MAX, true); str('with', 1000); str('online', 20); cats(); str('calendar', 1024); break;
        case 'calendar.attach': str('id', 1024); file('attach', 5 * 1024 * 1024); str('attachName', 200); if (a.share === true || a.share === 'true') out.share = true; str('calendar', 1024); break;
        case 'calendar.detach': str('id', 1024); str('which', 400); str('calendar', 1024); break;
        case 'calendar.delete': str('id', 1024); str('calendar', 1024); break;
        case 'calendar.respond': str('id', 1024); str('answer', 40); str('comment', 400); break;
        case 'calendar.update': str('id', 1024); str('title', 400); str('start', 64); str('end', 64); str('where', 400); str('notes', TEXT_MAX, true); str('with', 1000); str('online', 20); cats(); str('calendar', 1024); break;
        case 'contacts.attach': str('id', 1024); file('attach', 4 * 1024 * 1024); str('attachName', 200); break;
        case 'contacts.search': str('text', 200); break;
        case 'contacts.read': str('id', 1024); break;
        case 'contacts.create': str('name', 200); str('email', 200); str('phone', 60); break;
        case 'contacts.update': str('id', 1024); str('name', 200); str('email', 200); str('phone', 60); str('type', 20); break;
        case 'contacts.delete': str('id', 1024); break;
        case 'mcp.call': {
            str('tool', 200);
            const given = a.arguments ?? {};
            if (!given || typeof given !== 'object' || Array.isArray(given)) no('arguments is an object of the tool\'s arguments -- nothing was done');
            let json;
            try { json = JSON.stringify(given); } catch { no('the arguments cannot be sent as JSON -- nothing was done'); }
            if (json.length > TOOL_ARGS_MAX) no(`the arguments are ${json.length} characters as JSON; ${TOOL_ARGS_MAX} at most -- nothing was done`);
            out.arguments = JSON.parse(json);
            break;
        }
        default: for (const k of v.needs) str(k, COMMAND_MAX, true);
    }
    for (const k of v.needs) if (out[k] === undefined || out[k] === '') no(`${verb} needs ${k}`);
    return out;
}

/* The one line that says what is asked: what a person approves, and what the
 * journal keeps. A file's content is never in it: its size is. */
export function detail(verb, a = {}) {
    switch (verb) {
        case 'propose': return `${a.item} ${Object.entries(a.values ?? {}).map(([k, v]) => `${k}=${v}`).join(' ')}${a.for ? ` for ${a.for}` : ''}`.trim();
        case 'terminal.run': return a.command;
        case 'terminal.type': return `${a.text}${a.enter ? '⏎' : ''}`;
        case 'terminal.open': case 'terminal.read': return '';
        case 'files.write': return `${a.path} (${Buffer.byteLength(a.text ?? '')} bytes)`;
        case 'files.move': return `${a.from} → ${a.to}`;
        case 'files.search': return `${a.path}: ${a.text}`;
        case 'files.list': case 'files.read': case 'files.download': case 'files.delete': return a.path;
        case 'browser.open': return a.url;
        case 'browser.eval': return a.script;
        case 'browser.html': return a.selector ?? '';
        case 'browser.click': return a.selector ?? (a.x !== undefined ? `${a.x},${a.y}` : 'click');
        case 'browser.type': return a.selector ? `${a.selector}: ${a.text}` : a.text;
        case 'browser.key': return a.selector ? `${a.selector}: ${a.key}` : a.key;
        case 'browser.scroll': return `${a.dx ?? 0},${a.dy ?? 0}`;
        case 'browser.drag': return `${a.from} → ${a.to}`;
        case 'browser.upload': return `${a.selector}: ${a.name ?? 'file'} (${Math.floor(String(a.file ?? '').length * 3 / 4)} bytes)`;
        case 'voicebox.volume': return `volume ${a.level}`;
        case 'voicebox.alert': return a.text ?? 'alert';
        case 'voicebox.listen': return a.name ? `${a.name} (${a.url})` : a.url;
        case 'voicebox.stop': return 'stop what it plays';
        case 'voicebox.speak': return `say aloud: ${a.text ?? ''}`;
        case 'voicebox.play': return `a sound (${Math.round(String(a.image ?? '').length * 3 / 4 / 1024)} KB)`;
        case 'voicebox.log': return `its last ${a.lines ?? 100} log lines`;
        case 'voicebox.cast-find': return 'what it can cast to';
        case 'voicebox.cast': return `cast to ${a.device ?? ''}: ${a.url ?? `a file (${Math.round(String(a.image ?? '').length * 3 / 4 / 1024)} KB)`}${a.type ? `, ${a.type}` : ''}`;
        case 'voicebox.update': return `firmware ${a.version ?? ''} (${Math.round(String(a.image ?? '').length * 3 / 4 / 1024)} KB)`.replace('  ', ' ');
        case 'device.talk': return `${a.name ? `${a.name}: ` : ''}send ${(a.lines ?? []).length} line(s), listen ${a.seconds ?? TALK.SECONDS_DEFAULT} s\n${talkShows(a.lines).join('\n')}`;
        case 'device.log': return `${a.name ? `${a.name}: ` : ''}read its journal for ${a.seconds ?? 30} s`;
        case 'device.flash': return `${a.name ? `${a.name}: ` : ''}${a.image !== undefined ? `${Math.round(String(a.image).length * 3 / 4 / 1024)} KB` : a.firmware}${a.pair ? ', then paired' : ''}`;
        case 'screen.move': return `${a.x},${a.y}`;
        case 'screen.click': return a.x !== undefined ? `${a.x},${a.y}` : 'click';
        case 'screen.drag': return `${a.from} → ${a.to}`;
        case 'screen.type': return a.text;
        case 'screen.key': return a.key;
        case 'mail.list': return a.mailbox ?? '';
        case 'mail.read': return `#${a.uid}`;
        case 'mail.open': return readMailRef(a.ref)?.messageId ?? '';
        case 'mail.search': return a.text;
        /* Ids from Graph are long and opaque; the approval says the ACTION, and the
           agent's "why" names the thing. So no raw id dumped into the one line. */
        case 'mail.move': return `move a message → ${a.mailbox}`;
        case 'mail.flag': return `mark a message ${a.flag}`;
        case 'mail.delete': return 'delete a message';
        case 'mail.send': case 'mail.reply': case 'mail.forward': {
            const kb = (b64) => Math.max(1, Math.round((String(b64).length * 3 / 4) / 1024));
            const files = Array.isArray(a.attachments) ? a.attachments.map((f) => `${f.name} (${kb(f.bytes)} KB)`) : (a.attach ? [`${a.attachName || 'a file'} (${kb(a.attach)} KB)`] : []);
            const copies = `${a.cc ? `, cc ${a.cc}` : ''}${a.bcc ? `, bcc ${a.bcc}` : ''}`;
            const draft = a.draft ? 'draft: ' : a.at ? `at ${a.at}: ` : '';
            const plus = files.length ? ` + ${files.join(', ')}` : '';
            if (verb === 'mail.reply') return `${draft}reply${a.all ? ' to all' : ''} to a message${copies}${plus}`;
            if (verb === 'mail.forward') {
                const k = String(a.keep ?? '').trim();
                const kept = !k || /^(all|true|yes)$/i.test(k) ? 'with its files' : /^(none|false|no)$/i.test(k) ? 'without its files' : `keeping ${k}`;
                return `${draft}forward a message to ${a.to}${copies} (${kept})${plus}`;
            }
            return `${draft}to ${a.to}${copies}: ${a.subject ?? ''}${plus}`;
        }
        case 'calendar.read': return a.id;
        case 'calendar.freebusy': return a.who;
        case 'calendar.create': return `${a.title} (${a.start})`;
        case 'calendar.attach': return `${a.attachName || 'a file'} → an event`;
        case 'calendar.detach': return `remove ${a.which || 'a file'} from an event`;
        case 'calendar.delete': return 'delete an event';
        case 'calendar.respond': return `${a.answer} an invitation`;
        case 'calendar.update': return `change an event${a.title ? ` → ${a.title}` : ''}`;
        case 'calendar.category-add': return `create the category "${a.name}"${a.color ? ` (${a.color})` : ''}`;
        case 'calendar.category-rename': return `change the category "${a.name}"`;
        case 'calendar.category-delete': return `delete the category "${a.name}"`;
        case 'contacts.read': return a.id;
        case 'contacts.create': return `add ${a.name || a.email || 'a contact'}`;
        case 'contacts.update': return 'change a contact';
        case 'contacts.delete': return 'delete a contact';
        case 'contacts.attach': return "set a contact's photo";
        case 'mcp.call': return `${a.tool} ${argsLine(a.arguments)}`.trim();
        default: return '';
    }
}

/* An external tool's arguments in one short line, for the journal and a card's summary:
   each name, and its value cut short (a long text is its length). Never more than ~400 characters. */
export function argsLine(args, { each = 60, most = 400 } = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
    const parts = Object.entries(args).map(([k, v]) => {
        const s = typeof v === 'string' ? v : JSON.stringify(v) ?? '';
        const t = oneLine(s, Infinity);
        return `${oneLine(k, 40)}: ${t.length > each ? `${t.slice(0, each - 1)}… (${t.length} chars)` : t}`;
    });
    const line = parts.join(', ');
    return line.length > most ? `${line.slice(0, most - 1)}…` : line;
}

/* The lines of a device.talk as a person reads them, one each. */
export const talkShows = (lines) => { try { return TALK.plan(lines).map((x) => x.shows); } catch { return []; } };
