/* AUTONOMY FOR A WHILE (#455): a lease asked once, its lines covering calls until its time or its count runs out. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keeper } from '../host/keeper.mjs';
import { lineCovers, cleanLines, capOf } from '../server/leases.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'tether-lease-'));
const BOT = { id: 'agent:site', kind: 'agent', name: 'Assistant · site' };
const OTHER = { id: 'agent:api', kind: 'agent', name: 'Assistant · api' };
const ME = { id: 'person:owner', kind: 'person', name: 'Owner' };
const clock = (start = Date.parse('2026-12-02T10:00:00Z')) => { let t = start; const now = () => t; now.add = (ms) => { t += ms; }; return now; };
const fake = () => { const calls = []; return { calls, run: async (verb, t, a) => { calls.push({ verb, a }); return { text: `did ${verb}`, size: 3, exit: 0 }; } }; };
const tick = () => new Promise((r) => setImmediate(r));
const TOOLS = [{ name: 'create_issue', class: 'write' }, { name: 'delete_repo', class: 'destructive' }, { name: 'new_one', class: 'write', fresh: true }];

/* A keeper whose BOT was given a machine (propose), a mailbox (propose), a read-only folder, an MCP server (propose). */
function setup({ dir = tmp(), now = clock(), conn = fake() } = {}) {
    const k = keeper(dir, { now, timeout: 60_000, connectors: { fake: conn, ssh: null } });
    if (!k.store.target('web')) {
        k.store.putTarget({ id: 'web', title: 'Web server', kind: 'ssh', connector: 'fake' });
        k.store.putTarget({ id: 'pro', title: 'Mail pro', kind: 'mail', connector: 'fake' });
        k.store.putTarget({ id: 'docs', title: 'Docs', kind: 'files', connector: 'fake' });
        k.store.putTarget({ id: 'gh', title: 'GitHub', kind: 'mcp', connector: 'fake' });
        k.store.setCatalog('gh', { tools: TOOLS });
        for (const [t, level] of [['web', 'propose'], ['pro', 'propose'], ['docs', 'watch'], ['gh', 'propose']]) k.store.grant(t, BOT.id, level);
        k.store.grant('web', OTHER.id, 'propose');
    }
    return { k, now, conn, dir };
}
const LINES = [
    { target: 'web', actions: ['terminal.run'], scope: 'npm' },
    { target: 'web', actions: ['files.write'], scope: '~/site' },
    { target: 'pro', actions: ['mail.move', 'mail.flag'], scope: 'Invoices' },
    { target: 'pro', actions: ['mail.send'], scope: 'example.com, boss@example.org' },
    { target: 'gh', actions: ['create_issue', 'new_one'] },
];
/* BOT asks, the person accepts (with a choice, or as asked). -> the agent's answer. */
async function granted(k, { who = BOT, lines = LINES, minutes = 45, estimate = 10, choice } = {}) {
    const p = k.act('lease', { why: 'Sort the invoices', minutes, estimate, lines }, who);
    await tick();
    const req = k.approvals().find((r) => r.verb === 'lease' && r.agent.id === who.id);
    k.decide(req.id, 'yes', ME, '', choice);
    return p;
}
/* A call that would be asked: does it go at once (true), or wait for a person (false, and it is refused to end it)? */
async function goes(k, verb, args, who = BOT) {
    const p = k.act(verb, args, who);
    await tick(); await tick();
    const waiting = k.approvals().find((r) => r.verb === verb && r.agent.id === who.id);
    if (waiting) { k.decide(waiting.id, 'no', ME); await p; return false; }
    return (await p).ok;
}

test('a line covers what it lists, in its scope, and nothing else', () => {
    const web = { id: 'web' }; const pro = { id: 'pro' };
    const [run, write, folder, send, gh] = LINES;
    assert.equal(lineCovers(run, web, 'terminal.run', { command: 'npm test' }), true);
    assert.equal(lineCovers(run, web, 'terminal.run', { command: 'npm test; rm x' }), false, 'shell control: never');
    assert.equal(lineCovers(run, web, 'terminal.run', { command: 'git push' }), false);
    assert.equal(lineCovers(run, pro, 'terminal.run', { command: 'npm test' }), false, 'another target');
    assert.equal(lineCovers(write, web, 'files.write', { path: '~/site/a.html' }), true);
    assert.equal(lineCovers(write, web, 'files.write', { path: '~/site/../etc/x' }), false);
    assert.equal(lineCovers(write, web, 'files.delete', { path: '~/site/a.html' }), false, 'an action not listed');
    assert.equal(lineCovers(folder, pro, 'mail.move', { uid: '1', mailbox: 'Invoices/Paid', from: 'Invoices' }), true);
    assert.equal(lineCovers(folder, pro, 'mail.move', { uid: '1', mailbox: 'Archive', from: 'Invoices' }), false);
    assert.equal(lineCovers(folder, pro, 'mail.flag', { uid: '1', flag: 'seen' }), false, 'no folder named: not in scope');
    assert.equal(lineCovers(send, pro, 'mail.send', { to: 'Ann <ann@example.com>', cc: 'boss@example.org' }), true);
    assert.equal(lineCovers(send, pro, 'mail.send', { to: 'ann@example.com, eve@example.org' }), false, 'one address outside the list');
    assert.equal(lineCovers({ ...send, scope: undefined }, pro, 'mail.send', { to: 'ann@example.com' }), false, 'no addresses listed: a mail out is never covered');
    assert.equal(lineCovers({ ...send, scope: undefined }, pro, 'mail.send', { to: 'eve@example.org', draft: true }), true, 'a draft leaves nothing');
    assert.equal(lineCovers({ ...send, actions: ['mail.reply'] }, pro, 'mail.reply', { uid: '1' }), false, 'a reply: its recipients are not known before');
    assert.equal(lineCovers({ target: 'cal', actions: ['calendar.create'] }, { id: 'cal' }, 'calendar.create', { title: 'x' }), true, 'no invitation');
    assert.equal(lineCovers({ target: 'cal', actions: ['calendar.create'] }, { id: 'cal' }, 'calendar.create', { title: 'x', with: 'eve@example.org' }), false);
    assert.equal(lineCovers(gh, { id: 'gh' }, 'mcp.call', {}, TOOLS[0]), true);
    assert.equal(lineCovers(gh, { id: 'gh' }, 'mcp.call', {}, TOOLS[2]), false, 'a tool new on its server: asked');
    assert.equal(lineCovers({ target: 'b', actions: ['browser.eval'] }, { id: 'b' }, 'browser.eval', { script: '1' }), false, 'never covered');
    assert.equal(capOf(120), 180);
});

test('the lines asked are checked: never beyond the level, never what is always asked, no joker', () => {
    const { k } = setup();
    const t = (id) => k.store.target(id);
    const refused = (lines, re) => assert.throws(() => cleanLines(lines, t, BOT.id), re);
    refused([{ target: 'docs', actions: ['files.write'] }], /read only for you/);
    refused([{ target: 'nope', actions: ['files.write'] }], /no target nope/);
    refused([{ target: 'web', actions: [] }], /say which actions/);
    refused([{ target: 'web', actions: ['*'] }], /not an action/);
    refused([{ target: 'web', actions: ['files.read'] }], /only reads/);
    refused([{ target: 'gh', actions: ['delete_repo'] }], /asked each time/);
    refused([{ target: 'web', actions: ['terminal.type'], scope: 'npm' }], /take no scope/);
    refused([{ target: 'web', actions: ['terminal.run', 'files.write'], scope: '~/site' }], /one kind of scope/);
    assert.deepEqual(cleanLines([{ target: 'web', actions: ['files.write', 'files.write'], scope: '~/site/./x' }], t, BOT.id), [{ target: 'web', actions: ['files.write'], scope: '~/site/x' }]);
});

test('accepted with fewer lines and less time: what is kept goes without asking, the rest asks, the journal says lease', async () => {
    const { k, conn } = setup();
    const r = await granted(k, { choice: { lines: [0, 2, 3, 4], minutes: 30 } });
    assert.equal(r.ok, true); assert.match(r.text, /Autonomy for 30 min/);
    const [l] = k.leases(BOT.id);
    assert.equal(l.lines.length, 4); assert.equal(l.cap, 15);
    assert.equal(await goes(k, 'terminal.run', { target: 'web', command: 'npm test' }), true);
    assert.equal(await goes(k, 'files.write', { target: 'web', path: '~/site/a.html', text: 'x' }), false, 'its line was unticked');
    assert.equal(await goes(k, 'mail.move', { target: 'pro', uid: '7', mailbox: 'Invoices/Paid', from: 'Invoices' }), true);
    assert.equal(await goes(k, 'mail.send', { target: 'pro', to: 'eve@example.org', subject: 's', body: 'b' }), false, 'outside the addresses listed');
    assert.equal(await goes(k, 'mcp.call', { target: 'gh', tool: 'create_issue', arguments: {} }), true);
    assert.equal(await goes(k, 'mcp.call', { target: 'gh', tool: 'new_one', arguments: {} }), false, 'a fresh tool still asks');
    assert.equal(conn.calls.length, 3);
    const acts = k.journal({ limit: 50 }).filter((x) => x.because === 'lease');
    assert.equal(acts.length, 3); assert.ok(acts.every((x) => x.request === l.id));
    assert.equal(k.leases(BOT.id)[0].count, 3);
    assert.match((await k.act('targets', {}, BOT)).text, /Your autonomy, until .*: 3 of 15 actions used/);
});

test('a destructive line is asked even when its line lists it; the level still refuses what it refuses', async () => {
    const { k, conn } = setup();
    await granted(k, { lines: [{ target: 'web', actions: ['terminal.run'] }] });
    assert.equal(await goes(k, 'terminal.run', { target: 'web', command: 'rm -rf /srv/site' }), false);
    assert.equal((await k.act('files.write', { target: 'docs', path: 'a', text: 'x' }, BOT)).ok, false, 'read only stays read only');
    assert.equal(conn.calls.length, 0);
});

test('the time runs out (injected clock): the next call asks, and the pump ends it with its summary', async () => {
    const { k, now } = setup();
    await granted(k, { minutes: 15 });
    assert.equal(await goes(k, 'terminal.run', { target: 'web', command: 'npm ci' }), true);
    now.add(15 * 60_000 - 1);
    assert.equal(await goes(k, 'terminal.run', { target: 'web', command: 'npm ci' }), true);
    now.add(1);
    k.pump();
    assert.deepEqual(k.leases(), []);
    const end = k.journal({ limit: 50 }).find((x) => x.op === 'lease-end');
    assert.equal(end.detail, 'time'); assert.equal(end.count, 2); assert.equal(end.ms, 15 * 60_000);
    assert.equal(await goes(k, 'terminal.run', { target: 'web', command: 'npm ci' }), false);
});

test('the cap (estimate and half again): its last action spends it, then calls ask again', async () => {
    const { k } = setup();
    await granted(k, { estimate: 2 });
    for (let i = 0; i < 3; i++) assert.equal(await goes(k, 'terminal.run', { target: 'web', command: 'npm test' }), true);
    assert.deepEqual(k.leases(), []);
    assert.equal(k.journal({ limit: 50 }).find((x) => x.op === 'lease-end').detail, 'cap');
    assert.equal(await goes(k, 'terminal.run', { target: 'web', command: 'npm test' }), false);
});

test('Stop ends the leases; so does the person on its banner; a conversation ends only its own', async () => {
    const { k } = setup();
    await granted(k);
    await granted(k, { who: OTHER, lines: [{ target: 'web', actions: ['terminal.run'], scope: 'npm' }] });
    assert.equal((await k.act('lease.end', {}, OTHER)).ok, true);
    assert.equal(k.leases(BOT.id).length, 1, 'OTHER ended its own, not BOT\'s');
    assert.equal((await k.act('lease.end', {}, OTHER)).ok, false, 'none left for OTHER');
    await granted(k, { who: OTHER, lines: [{ target: 'web', actions: ['terminal.run'], scope: 'npm' }] });
    await k.stop(BOT.id, ME);
    assert.deepEqual(k.leases(BOT.id), []);
    assert.equal(k.leases(OTHER.id).length, 1, 'stopping one agent leaves the other\'s');
    const [l] = k.leases(OTHER.id);
    const r = await k.act('lease-stop', { id: l.id }, ME);
    assert.equal(r.ok, true); assert.equal(r.data[0].id, l.id);
    assert.deepEqual(k.leases(), []);
    assert.equal((await k.act('lease-stop', { id: l.id }, ME)).ok, false);
});

test('a restart keeps a lease whose time is not up, and ends one whose time is', async () => {
    const now = clock(); const dir = tmp();
    const { k } = setup({ dir, now });
    await granted(k, { minutes: 20 });
    await k.close();
    now.add(10 * 60_000);
    const again = setup({ dir, now }).k;
    assert.equal(again.leases(BOT.id).length, 1);
    assert.equal(await goes(again, 'terminal.run', { target: 'web', command: 'npm test' }), true);
    now.add(10 * 60_000);
    again.pump();
    assert.deepEqual(again.leases(), []);
    await again.close();
});

test('a lease request: one per card, never Always, a choice no longer than asked; withdrawn like any request', async () => {
    const { k } = setup();
    const p = k.act('lease', { why: 'w', minutes: 30, estimate: 5, lines: LINES }, BOT);
    await tick();
    const [req] = k.approvals();
    assert.equal(req.card.kind, 'lease'); assert.equal(req.card.cap, 8); assert.equal(req.card.lines[2].title, 'Mail pro');
    assert.throws(() => k.decide(req.id, 'always', ME), /accepted once/);
    assert.throws(() => k.decide(req.id, 'yes', ME, '', { lines: [0], minutes: 60 }), /from 1 to 30/);
    assert.throws(() => k.decide(req.id, 'yes', ME, '', { lines: [] }), /at least one/);
    assert.equal((await k.act('withdraw', { id: req.id }, BOT)).ok, true);
    assert.equal((await p).ok, false);
    assert.equal((await k.act('lease', { why: 'w', minutes: 121, estimate: 5, lines: LINES }, BOT)).ok, false, '2 h at most');
    assert.deepEqual(k.leases(), []);
});
