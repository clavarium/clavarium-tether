/* A REPEATING EVENT'S DATES IN A WINDOW (#514). A CalDAV server is asked to
 * expand a series (<C:expand>), but Google's does not: it sends the series'
 * own part once (RRULE) and the dates changed on their own (RECURRENCE-ID).
 * Shown as is, a nurse coming every day appeared on her first day and on the
 * changed days only. Here the series is expanded for the window, the RFC 5545
 * way, for what calendars write: FREQ DAILY / WEEKLY / MONTHLY / YEARLY,
 * INTERVAL, COUNT, UNTIL, BYDAY (with its rank: 2TU, -1FR), BYMONTHDAY,
 * BYMONTH, BYSETPOS, WKST; EXDATE removes a date; a date changed on its own
 * (RECURRENCE-ID) replaces its date. No dependency.
 *
 * Times: a time in its own zone (TZID) or floating repeats on its wall clock,
 * as written -- 10:00 stays 10:00 across a clock change, and it is shown as
 * written, like every other time of this connector (readTime); a UTC time
 * (…Z) repeats in UTC and is shown in the person's zone. An all-day date
 * repeats as a date. */
import { readTime, unfold } from './dav.mjs';

const DAY = 86_400_000;
const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/* Past these, a series stops being expanded: a reply stays bounded whatever a rule says. */
export const RECUR_MAX = 1000;
const PERIODS_MAX = 50_000;

/* A VEVENT's own lines (alarms left out): [{ name, params, value }]. */
function linesOf(block) {
    const out = []; let depth = 0;
    for (const l of unfold(block).split(/\r?\n/)) {
        if (/^BEGIN:/i.test(l)) { depth++; continue; }
        if (/^END:/i.test(l)) { depth--; continue; }
        if (depth !== 1) continue;
        const m = /^([A-Za-z0-9-]+)((?:;[^:]*)?):(.*)$/.exec(l);
        if (m) out.push({ name: m[1].toUpperCase(), params: m[2], value: m[3].trim() });
    }
    return out;
}
/* One iCalendar time: its wall clock as a UTC-based number (so that day
   arithmetic never meets a clock change), whether it is a date, whether UTC. */
function timeOf(value, params = '') {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(value).trim());
    if (!m) return null;
    return { t: Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)), date: !m[4] || /VALUE=DATE(?!-)/i.test(params), utc: Boolean(m[7]) };
}
const pad = (n) => String(n).padStart(2, '0');
/* A time as the person reads it, the same as readTime: "2026-12-10 10:00", or "2026-12-10". */
function said(t, { date, utc }) {
    const d = new Date(t);
    const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    if (date) return day;
    if (utc) return readTime({ value: `${day.replace(/-/g, '')}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z` });
    return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
/* What names one date of the series (EXDATE, RECURRENCE-ID): its words, as read. */
const keyOf = (value, params) => { const x = timeOf(value, params); return x ? said(x.t, x) : null; };
/* A length: P1D, PT1H30M, -P1W... in ms. */
function durationOf(v) {
    const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(v ?? '').trim());
    if (!m) return null;
    const ms = ((+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * DAY) + ((+(m[4] ?? 0) * 60 + +(m[5] ?? 0)) * 60 + +(m[6] ?? 0)) * 1000;
    return m[1] === '-' ? -ms : ms;
}
export function ruleOf(text) {
    const r = {};
    for (const part of String(text).split(';')) { const [k, v] = part.split('='); if (k && v !== undefined) r[k.trim().toUpperCase()] = v.trim(); }
    const nums = (v) => (v ? v.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0) : []);
    return {
        freq: String(r.FREQ ?? '').toUpperCase(),
        interval: Math.max(1, parseInt(r.INTERVAL ?? '1', 10) || 1),
        count: r.COUNT ? Math.max(0, parseInt(r.COUNT, 10) || 0) : null,
        until: r.UNTIL ?? null,
        byday: r.BYDAY ? r.BYDAY.split(',').map((x) => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(x.trim())).filter(Boolean).map((m) => ({ n: m[1] ? +m[1] : 0, wd: WD.indexOf(m[2].toUpperCase()) })) : [],
        bymonthday: nums(r.BYMONTHDAY),
        bymonth: nums(r.BYMONTH),
        bysetpos: nums(r.BYSETPOS),
        wkst: WD.indexOf(String(r.WKST ?? 'MO').toUpperCase()) === -1 ? 1 : WD.indexOf(String(r.WKST ?? 'MO').toUpperCase()),
    };
}
const dayOf = (y, mo, d) => Date.UTC(y, mo, d);
const daysIn = (y, mo) => new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
/* The days of a span [first, last] (day numbers) a BYDAY list keeps, its ranks counted inside the span. */
function bydayIn(first, last, byday) {
    const out = [];
    for (const { n, wd } of byday) {
        const all = [];
        for (let t = first; t <= last; t += DAY) if (new Date(t).getUTCDay() === wd) all.push(t);
        if (!n) out.push(...all); else { const pick = n > 0 ? all[n - 1] : all[all.length + n]; if (pick !== undefined) out.push(pick); }
    }
    return out;
}
/* The candidate days of one period of the rule, sorted. */
function daysOfPeriod(rule, start, p) {
    const s = new Date(start);
    const y0 = s.getUTCFullYear(); const m0 = s.getUTCMonth(); const d0 = s.getUTCDate();
    let days = [];
    const inMonth = (y, mo) => {
        const last = daysIn(y, mo);
        if (rule.bymonthday.length) {
            let ds = rule.bymonthday.map((n) => (n > 0 ? n : last + n + 1)).filter((n) => n >= 1 && n <= last).map((n) => dayOf(y, mo, n));
            if (rule.byday.length) ds = ds.filter((t) => rule.byday.some((b) => b.wd === new Date(t).getUTCDay()));
            return ds;
        }
        if (rule.byday.length) return bydayIn(dayOf(y, mo, 1), dayOf(y, mo, last), rule.byday);
        return d0 <= last ? [dayOf(y, mo, d0)] : [];   /* the 31st: months without one are skipped (RFC 5545) */
    };
    if (rule.freq === 'DAILY') {
        const t = dayOf(y0, m0, d0) + p * rule.interval * DAY;
        days = [t];
        const d = new Date(t);
        if (rule.byday.length && !rule.byday.some((b) => b.wd === d.getUTCDay())) days = [];
        if (rule.bymonthday.length && !rule.bymonthday.some((n) => (n > 0 ? n : daysIn(d.getUTCFullYear(), d.getUTCMonth()) + n + 1) === d.getUTCDate())) days = [];
    } else if (rule.freq === 'WEEKLY') {
        const weekStart = dayOf(y0, m0, d0) - (((s.getUTCDay() - rule.wkst) + 7) % 7) * DAY + p * rule.interval * 7 * DAY;
        const wds = rule.byday.length ? rule.byday.map((b) => b.wd) : [s.getUTCDay()];
        for (let i = 0; i < 7; i++) { const t = weekStart + i * DAY; if (wds.includes(new Date(t).getUTCDay())) days.push(t); }
    } else if (rule.freq === 'MONTHLY') {
        const k = m0 + p * rule.interval; const y = y0 + Math.floor(k / 12); const mo = ((k % 12) + 12) % 12;
        days = inMonth(y, mo);
    } else if (rule.freq === 'YEARLY') {
        const y = y0 + p * rule.interval;
        if (rule.bymonth.length) for (const mo of rule.bymonth) days.push(...inMonth(y, mo - 1));
        else if (rule.byday.length && !rule.bymonthday.length) days = bydayIn(dayOf(y, 0, 1), dayOf(y, 11, 31), rule.byday);
        else if (rule.bymonthday.length) days = inMonth(y, m0);
        else days = daysIn(y, m0) >= d0 ? [dayOf(y, m0, d0)] : [];   /* 29 February: only leap years */
    } else return null;
    if (rule.bymonth.length && rule.freq !== 'YEARLY') days = days.filter((t) => rule.bymonth.includes(new Date(t).getUTCMonth() + 1));
    days = [...new Set(days)].sort((a, b) => a - b);
    if (rule.bysetpos.length) days = rule.bysetpos.map((n) => (n > 0 ? days[n - 1] : days[days.length + n])).filter((t) => t !== undefined).sort((a, b) => a - b);
    return days;
}
/* The start times of a rule from `start` (a wall-clock number), in order; COUNT counts from the first. */
export function* occurrences(rule, start) {
    const timeOfDay = start - Math.floor(start / DAY) * DAY;
    let n = 0;
    for (let p = 0; p < PERIODS_MAX; p++) {
        const days = daysOfPeriod(rule, start, p);
        if (days === null) return;
        for (const d of days) {
            const t = d + timeOfDay;
            if (t < start) continue;
            if (rule.count !== null && n >= rule.count) return;
            n++;
            yield t;
        }
        if (rule.count !== null && n >= rule.count) return;
    }
}

/* One CalDAV resource (a series and its dates changed on their own) as the
   blocks a list shows, in the window [fromDay, toDay] (days, both kept):
   { block, start, end } -- `block` the VEVENT text read for the rest
   (title, place...), `start`/`end` the occurrence's own times as read.
   null when the resource holds no series to expand (the server did it). */
export function expandSeries(data, { fromDay, toDay }) {
    const blocks = [...String(data).matchAll(/BEGIN:VEVENT\r?\n[\s\S]*?END:VEVENT/gi)].map((m) => m[0]);
    const masters = blocks.filter((b) => { const l = linesOf(b); return l.some((x) => x.name === 'RRULE') && !l.some((x) => x.name === 'RECURRENCE-ID'); });
    if (!masters.length) return null;
    const out = [];
    const inWindow = (s, e) => s.slice(0, 10) <= toDay && (e || s).slice(0, 10) >= fromDay;
    /* Dates changed on their own: kept where they now are, and their own date no longer the rule's. */
    const changed = new Map();
    for (const b of blocks.filter((x) => !masters.includes(x))) {
        const l = linesOf(b);
        const rid = l.find((x) => x.name === 'RECURRENCE-ID');
        const uid = l.find((x) => x.name === 'UID')?.value ?? '';
        if (rid) changed.set(`${uid}|${keyOf(rid.value, rid.params)}`, true);
        if (l.some((x) => x.name === 'STATUS' && /^CANCELLED$/i.test(x.value))) continue;
        const ds = l.find((x) => x.name === 'DTSTART'); const de = l.find((x) => x.name === 'DTEND');
        const s = ds ? readTime(ds) : ''; const e = de ? readTime(de) : '';
        if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s) || inWindow(s, e)) out.push({ block: b, start: s, end: e });
    }
    for (const m of masters) {
        const l = linesOf(m);
        const uid = l.find((x) => x.name === 'UID')?.value ?? '';
        const ds = l.find((x) => x.name === 'DTSTART');
        const st = ds && timeOf(ds.value, ds.params);
        const rule = ruleOf(l.find((x) => x.name === 'RRULE').value);
        if (!st || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)) {
            /* A rule this does not know (hourly...): the series' own part, as before. */
            out.push({ block: m, start: ds ? readTime(ds) : '', end: '' });
            continue;
        }
        const de = l.find((x) => x.name === 'DTEND'); const et = de && timeOf(de.value, de.params);
        let len = et ? et.t - st.t : durationOf(l.find((x) => x.name === 'DURATION')?.value);
        if (len === null || len === undefined || Number.isNaN(len)) len = st.date ? DAY : 0;
        if (et && et.utc !== st.utc && !st.date) len = 0;   /* a start and an end in two different clocks: no length guessed */
        const gone = new Set(l.filter((x) => x.name === 'EXDATE').flatMap((x) => x.value.split(',').map((v) => keyOf(v, x.params))).filter(Boolean));
        /* UNTIL (UTC, or a date): compared on what is read -- the day, for an all-day series or a date UNTIL. */
        const until = rule.until ? keyOf(rule.until, '') : null;
        const past = (s) => until !== null && (st.date || until.length === 10 ? s.slice(0, 10) > until.slice(0, 10) : s > until);
        let n = 0;
        for (const t of occurrences(rule, st.t)) {
            const s = said(t, st);
            if (s.slice(0, 10) > toDay || past(s)) break;
            const e = len ? said(t + len, st) : '';
            if (gone.has(s) || changed.has(`${uid}|${s}`) || !inWindow(s, e)) continue;
            out.push({ block: m, start: s, end: e });
            if (++n >= RECUR_MAX) break;
        }
    }
    return out;
}
