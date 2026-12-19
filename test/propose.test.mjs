/* A SETTING PROPOSED (settings.mjs): a target lists what it accepts; `propose` is checked against it, reviewed by its
   connector, ALWAYS asked of a person (whatever the level, never "always"), and applied only once approved.
   A made-up host: a greenhouse whose connector accepts its temperature, its fan and an access for a while. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keeper } from '../host/keeper.mjs';
import { schemaOf, checkProposal, sayProposable, sizeMb } from '../server/settings.mjs';
import { read } from '../bin/cli.mjs';
import { TOOLS } from '../server/mcp.mjs';

const BOT = { id: 'agent:gardener', kind: 'agent', name: 'Gardener' };
const ME = { id: 'person:owner', kind: 'person', name: 'Owner' };
const tick = () => new Promise((r) => setImmediate(r));
const SETTINGS = [
    { id: 'climate', label: 'Climate', description: 'its heating and its fan', fields: [
        { id: 'temperature', label: 'Temperature', type: 'number', min: 5, max: 30 },
        { id: 'fan', label: 'Fan', type: 'choice', values: ['off', 'low', 'high'] },
    ] },
    { id: 'storage', label: 'Storage', fields: [{ id: 'disk', label: 'Disk', type: 'size', unit: 'GB', steps: [8, 16, 32, 64], required: true }] },
    { id: 'door', label: 'Door code', fields: [{ id: 'who', label: 'Who', type: 'text', required: true }], durations: ['1h', '1d'] },
    { id: 'Bad Id', fields: [{ id: 'x', type: 'number' }] },
    { id: 'empty', fields: [{ id: 'x', type: 'colour' }] },
];
function greenhouse() {
    const applied = [];
    const state = { temperature: 18, fan: 'off', disk: 16 };
    return { applied, state, conn: {
        settings: async () => SETTINGS,
        review: async (t, p) => (p.item === 'climate' && p.values.temperature === state.temperature ? { problem: 'nothing would change: it is 18 already' } : { now: Object.fromEntries(Object.keys(p.values).map((k) => [k, String(state[k] ?? '')])) }),
        run: async (verb, t, p) => { applied.push({ verb, ...p }); Object.assign(state, p.values); return { text: `Done: ${JSON.stringify(p.values)}` }; },
    } };
}
function setup(level = 'free') {
    const g = greenhouse();
    const k = keeper(mkdtempSync(join(tmpdir(), 'tether-propose-')), { timeout: 60_000, connectors: { house: g.conn, ssh: null } });
    k.store.putTarget({ id: 'glass', title: 'Greenhouse', kind: 'computer', connector: 'house' });
    k.store.grant('glass', BOT.id, level);
    return { k, ...g };
}
const asked = async (k, args) => { const p = k.act('propose', { target: 'glass', why: 'The seedlings are cold', ...args }, BOT); await tick(); await tick(); return { p, req: k.approvals().find((r) => r.verb === 'propose') }; };

test('the schema a host gives is made safe: unknown types, bad ids and fieldless items left out', () => {
    const s = schemaOf(SETTINGS);
    assert.deepEqual(s.map((x) => x.id), ['climate', 'storage', 'door']);
    assert.equal(s[1].fields[0].unit, 'GB');
    assert.deepEqual(s[2].durations, ['1h', '1d']);
    assert.deepEqual(schemaOf('nope'), []);
});

test('a proposal is checked against it: steps snap up, bounds refuse, unknown fields and items refuse', () => {
    const s = schemaOf(SETTINGS);
    assert.deepEqual(checkProposal(s, 'storage', { disk: '20G' }), { item: 'storage', values: { disk: 32 } });
    assert.deepEqual(checkProposal(s, 'storage', { disk: '8192M' }), { item: 'storage', values: { disk: 8 } });
    assert.throws(() => checkProposal(s, 'storage', { disk: '1T' }), /64 GB at most/);
    assert.throws(() => checkProposal(s, 'climate', { temperature: 45 }), /30 at most/);
    assert.throws(() => checkProposal(s, 'climate', { fan: 'turbo' }), /one of off, low, high/);
    assert.throws(() => checkProposal(s, 'climate', { colour: 'red' }), /no field "colour"/);
    assert.throws(() => checkProposal(s, 'oven', { x: 1 }), /accepts climate, storage, door/);
    assert.throws(() => checkProposal(s, 'storage', {}), /needs disk/);
    assert.deepEqual(checkProposal(s, 'door', { who: 'Ann' }), { item: 'door', values: { who: 'Ann' }, for: '1h' });
    /* The first duration listed is the default, 'always' among them or not. */
    const kept = schemaOf([{ id: 'door', fields: [{ id: 'who', type: 'text' }], durations: ['1d', 'always'] }]);
    assert.equal(checkProposal(kept, 'door', { who: 'Ann' }).for, '1d');
    assert.equal(checkProposal(kept, 'door', { who: 'Ann' }, 'always').for, 'always');
    assert.throws(() => checkProposal(s, 'door', { who: 'Ann' }, 'always'), /one of 1h, 1d/);
    assert.throws(() => checkProposal(s, 'climate', { fan: 'low' }, '1d'), /not given for a while/);
    assert.equal(sizeMb('1.5G'), 1536);
    assert.match(sayProposable(s).join('\n'), /storage: Storage; disk\* \(8 GB to 64 GB\)/);
});

test('even at level free: asked of a person, applied only once approved, never "always"', async () => {
    const { k, applied } = setup('free');
    const { p, req } = await asked(k, { item: 'climate', values: { temperature: '22', fan: 'low' } });
    assert.ok(req, 'it waits for a person');
    assert.equal(applied.length, 0, 'nothing applied before the yes');
    assert.equal(req.card.kind, 'propose');
    assert.deepEqual(req.card.values, { temperature: 22, fan: 'low' });
    assert.deepEqual(req.card.fields, [{ id: 'temperature', label: 'Temperature', after: '22', now: '18' }, { id: 'fan', label: 'Fan', after: 'low', now: 'off' }]);
    assert.throws(() => k.decide(req.id, 'always', ME), /accepted once/);
    k.decide(req.id, 'yes', ME);
    const r = await p;
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /Done/);
    assert.deepEqual(applied, [{ verb: 'propose', item: 'climate', values: { temperature: 22, fan: 'low' } }]);
});

test('refused: nothing applied, the agent told; refused by the review before any card', async () => {
    const { k, applied } = setup('watch');
    const one = await asked(k, { item: 'storage', values: { disk: '30G' } });
    k.decide(one.req.id, 'no', ME, 'not now');
    const r = await one.p;
    assert.equal(r.ok, false); assert.match(r.text, /refused by Owner: "not now"/);
    const same = await k.act('propose', { target: 'glass', item: 'climate', values: { temperature: 18 }, why: 'w' }, BOT);
    assert.equal(same.ok, false); assert.match(same.text, /nothing would change/);
    assert.equal(k.approvals().length, 0);
    assert.equal(applied.length, 0);
});

test('a target whose connector lists nothing accepts no proposal; targets says what each accepts', async () => {
    const { k } = setup('propose');
    k.store.putTarget({ id: 'plain', title: 'Plain', kind: 'computer', connector: 'house2' });
    const k2 = keeper(mkdtempSync(join(tmpdir(), 'tether-propose-')), { connectors: { other: { run: async () => ({ text: '' }) }, ssh: null } });
    k2.store.putTarget({ id: 'plain', title: 'Plain', kind: 'computer', connector: 'other' }); k2.store.grant('plain', BOT.id, 'free');
    const none = await k2.act('propose', { target: 'plain', item: 'x', values: { a: 1 }, why: 'w' }, BOT);
    assert.equal(none.ok, false); assert.match(none.text, /accepts no proposal/);
    const list = await k.act('targets', {}, BOT);
    assert.match(list.text, /you may propose \(a person approves each\): tether propose glass ITEM/);
    assert.match(list.text, /door: Door code; who\*; for 1h\|1d/);
});

test('the command and the MCP tool say it the same way', () => {
    assert.deepEqual(read(['propose', 'glass', 'storage', 'disk=20G', '--why', 'Room']), ['propose', { target: 'glass', item: 'storage', values: { disk: '20G' }, why: 'Room' }]);
    assert.deepEqual(read(['propose', 'glass', 'door', 'who=Ann', '--for', '1d', '--why', 'w']), ['propose', { target: 'glass', item: 'door', values: { who: 'Ann' }, for: '1d', why: 'w' }]);
    assert.match(read(['propose', 'glass', 'storage', 'disk']).refused, /not field=value/);
    assert.match(read(['propose', 'glass']).refused, /tether propose TARGET ITEM/);
    const tool = TOOLS.find((t) => t.name === 'propose');
    assert.deepEqual(tool.inputSchema.required, ['target', 'item', 'values', 'why']);
    assert.equal(tool.annotations.readOnlyHint, false);
});
