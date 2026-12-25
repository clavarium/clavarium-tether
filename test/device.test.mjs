import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packet, command, reader, result, TYPE, CMD, STATE } from '../ui/improv.js';
import { device } from '../host/connectors/device.mjs';
import { keeper } from '../host/keeper.mjs';
import { cardOf } from '../server/cards.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'tether-'));
const BOT = { id: 'agent:site', kind: 'agent', name: 'Assistant · site' };
const ME = { id: 'person:owner', kind: 'person', name: 'Owner' };
const tick = () => new Promise((r) => setImmediate(r));

test('Improv: a command is framed and summed as the device expects', () => {
    const p = command(CMD.WIFI, ['Maison', 'secret']);
    assert.equal(new TextDecoder().decode(p.subarray(0, 6)), 'IMPROV');
    assert.deepEqual([...p.subarray(6, 9)], [1, TYPE.RPC, 2 + 1 + 6 + 1 + 6]);
    assert.deepEqual([...p.subarray(9, 11)], [CMD.WIFI, 14]);
    const sum = [...p.subarray(0, p.length - 1)].reduce((a, b) => (a + b) & 0xff, 0);
    assert.equal(p.at(-1), sum);
    assert.throws(() => command(CMD.WIFI, ['x'.repeat(256)]), RangeError);
});

test('Improv: packets are found among log lines, in pieces, and a wrong sum is said', () => {
    const r = reader();
    const state = packet(TYPE.STATE, Uint8Array.of(STATE.PROVISIONED));
    const res = packet(TYPE.RESULT, Uint8Array.of(CMD.SCAN, 9, 4, ...new TextEncoder().encode('Home'), 3, 45, 53, 48));
    const log = new TextEncoder().encode('I (123) box: IMPRO not a packet\n');
    const all = Uint8Array.from([...log, ...state, ...log, ...res]);
    const found = [...r.push(all.subarray(0, 40)), ...r.push(all.subarray(40))];
    assert.equal(found.length, 2);
    assert.deepEqual(found[0], { type: TYPE.STATE, data: Uint8Array.of(STATE.PROVISIONED) });
    assert.deepEqual(result(found[1].data), { cmd: CMD.SCAN, strings: ['Home', '-50'] });
    const bad = packet(TYPE.STATE, Uint8Array.of(2)); bad[bad.length - 1] ^= 1;
    assert.deepEqual(r.push(bad), [{ bad: true }]);
});

test('a device job waits for a browser; its end is the agent\'s answer', async () => {
    const d = device();
    const t = { id: 'box', title: 'Voice box' };
    assert.throws(() => d.run('device.flash', t, { firmware: 'https://elsewhere.example/x.bin' }, {}), /address of this site/);
    assert.throws(() => d.run('device.flash', t, { firmware: '//elsewhere.example/x.bin' }, {}), /address of this site/);
    const p = d.run('device.flash', t, { firmware: '/api/boxes/firmware.bin', name: 'Salon', app: { url: 'https://clavarium.example.org', room: 'Salon', code: 'K7Q2-M9PX' } }, { agent: BOT.id });
    const [job] = d.jobs();
    assert.equal(job.module, 'device-flash.js');
    assert.equal(job.agent, BOT.id);
    assert.deepEqual(job.args, { firmware: '/api/boxes/firmware.bin', name: 'Salon', wifi: true, app: { url: 'https://clavarium.example.org', room: 'Salon', code: 'K7Q2-M9PX' } });
    assert.equal('end' in job, false);
    d.finish(job.id, true, 'flashed; joined the Wi-Fi Home');
    assert.equal((await p).text, 'flashed; joined the Wi-Fi Home');
    assert.equal(d.jobs().length, 0);
    assert.throws(() => d.finish(job.id, true, ''), /no such job/);
    const q = d.run('device.flash', t, { firmware: '/f.bin' }, {});
    d.finish(d.jobs()[0].id, false, 'no device was chosen');
    await assert.rejects(q, /no device was chosen/);
});

test('the keeper: device.flash asks a person, then waits for the page to run it', async () => {
    const k = keeper(tmp(), { connectors: { device: device() }, ask: () => undefined });
    k.store.putTarget({ id: 'box', title: 'Voice box', kind: 'device', connector: 'device' });
    k.store.grant('box', BOT.id, 'propose');
    const p = k.act('device.flash', { target: 'box', firmware: '/api/boxes/firmware.bin', why: 'Flash the new box.' }, BOT);
    await tick();
    const [req] = k.approvals();
    assert.equal(req.verb, 'device.flash');
    assert.equal(req.card.kind, 'device');
    await k.act('decide', { id: req.id, decision: 'yes' }, ME);
    await tick();
    const state = (await k.act('state', {}, ME)).data;
    assert.equal(state.jobs.length, 1);
    await k.act('job-done', { id: state.jobs[0].id, ok: true, text: 'flashed' }, ME);
    assert.equal((await p).text, 'flashed');
    assert.equal((await k.act('state', {}, ME)).data.jobs.length, 0);
});

test('a device card says what is flashed and where it goes', () => {
    assert.deepEqual(cardOf('device.flash', { firmware: '/f.bin', name: 'Salon', app: { url: 'https://c.example.org', room: 'Salon', code: 'X' } }),
        { kind: 'device', action: 'flash', firmware: '/f.bin', name: 'Salon', app: 'https://c.example.org', room: 'Salon' });
});

test('an image handed over by the agent: kept for the job, given to the page, never in the list', async () => {
    const k = keeper(tmp(), { connectors: { device: device() }, ask: () => undefined });
    k.store.putTarget({ id: 'box', title: 'Voice box', kind: 'device', connector: 'device' });
    k.store.grant('box', BOT.id, 'free');
    const image = Buffer.from([0xe9, 3, 2, 1]).toString('base64');
    const p = k.act('device.flash', { target: 'box', image, name: 'Salon', room: 'Salon', pair: true }, BOT);
    await tick();
    const [job] = (await k.act('state', {}, ME)).data.jobs;
    assert.equal(job.args.image.bytes, 4);
    assert.equal(job.args.pair, true);
    assert.equal(job.args.room, 'Salon');
    assert.equal(JSON.stringify(job).includes(image), false);
    assert.equal((await k.act('job-file', { id: job.id }, ME)).data.image, image);
    await k.act('job-done', { id: job.id, ok: true, text: 'flashed' }, ME);
    assert.equal((await p).text, 'flashed');
    const none = await k.act('device.flash', { target: 'box', name: 'x' }, BOT);
    assert.equal(none.ok, false);
});

test('on Android, the flash goes through WebUSB: Chrome\'s own serial ports there are Bluetooth ones', async () => {
    const { android } = await import('../ui/device-flash.js');
    assert.equal(android({ userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/141.0 Safari/537.36' }), true);
    assert.equal(android({ userAgentData: { platform: 'Android' }, userAgent: '' }), true);
    assert.equal(android({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0 Safari/537.36' }), false);
});

test('a voice box: its volume and an alert, through the application\'s own connector', async () => {
    const done = [];
    const voicebox = { run: async (verb, t, a) => { done.push([verb, t.config.box, a.level ?? a.text]); return { text: 'done' }; } };
    const k = keeper(tmp(), { connectors: { voicebox }, ask: () => undefined });
    k.store.putTarget({ id: 'box-salon', title: 'Voice box Salon', kind: 'voicebox', connector: 'voicebox', config: { box: 'b-1' } });
    k.store.grant('box-salon', BOT.id, 'free');
    assert.equal((await k.act('voicebox.volume', { target: 'box-salon', level: 85 }, BOT)).text, 'done');
    assert.equal((await k.act('voicebox.volume', { target: 'box-salon', level: 140 }, BOT)).ok, false);
    await k.act('voicebox.alert', { target: 'box-salon', text: 'Dinner is ready' }, BOT);
    assert.deepEqual(done, [['voicebox.volume', 'b-1', 85], ['voicebox.alert', 'b-1', 'Dinner is ready']]);
    /* A radio, a podcast: an internet address the application reads and sends on; stopped by a verb. */
    const heard = [];
    voicebox.run = async (verb, t, a) => { heard.push([verb, a.url ?? null]); return { text: 'ok' }; };
    assert.equal((await k.act('voicebox.listen', { target: 'box-salon', url: 'https://radio.example.org/live.mp3', name: 'Radio' }, BOT)).text, 'ok');
    assert.equal((await k.act('voicebox.listen', { target: 'box-salon', url: 'file:///etc/passwd' }, BOT)).ok, false);
    await k.act('voicebox.stop', { target: 'box-salon' }, BOT);
    await k.act('voicebox.speak', { target: 'box-salon', text: 'OK Google, éteins Télévision Salon.' }, BOT);
    assert.deepEqual(heard, [['voicebox.listen', 'https://radio.example.org/live.mp3'], ['voicebox.stop', null], ['voicebox.speak', null]]);
});

test('a voice box updated with a program image the agent hands over', async () => {
    const got = [];
    const voicebox = { run: async (verb, t, a) => { got.push([verb, a.version, Buffer.from(a.image, 'base64').length]); return { text: 'installed' }; } };
    const k = keeper(tmp(), { connectors: { voicebox }, ask: () => undefined });
    k.store.putTarget({ id: 'box-salon', title: 'Voice box Salon', kind: 'voicebox', connector: 'voicebox', config: { box: 'b-1' } });
    k.store.grant('box-salon', BOT.id, 'free');
    assert.equal((await k.act('voicebox.update', { target: 'box-salon', version: '0.1.4' }, BOT)).ok, false, 'no image, nothing');
    assert.equal((await k.act('voicebox.update', { target: 'box-salon', version: '0.1.4', image: Buffer.from([0xe9, 1, 2]).toString('base64') }, BOT)).text, 'installed');
    assert.deepEqual(got, [['voicebox.update', '0.1.4', 3]]);
});

test('a voice box\'s log: read at any level that reads, lines 1 to 400, only a voice box', async () => {
    const got = [];
    const voicebox = { run: async (verb, t, a) => { got.push([verb, t.config.box, a.lines ?? null]); return { text: 'lines' }; } };
    const k = keeper(tmp(), { connectors: { voicebox }, ask: () => undefined });
    k.store.putTarget({ id: 'box-salon', title: 'Voice box Salon', kind: 'voicebox', connector: 'voicebox', config: { box: 'b-1' } });
    k.store.putTarget({ id: 'shell', title: 'Files', kind: 'files', connector: 'voicebox', config: {} });
    k.store.grant('box-salon', BOT.id, 'watch');
    k.store.grant('shell', BOT.id, 'free');
    assert.equal((await k.act('voicebox.log', { target: 'box-salon' }, BOT)).text, 'lines', 'a log only reads');
    assert.equal((await k.act('voicebox.log', { target: 'box-salon', lines: 50 }, BOT)).text, 'lines');
    assert.equal((await k.act('voicebox.log', { target: 'shell' }, BOT)).ok, false, 'not a voice box');
    for (const lines of [0, 401, -3, 1.5, 'abc']) assert.equal((await k.act('voicebox.log', { target: 'box-salon', lines }, BOT)).ok, false, String(lines));
    assert.deepEqual(got, [['voicebox.log', 'b-1', null], ['voicebox.log', 'b-1', 50]]);
});

/* Casting (19-12): what a box can cast to is read, at any level that reads; showing or playing on one is an act, asked
   of a person where the level says so -- the same rights as the box's other verbs. A file, or an address; never both. */
test('a voice box casts: its devices read freely, a cast asked where the level says, a file or a url', async () => {
    const got = [];
    const voicebox = { run: async (verb, t, a) => { got.push([verb, a.device ?? null, a.url ?? (a.image ? Buffer.from(a.image, 'base64').length : null), a.type ?? null]); return { text: 'ok' }; } };
    const asked = [];
    const k = keeper(tmp(), { connectors: { voicebox }, ask: (r) => { asked.push(r); return undefined; } });
    k.store.putTarget({ id: 'box-salon', title: 'Voice box Salon', kind: 'voicebox', connector: 'voicebox', config: { box: 'b-1' } });
    k.store.grant('box-salon', BOT.id, 'watch');
    assert.equal((await k.act('voicebox.cast-find', { target: 'box-salon' }, BOT)).text, 'ok', 'a search only reads');
    assert.equal((await k.act('voicebox.cast', { target: 'box-salon', device: 'tv-1', url: 'https://example.org/a.jpg', type: 'image' }, BOT)).ok, false, 'watch: no cast');
    k.store.grant('box-salon', BOT.id, 'propose');
    const p = k.act('voicebox.cast', { target: 'box-salon', device: 'tv-1', url: 'https://example.org/a.jpg', type: 'image', why: 'The photo asked for.' }, BOT);
    await tick();
    assert.equal(asked.length, 1, 'a person is asked');
    assert.equal(got.length, 1, 'nothing cast before a yes');
    const [req] = k.approvals();
    assert.match(req.detail, /cast to tv-1: https:\/\/example\.org\/a\.jpg, image/);
    k.decide(req.id, 'yes', ME);
    assert.equal((await p).text, 'ok');
    k.store.grant('box-salon', BOT.id, 'free');
    await k.act('voicebox.cast', { target: 'box-salon', device: 'nest-1', image: Buffer.from('ID3abc').toString('base64') }, BOT);
    assert.deepEqual(got, [['voicebox.cast-find', null, null, null], ['voicebox.cast', 'tv-1', 'https://example.org/a.jpg', 'image'], ['voicebox.cast', 'nest-1', 6, null]]);
    for (const bad of [{ device: 'tv-1' }, { url: 'https://example.org/a.jpg', type: 'image' }, { device: 'tv-1', url: 'file:///etc/passwd', type: 'image' },
        { device: 'tv-1', url: 'https://example.org/a', type: 'text/html' }, { device: 'tv-1', url: 'https://example.org/a.mp4' },
        { device: 'tv-1', url: 'https://example.org/a.jpg', type: 'image', image: 'AAAA' }]) {
        assert.equal((await k.act('voicebox.cast', { target: 'box-salon', ...bad }, BOT)).ok, false, JSON.stringify(bad));
    }
    assert.equal(got.length, 3, 'nothing refused reached the box');
    assert.deepEqual(cardOf('voicebox.cast', { device: 'tv-1', url: 'https://example.org/a.jpg', type: 'image' }), { kind: 'voicebox', action: 'cast', device: 'tv-1', url: 'https://example.org/a.jpg', type: 'image' });
});

/* The serial journal (device.log): read in the page, read-only, masked, bounded. */
const fakeSerial = (chunks, { endless = false } = {}) => {
    const touched = [];
    const enc = new TextEncoder();
    const port = {
        async open(o) { touched.push(['open', o.baudRate]); },
        async close() { touched.push(['close']); },
        async setSignals() { touched.push(['signals']); },
        get writable() { touched.push(['writable']); throw new Error('never written to'); },
        readable: { getReader() {
            const q = [...chunks]; let stop;
            return {
                read: () => q.length ? Promise.resolve({ value: enc.encode(q.shift()), done: false })
                    : endless ? new Promise((r) => { stop = () => r({ value: undefined, done: true }); }) : Promise.resolve({ done: true }),
                async cancel() { stop?.(); }, releaseLock() {},
            };
        } },
    };
    return { serial: { requestPort: async () => port }, touched };
};

test('device.log: the page reads the journal, masks secrets, keeps 200 lines, writes nothing', async () => {
    const { run } = await import('../ui/device-log.js');
    const lines = Array.from({ length: 300 }, (_, i) => `I (${i}) box: line ${i}`);
    lines.splice(290, 0, 'wifi: password=Hunter2 ssid=Home', '{"psk":"abc def","api_key": "K-123"}', 'token: tok_999 ok', 'cfg secret = s3cr3t', 'I (5) key_event: pressed');
    const all = fakeSerial([lines.join('\r\n') + '\r\n']);
    const r = await run({ seconds: 30, name: 'Salon' }, { serial: all.serial });
    assert.equal(r.ok, true);
    const out = r.text.split('\n');
    assert.ok(out.length <= 200);
    assert.equal(out.at(-1), lines.at(-1));
    assert.ok(Buffer.byteLength(r.text) <= 24 * 1024);
    for (const secret of ['Hunter2', 'abc def', 'K-123', 'tok_999', 's3cr3t']) assert.equal(r.text.includes(secret), false, secret);
    assert.match(r.text, /password=⟨masqué⟩ ssid=Home/);
    assert.match(r.text, /"psk":"⟨masqué⟩"/);
    assert.match(r.text, /key_event: pressed/);
    assert.deepEqual(all.touched, [['open', 115200], ['close']], 'opened at 115200, nothing written, no signal changed');
});

test('device.log: bounded by 24 KB, stops at the time given, says what failed', async () => {
    const { run } = await import('../ui/device-log.js');
    const big = fakeSerial([`${'x'.repeat(100)}\n`.repeat(150)]);
    assert.ok(Buffer.byteLength((await run({ seconds: 30 }, { serial: big.serial })).text) <= 24 * 1024);
    const slow = fakeSerial(['I (1) up\n'], { endless: true });
    const r = await run({ seconds: 5 }, { serial: slow.serial, tick: 1 });
    assert.deepEqual([r.ok, r.text], [true, 'I (1) up']);
    const none = await run({ seconds: 5 }, { serial: fakeSerial([], { endless: true }).serial, tick: 1, words: { 'log-nothing': 'Rien reçu : rebranchez l\'appareil' } });
    assert.deepEqual([none.ok, none.text], [false, 'Rien reçu : rebranchez l\'appareil']);
    const cancelled = await run({ seconds: 5 }, { serial: { requestPort: async () => { throw Object.assign(new Error('x'), { name: 'NotFoundError' }); } }, words: { 'log-no-device': 'Aucun appareil choisi' } });
    assert.deepEqual([cancelled.ok, cancelled.text], [false, 'Aucun appareil choisi']);
    assert.equal((await run({ seconds: 4 }, { serial: big.serial })).ok, false);
    assert.equal((await run({ seconds: 121 }, { serial: big.serial })).ok, false);
});

test('device.log: seconds 5 to 120 and a device target only; the answer is masked again by the keeper', async () => {
    const k = keeper(tmp(), { connectors: { device: device() }, ask: () => undefined });
    k.store.putTarget({ id: 'box', title: 'Voice box', kind: 'device', connector: 'device' });
    k.store.putTarget({ id: 'mail', title: 'Mail', kind: 'mail', connector: 'device' });
    k.store.grant('box', BOT.id, 'free'); k.store.grant('mail', BOT.id, 'free');
    for (const seconds of [4, 121, 7.5, 'abc']) assert.equal((await k.act('device.log', { target: 'box', seconds }, BOT)).ok, false, String(seconds));
    assert.equal((await k.act('device.log', { target: 'mail', seconds: 10 }, BOT)).ok, false, 'not a device');
    const p = k.act('device.log', { target: 'box', name: 'Salon', why: 'Why it does not answer.' }, BOT);
    await tick();
    const [job] = (await k.act('state', {}, ME)).data.jobs;
    assert.equal(job.module, 'device-log.js');
    assert.deepEqual(job.args, { seconds: 30, name: 'Salon' });
    await k.act('job-done', { id: job.id, ok: true, text: 'I (1) boot\nwifi pass=abc123\nI (2) up' }, ME);
    assert.equal((await p).text, 'I (1) boot\nwifi pass=⟨masqué⟩\nI (2) up');
    assert.deepEqual(cardOf('device.log', { seconds: 20, name: 'Salon' }), { kind: 'device', action: 'log', name: 'Salon', seconds: 20 });
});

/* ---- device.talk: lines sent to a device by its serial port, after a person approved THIS message ---- */
const talkSerial = (chunks, { endless = false } = {}) => {
    const touched = []; const written = [];
    const enc = new TextEncoder();
    const port = {
        async open(o) { touched.push(['open', o.baudRate]); },
        async close() { touched.push(['close']); },
        async setSignals() { touched.push(['signals']); },
        writable: { getWriter() { return { write: async (b) => { written.push(Buffer.from(b).toString('hex')); }, releaseLock() {}, async close() {} }; } },
        readable: { getReader() {
            const q = [...chunks]; let stop;
            return {
                read: () => q.length ? Promise.resolve({ value: typeof q[0] === 'string' ? enc.encode(q.shift()) : q.shift(), done: false })
                    : endless ? new Promise((r) => { stop = () => r({ value: undefined, done: true }); }) : Promise.resolve({ done: true }),
                async cancel() { stop?.(); }, releaseLock() {},
            };
        } },
    };
    return { serial: { requestPort: async () => port }, touched, written };
};

test('device.talk: lines are checked whole -- text, hex or Improv; counted, bounded, never a Wi-Fi password', async () => {
    const { plan, LINES_MAX, BYTES_MAX, SECONDS, SECONDS_DEFAULT } = await import('../ui/device-talk.js');
    assert.deepEqual([LINES_MAX, BYTES_MAX, SECONDS, SECONDS_DEFAULT], [20, 1024, [5, 60], 10]);
    const p = plan(['help', { hex: '49 4d 50' }, { improv: { cmd: 4 } }]);
    assert.deepEqual(p.map((x) => x.shows), ['help', 'hex 49 4d 50', 'improv 4']);
    assert.equal(Buffer.from(p[0].bytes).toString(), 'help\n');
    assert.equal(Buffer.from(p[1].bytes).toString('hex'), '494d50');
    assert.deepEqual([...p[2].bytes.subarray(0, 6)], [73, 77, 80, 82, 79, 86]);
    assert.equal(p[2].bytes[7], 3, 'an Improv RPC');
    for (const bad of [[], 'help', Array(21).fill('a'), ['x'.repeat(1025)], [{ hex: 'zz' }], [{ hex: '' }], [{ hex: '4' }], [{ improv: { cmd: 1, strings: ['Home', 'secret'] } }],
        [{ improv: { cmd: 0 } }], [{ improv: { cmd: 256 } }], [{ improv: { cmd: 4, strings: ['x'.repeat(256)] } }], [{ other: 1 }], [42], [''], ['a\nb']]) {
        assert.throws(() => plan(bad), (e) => e instanceof Error, JSON.stringify(bad).slice(0, 40));
    }
    assert.throws(() => plan(Array(10).fill('x'.repeat(200))), /bytes/);
});

test('device.talk: the page writes the approved lines only, no signal, and says back what the device sent, masked', async () => {
    const { run } = await import('../ui/device-talk.js');
    const { packet, TYPE, CMD } = await import('../ui/improv.js');
    const reply = packet(TYPE.RESULT, Uint8Array.of(CMD.SCAN, 0));
    const t = talkSerial(['I (1) jlog: wifi password=Hunter2 ready\r\n', reply, 'I (2) jlog: scan done: 0 networks\r\n']);
    const r = await run({ lines: ['jlog', { improv: { cmd: 4 } }], seconds: 5, name: 'Box' }, { serial: t.serial, tick: 1, gap: 0 });
    assert.equal(r.ok, true);
    assert.equal(t.written.length, 2);
    assert.equal(Buffer.from(t.written[0], 'hex').toString(), 'jlog\n');
    assert.equal(t.touched.some((x) => x[0] === 'signals'), false, 'DTR/RTS never set');
    assert.deepEqual(t.touched, [['open', 115200], ['close']]);
    assert.equal(r.text.includes('Hunter2'), false);
    assert.match(r.text, /password=⟨masqué⟩ ready/);
    assert.match(r.text, /scan done: 0 networks/);
    assert.match(r.text, /^sent 2 lines, \d+ bytes/);
    assert.match(r.text, /improv result 4/);
    const quiet = await run({ lines: ['ping'], seconds: 5 }, { serial: talkSerial([], { endless: true }).serial, tick: 1, gap: 0, words: { 'talk-silence': 'Rien reçu' } });
    assert.deepEqual([quiet.ok, quiet.text], [true, 'sent 1 line, 5 bytes; Rien reçu']);
    for (const args of [{ lines: [] }, { lines: ['a'], seconds: 4 }, { lines: ['a'], seconds: 61 }, { lines: Array(21).fill('a') }]) {
        const none = talkSerial(['x\n']);
        assert.equal((await run(args, { serial: none.serial, tick: 1 })).ok, false);
        assert.deepEqual(none.written, [], 'a refused request writes nothing');
    }
    const cancelled = await run({ lines: ['a'] }, { serial: { requestPort: async () => { throw Object.assign(new Error('x'), { name: 'NotFoundError' }); } }, words: { 'log-no-device': 'Aucun appareil choisi' } });
    assert.deepEqual([cancelled.ok, cancelled.text], [false, 'Aucun appareil choisi']);
});

test('device.talk: the answer is bounded like a journal (200 lines, 24 KB)', async () => {
    const { run } = await import('../ui/device-talk.js');
    const big = talkSerial([`${'x'.repeat(100)}\n`.repeat(400)]);
    const r = await run({ lines: ['dump'] }, { serial: big.serial, tick: 1, gap: 0 });
    assert.ok(Buffer.byteLength(r.text) <= 24 * 1024 + 80);
    assert.ok(r.text.split('\n').length <= 201);
});

test('device.talk: at every level it asks, never "always", never a lease; the card shows each line; the answer is masked again', async () => {
    const { decide, ruleFrom } = await import('../server/rights.mjs');
    const { NEVER } = await import('../server/leases.mjs');
    const { check, detail, VERBS } = await import('../server/verbs.mjs');
    assert.equal(VERBS['device.talk'].reads, false);
    assert.deepEqual(decide('free', 'device.talk', { lines: ['x'] }).go, 'ask');
    assert.deepEqual(decide('propose', 'device.talk', { lines: ['x'] }).go, 'ask');
    assert.equal(decide('watch', 'device.talk', { lines: ['x'] }).go, 'no');
    assert.equal(ruleFrom('device.talk', { lines: ['x'] }), null);
    assert.ok(NEVER.includes('device.talk'));
    assert.deepEqual(check('device.talk', { target: 'box', lines: ['jlog', { hex: '0a' }], why: 'scan is empty' }).lines, ['jlog', { hex: '0a' }]);
    assert.equal(check('device.talk', { target: 'box', lines: ['a'] }).seconds, undefined);
    assert.throws(() => check('device.talk', { target: 'box', lines: ['a'], seconds: 4 }), /seconds/);
    assert.throws(() => check('device.talk', { target: 'box', lines: [] }), /lines/);
    assert.match(detail('device.talk', { name: 'Box', lines: ['jlog', { hex: '0a' }, { improv: { cmd: 4 } }], seconds: 10 }), /Box.*\njlog\nhex 0a\nimprov 4/s);
    assert.deepEqual(cardOf('device.talk', { name: 'Box', lines: ['jlog', { improv: { cmd: 4 } }], seconds: 10 }), { kind: 'device', action: 'talk', name: 'Box', seconds: 10, lines: ['jlog', 'improv 4'] });

    const k = keeper(tmp(), { connectors: { device: device() }, ask: () => undefined });
    k.store.putTarget({ id: 'box', title: 'Voice box', kind: 'device', connector: 'device' });
    k.store.grant('box', BOT.id, 'free');
    const p = k.act('device.talk', { target: 'box', lines: ['jlog', 'scan'], name: 'Box', why: 'The Wi-Fi scan is empty.' }, BOT);
    await tick();
    assert.equal(k.approvals().length, 1, 'asked although the level is free');
    assert.equal((await k.act('state', {}, ME)).data.jobs.length, 0, 'nothing to click before the approval');
    const [req] = k.approvals();
    assert.deepEqual(req.card.lines, ['jlog', 'scan']);
    await k.act('decide', { id: req.id, decision: 'yes' }, ME);
    await tick();
    const [job] = (await k.act('state', {}, ME)).data.jobs;
    assert.equal(job.module, 'device-talk.js');
    assert.deepEqual(job.shows, ['jlog', 'scan'], 'the page shows every line before the click');
    assert.deepEqual(job.args, { lines: ['jlog', 'scan'], seconds: 10, name: 'Box' });
    await k.act('job-done', { id: job.id, ok: true, text: 'sent 2 lines\nwifi psk=abc123\nok' }, ME);
    assert.equal((await p).text, 'sent 2 lines\nwifi psk=⟨masqué⟩\nok');
    const q = k.act('device.talk', { target: 'box', lines: ['a'] }, BOT);
    await tick();
    const [req2] = k.approvals();
    assert.equal(req2.rule, undefined, 'no "always" for a message to a device');
    await k.act('decide', { id: req2.id, decision: 'no' }, ME);
    assert.equal((await q).ok, false);
});

test('device.talk: the MCP tool and the help exist, and the page runs the module', async () => {
    const { TOOLS } = await import('../server/mcp.mjs');
    const { VERBS } = await import('../server/help.mjs');
    const { MODULES } = await import('../ui/jobs.js');
    const tool = TOOLS.find((x) => x.name === 'device-talk');
    assert.ok(tool);
    assert.deepEqual(tool.inputSchema.required, ['target', 'lines']);
    assert.equal(VERBS['device.talk'].tool, 'device-talk');
    assert.ok(MODULES.includes('device-talk.js'));
});

test('after the writing, the restart really pulses EN (RTS up, then down) with BOOT (DTR) released: the native USB box starts its program', async () => {
    const { restart } = await import('../ui/device-flash.js');
    const { ESPLoader } = await import('../ui/vendor/esptool-0.6.1.js');
    const line = { rts: false, dtr: false }; const seen = [];
    const transport = {
        getInfo: () => 'fake', getPid: () => 0x1001, _DTR_state: false,
        async setRTS(v) { line.rts = v; seen.push({ ...line }); await this.setDTR(this._DTR_state); },
        async setDTR(v) { this._DTR_state = v; line.dtr = v; seen.push({ ...line }); },
    };
    const loader = new ESPLoader({ transport, baudrate: 460800, terminal: { clean() {}, writeLine() {}, write() {} } });
    /* The chip was left running its programming loader with both lines released (the way the connection ends). */
    await restart(loader);
    const up = seen.findIndex((s) => s.rts);
    assert.ok(up >= 0, 'RTS (EN) went up: a reset pulse');
    assert.ok(seen.slice(up).some((s) => !s.rts), 'then down: EN released');
    assert.equal(seen.at(-1).rts, false);
    assert.ok(seen.every((s) => !s.dtr), 'BOOT (DTR) never held: the program starts, not the loader');
});
