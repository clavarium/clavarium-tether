/* SETTINGS A TARGET ACCEPTS PROPOSALS FOR: a host says, through a target's connector, which of its own settings an
 * agent may PROPOSE to change -- a machine's memory, an access for a day, a thermostat's temperature -- and how each
 * is bounded. The agent never changes one: `propose` makes the usual approval request, a person says yes or no, and
 * only then the connector applies it (connector.run('propose', target, { item, values, for })).
 *
 * THE SCHEMA, given by `connector.settings(target, ctx)` (a list, bounded and cleaned here):
 *
 *   { id, label, description,                 an item: its id (letters, digits, - _), a few words, one line
 *     fields: [{ id, label, type, unit?, min?, max?, steps?, values?, required? }],
 *     durations?: ['1h', '1d', 'always'] }    how long it may be given for (absent: for good)
 *
 *   type  'size'    a size, written 4G, 512M, 1.5T or a bare number in `unit` (MB or GB); kept in `unit`
 *         'number'  a whole number
 *         'choice'  one of `values`
 *         'text'    a line of text (200 characters)
 *   min, max  bounds (size and number: in `unit`); steps: the values offered -- a value between two is put on the
 *   next one up, never past the last.
 *
 * Pure: schemaOf(list), checkProposal(schema, item, values, duration), sayProposable(schema), sayValue(field, v). */
import { no, oneLine } from './verbs.mjs';

export const ITEMS_MAX = 20;
export const FIELDS_MAX = 12;
export const STEPS_MAX = 40;
export const DURATIONS = Object.freeze({ '15m': 15, '1h': 60, '4h': 240, '1d': 1440, '7d': 10080, '30d': 43200, always: null });
const TYPES = ['size', 'number', 'choice', 'text'];
const UNITS = ['MB', 'GB'];
const ID = /^[a-z][a-z0-9_-]{0,39}$/;

const nums = (list) => (Array.isArray(list) ? [...new Set(list.map(Number).filter((n) => Number.isFinite(n)))].sort((x, y) => x - y).slice(0, STEPS_MAX) : undefined);

/* A host's list, made safe: unknown keys dropped, each bounded; an item or field that is not one, left out. */
export function schemaOf(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const it of list.slice(0, ITEMS_MAX)) {
        if (!it || typeof it !== 'object' || !ID.test(String(it.id ?? ''))) continue;
        const fields = [];
        for (const f of Array.isArray(it.fields) ? it.fields.slice(0, FIELDS_MAX) : []) {
            if (!f || typeof f !== 'object' || !ID.test(String(f.id ?? '')) || !TYPES.includes(f.type)) continue;
            const field = { id: f.id, label: oneLine(f.label || f.id, 60), type: f.type };
            if (f.type === 'size') field.unit = UNITS.includes(f.unit) ? f.unit : 'MB';
            if (f.type === 'size' || f.type === 'number') {
                if (Number.isFinite(Number(f.min)) && f.min !== null && f.min !== undefined) field.min = Number(f.min);
                if (Number.isFinite(Number(f.max)) && f.max !== null && f.max !== undefined) field.max = Number(f.max);
                const steps = nums(f.steps); if (steps?.length) field.steps = steps;
            }
            if (f.type === 'choice') { field.values = (Array.isArray(f.values) ? f.values : []).map((v) => oneLine(v, 200)).filter(Boolean).slice(0, 200); if (!field.values.length) continue; }
            if (f.required === true) field.required = true;
            fields.push(field);
        }
        if (!fields.length) continue;
        const durations = Array.isArray(it.durations) ? it.durations.filter((d) => Object.hasOwn(DURATIONS, d)) : [];
        out.push({ id: it.id, label: oneLine(it.label || it.id, 60), description: oneLine(it.description, 200), fields, ...(durations.length ? { durations } : {}) });
    }
    return out;
}

/* '4G', '512 MB', '1.5t', '2' -> megabytes; a bare number is in `unit`. */
export function sizeMb(text, unit = 'MB') {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(t|tb|tib|g|gb|gib|m|mb|mib)?\s*$/i.exec(String(text ?? ''));
    if (!m) return null;
    const n = Number(m[1]); const u = (m[2] ?? '').toLowerCase()[0] ?? '';
    const mb = u === 't' ? n * 1048576 : u === 'g' ? n * 1024 : u === 'm' ? n : unit === 'GB' ? n * 1024 : n;
    return Number.isFinite(mb) && mb > 0 ? mb : null;
}
export const sayValue = (f, v) => (f.type === 'size' ? (f.unit === 'GB' ? `${v} GB` : v >= 1024 ? `${Number.isInteger(v / 1024) ? v / 1024 : (v / 1024).toFixed(1)} GB` : `${v} MB`) : String(v));

/* A proposal checked against the schema: { item, values, for } -- each value in its field's own form, a size or a
   number put on its next step. Refused (thrown, said to the agent) when it is not one the target accepts. */
export function checkProposal(schema, item, values, duration) {
    const it = schema.find((x) => x.id === item);
    if (!it) no(schema.length ? `no setting "${oneLine(item, 40)}" here: it accepts ${schema.map((x) => x.id).join(', ')}` : 'this target accepts no proposal');
    if (!values || typeof values !== 'object' || Array.isArray(values)) no(`values: an object, like {"${it.fields[0].id}": ...}`);
    const out = {};
    for (const [k, given] of Object.entries(values)) {
        const f = it.fields.find((x) => x.id === k);
        if (!f) no(`${it.id} has no field "${oneLine(k, 40)}": ${it.fields.map((x) => x.id).join(', ')}`);
        let v;
        if (f.type === 'choice') {
            v = oneLine(given, 200);
            if (!f.values.includes(v)) no(`${f.id}: one of ${f.values.slice(0, 20).join(', ')}${f.values.length > 20 ? ', ...' : ''}`);
        } else if (f.type === 'text') {
            v = oneLine(given, 200); if (!v) no(`${f.id}: a line of text`);
        } else {
            const raw = f.type === 'size' ? sizeMb(given, f.unit) : Number(given);
            if (raw === null || !Number.isFinite(raw)) no(`${f.id}: ${f.type === 'size' ? `a size, like 4G or 512M` : 'a number'}`);
            let n = f.type === 'size' ? (f.unit === 'GB' ? Math.ceil(raw / 1024) : Math.round(raw)) : Math.round(raw);
            if (f.min !== undefined && n < f.min) no(`${f.id}: ${sayValue(f, f.min)} at least`);
            if (f.max !== undefined && n > f.max) no(`${f.id}: ${sayValue(f, f.max)} at most`);
            if (f.steps) {
                const up = f.steps.find((s) => s >= n);
                if (up === undefined) no(`${f.id}: ${sayValue(f, f.steps.at(-1))} at most`);
                n = up;
            }
            v = n;
        }
        out[k] = v;
    }
    const missing = it.fields.filter((f) => f.required && out[f.id] === undefined);
    if (missing.length) no(`${it.id} needs ${missing.map((f) => f.id).join(', ')}`);
    if (!Object.keys(out).length) no(`say what to change: ${it.fields.map((f) => f.id).join(', ')}`);
    let length;
    if (it.durations) {
        length = duration === undefined || duration === null || duration === '' ? (it.durations.includes('always') ? 'always' : it.durations[0]) : oneLine(duration, 10);
        if (!it.durations.includes(length)) no(`for: one of ${it.durations.join(', ')}`);
    } else if (duration !== undefined && duration !== null && duration !== '' && duration !== 'always') no(`${it.id} is not given for a while: leave "for" out`);
    return { item: it.id, values: out, ...(length ? { for: length } : {}) };
}

/* What an agent reads of what a target accepts: one line an item. */
export function sayProposable(schema) {
    return schema.map((it) => {
        const fields = it.fields.map((f) => {
            const bounds = f.type === 'choice' ? (f.values.length <= 6 ? ` (${f.values.join('|')})` : ` (one of ${f.values.length})`)
                : f.steps ? ` (${sayValue(f, f.steps[0])} to ${sayValue(f, f.steps.at(-1))})`
                : f.min !== undefined || f.max !== undefined ? ` (${f.min !== undefined ? sayValue(f, f.min) : ''}..${f.max !== undefined ? sayValue(f, f.max) : ''})` : '';
            return `${f.id}${f.required ? '*' : ''}${bounds}`;
        });
        return `${it.id}: ${it.label}${it.description ? ` -- ${it.description}` : ''}; ${fields.join(', ')}${it.durations ? `; for ${it.durations.join('|')}` : ''}`;
    });
}
