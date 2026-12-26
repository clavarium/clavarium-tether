import { test } from 'node:test';
import assert from 'node:assert/strict';

/* A port the cable component lends to a module (design 25-12): the module neither asks the person
   to choose nor opens anything else; a port that is busy, absent or not the right one is said so,
   by its own word, and a second use waits for nobody: it is refused "busy". */

const err = (name, message) => Object.assign(new Error(message ?? name), { name });
const enc = new TextEncoder();

/* A serial port as the browser gives it: closed (readable null) until opened. */
const lentPort = ({ openError = null, chunks = ['I (1) up\n'], info = { usbVendorId: 0x303a, usbProductId: 0x1001 }, alreadyOpen = false } = {}) => {
    const touched = [];
    const written = [];
    const q = [...chunks];
    let isOpen = alreadyOpen;
    const port = {
        touched, written,
        getInfo: () => info,
        async open(o) { touched.push(['open', o.baudRate]); if (openError) throw openError; isOpen = true; },
        async close() { touched.push(['close']); isOpen = false; },
        async setSignals() { touched.push(['signals']); },
        get readable() {
            return isOpen ? { getReader: () => ({
                read: () => q.length ? Promise.resolve({ value: enc.encode(q.shift()), done: false }) : Promise.resolve({ done: true }),
                async cancel() {}, releaseLock() {},
            }) } : null;
        },
        get writable() { return isOpen ? { getWriter: () => ({ write: async (b) => { written.push(Buffer.from(b).toString('hex')); }, releaseLock() {} }) } : null; },
    };
    return port;
};
const noPicker = { requestPort: async () => { throw new Error('the person must not be asked: a port was lent'); } };

test('device.log: a lent port is used as it is, never asked for, opened once and closed once', async () => {
    const { run } = await import('../ui/device-log.js');
    const port = lentPort();
    const r = await run({ seconds: 5 }, { port, serial: noPicker, tick: 1 });
    assert.deepEqual([r.ok, r.text], [true, 'I (1) up']);
    assert.deepEqual(port.touched, [['open', 115200], ['close']]);
});

test('device.log: a busy port is said "busy", whoever holds it, and is not closed under its owner', async () => {
    const { run } = await import('../ui/device-log.js');
    const inUse = lentPort({ openError: err('InvalidStateError', 'The port is already open.') });
    let r = await run({ seconds: 5 }, { port: inUse, serial: noPicker, tick: 1 });
    assert.equal(r.ok, false); assert.equal(r.kind, 'busy'); assert.match(r.text, /^busy: /);
    const elsewhere = lentPort({ openError: err('NetworkError', 'Failed to open serial port.') });
    r = await run({ seconds: 5 }, { port: elsewhere, serial: noPicker, tick: 1 });
    assert.equal(r.kind, 'busy');
    const held = lentPort({ alreadyOpen: true });
    r = await run({ seconds: 5 }, { port: held, serial: noPicker, tick: 1 });
    assert.equal(r.kind, 'busy');
    assert.deepEqual(held.touched, [], 'a port somebody else holds open is not touched: no open, no close');
});

test('device.log: an absent port is said "absent": none lent, a promise of none, or a cable pulled out', async () => {
    const { run } = await import('../ui/device-log.js');
    for (const port of [null, () => null, () => Promise.resolve(undefined)]) {
        const r = await run({ seconds: 5 }, { port, serial: noPicker, tick: 1 });
        assert.equal(r.ok, false); assert.equal(r.kind, 'absent'); assert.match(r.text, /^absent: /);
    }
    const gone = lentPort({ openError: err('NotFoundError', 'The device has been lost.') });
    assert.equal((await run({ seconds: 5 }, { port: gone, serial: noPicker, tick: 1 })).kind, 'absent');
});

test('device.log: the wrong port is refused before anything is opened: not a serial port, or not the device expected', async () => {
    const { run } = await import('../ui/device-log.js');
    let r = await run({ seconds: 5 }, { port: { hello: 1 }, serial: noPicker, tick: 1 });
    assert.deepEqual([r.ok, r.kind], [false, 'wrong']); assert.match(r.text, /^wrong: /);
    const other = lentPort({ info: { usbVendorId: 0x0403, usbProductId: 0x6001 } });
    r = await run({ seconds: 5 }, { port: other, expect: { usbVendorId: 0x303a, usbProductId: 0x1001 }, serial: noPicker, tick: 1 });
    assert.equal(r.kind, 'wrong');
    assert.deepEqual(other.touched, []);
    const right = lentPort();
    r = await run({ seconds: 5 }, { port: right, expect: { usbVendorId: 0x303a }, serial: noPicker, tick: 1 });
    assert.equal(r.ok, true);
});

test('device.talk: the same three refusals, and a refused port is written nothing', async () => {
    const { run } = await import('../ui/device-talk.js');
    const args = { lines: ['help'], seconds: 5 };
    const ok = lentPort();
    const r = await run(args, { port: ok, serial: noPicker, tick: 1, gap: 0 });
    assert.equal(r.ok, true); assert.deepEqual(ok.written, [Buffer.from('help\n').toString('hex')]);
    const busy = lentPort({ openError: err('InvalidStateError') });
    assert.equal((await run(args, { port: busy, serial: noPicker, tick: 1 })).kind, 'busy');
    assert.deepEqual(busy.written, []);
    assert.equal((await run(args, { port: null, serial: noPicker, tick: 1 })).kind, 'absent');
    assert.equal((await run(args, { port: {}, serial: noPicker, tick: 1 })).kind, 'wrong');
    const held = lentPort({ alreadyOpen: true });
    assert.equal((await run(args, { port: held, serial: noPicker, tick: 1 })).kind, 'busy');
    assert.deepEqual([held.touched, held.written], [[], []]);
});

test('device.flash: a lent port that is busy, absent or wrong is refused before the firmware is even fetched', async () => {
    const { run } = await import('../ui/device-flash.js');
    let asked = 0;
    const image = async () => { asked++; return Uint8Array.of(1, 2, 3); };
    const go = (port, extra = {}) => run({ wifi: false }, { port, image, serial: noPicker, ...extra });
    let r = await go(null);
    assert.deepEqual([r.ok, r.kind], [false, 'absent']);
    r = await go({ nope: true });
    assert.equal(r.kind, 'wrong');
    const held = lentPort({ alreadyOpen: true });
    r = await go(held);
    assert.equal(r.kind, 'busy');
    assert.deepEqual(held.touched, []);
    r = await go(lentPort({ info: { usbVendorId: 1 } }), { expect: { usbVendorId: 2 } });
    assert.equal(r.kind, 'wrong');
    assert.equal(asked, 0, 'nothing was downloaded, nothing written');
});

test('the jobs: one USB use at a time, whatever the port; the second is refused "busy" at once, and the lock is given back', async () => {
    const { runJob } = await import('../ui/jobs.js');
    const done = [];
    const call = async (op, a) => { if (op === 'job-done') done.push(a); return { ok: true }; };
    let open;
    const gate = new Promise((resolve) => { open = resolve; });
    const first = runJob({ id: 'j1', module: 'device-log.js', args: { seconds: 5 } }, { call, port: () => gate, serial: noPicker });
    await new Promise((r) => setImmediate(r));
    const other = lentPort();
    const second = await runJob({ id: 'j2', module: 'device-talk.js', args: { lines: ['x'], seconds: 5 } }, { call, port: other, serial: noPicker });
    assert.deepEqual([second.ok, second.kind], [false, 'busy']);
    assert.match(second.text, /^busy: /);
    assert.deepEqual(other.touched, [], 'the second port was not touched');
    assert.deepEqual(done.map((d) => [d.id, d.ok]), [['j2', false]]);
    open(null);
    assert.equal((await first).kind, 'absent');
    const third = await runJob({ id: 'j3', module: 'device-log.js', args: { seconds: 5 } }, { call, port: lentPort(), serial: noPicker, tick: 1 });
    assert.equal(third.ok, true, 'free again once the first ended');
    assert.deepEqual(done.map((d) => d.id), ['j2', 'j1', 'j3']);
});

test('the jobs: a module that throws still gives the lock back', async () => {
    const { runJob } = await import('../ui/jobs.js');
    const call = async () => ({ ok: true });
    const bad = await runJob({ id: 'a', module: 'device-log.js', args: { seconds: 5 } }, { call, port: () => { throw new Error('boom'); }, serial: noPicker });
    assert.equal(bad.ok, false);
    const next = await runJob({ id: 'b', module: 'device-log.js', args: { seconds: 5 } }, { call, port: lentPort(), serial: noPicker, tick: 1 });
    assert.equal(next.ok, true);
});
