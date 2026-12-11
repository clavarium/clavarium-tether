/* Repeating events expanded by Tether itself (#514): Google's CalDAV sends a series unexpanded. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandSeries } from '../host/recur.mjs';

const VTZ = 'BEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\nX-LIC-LOCATION:Europe/Paris\r\nBEGIN:DAYLIGHT\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nTZNAME:CEST\r\nDTSTART:19700329T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nEND:DAYLIGHT\r\nBEGIN:STANDARD\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nTZNAME:CET\r\nDTSTART:19701025T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nEND:STANDARD\r\nEND:VTIMEZONE';
const cal = (...events) => `BEGIN:VCALENDAR\r\nPRODID:-//Google Inc//Google Calendar 70.9054//EN\r\nVERSION:2.0\r\nCALSCALE:GREGORIAN\r\n${VTZ}\r\n${events.join('\r\n')}\r\nEND:VCALENDAR\r\n`;
const ev = (lines) => `BEGIN:VEVENT\r\n${lines.join('\r\n')}\r\nEND:VEVENT`;
const starts = (data, fromDay, toDay) => expandSeries(data, { fromDay, toDay }).map((x) => x.start).sort();
const series = (rule, start = 'DTSTART;TZID=Europe/Paris:20261128T100000', end = 'DTEND;TZID=Europe/Paris:20261128T110000', more = []) =>
    cal(ev([start, end, `RRULE:${rule}`, 'DTSTAMP:20261201T080000Z', 'UID:s1@example.com', 'SUMMARY:x', ...more]));

/* The owner's case, as Google sends it: a daily series, a date removed, two dates moved. */
const NURSE = cal(
    ev(['DTSTART;TZID=Europe/Paris:20261128T100000', 'DTEND;TZID=Europe/Paris:20261128T110000', 'RRULE:FREQ=DAILY', 'EXDATE;TZID=Europe/Paris:20261212T100000',
        'DTSTAMP:20261211T090000Z', 'UID:cdhm2or6@example.com', 'CREATED:20261127T180000Z', 'LAST-MODIFIED:20261209T170000Z', 'SEQUENCE:0', 'STATUS:CONFIRMED', 'SUMMARY:maud infirmère', 'TRANSP:OPAQUE',
        'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT30M', 'END:VALARM']),
    ev(['DTSTART;TZID=Europe/Paris:20261210T120000', 'DTEND;TZID=Europe/Paris:20261210T130000', 'DTSTAMP:20261211T090000Z', 'UID:cdhm2or6@example.com', 'RECURRENCE-ID;TZID=Europe/Paris:20261210T100000', 'SEQUENCE:1', 'SUMMARY:maud infirmère']),
    ev(['DTSTART;TZID=Europe/Paris:20261218T120000', 'DTEND;TZID=Europe/Paris:20261218T130000', 'DTSTAMP:20261211T090000Z', 'UID:cdhm2or6@example.com', 'RECURRENCE-ID;TZID=Europe/Paris:20261218T100000', 'SEQUENCE:1', 'SUMMARY:maud infirmère']),
);

test('a daily series sent unexpanded: every day of the window, a removed date out, a moved date at its new time', () => {
    const got = expandSeries(NURSE, { fromDay: '2026-12-08', toDay: '2026-12-21' });
    const days = got.map((x) => x.start).sort();
    assert.equal(days.length, 13, '14 days, one removed');
    assert.ok(!days.some((d) => d.startsWith('2026-12-12')), 'EXDATE');
    assert.ok(days.includes('2026-12-10 12:00') && !days.includes('2026-12-10 10:00'), 'moved: its new time only');
    assert.ok(days.includes('2026-12-18 12:00') && !days.includes('2026-12-18 10:00'));
    assert.ok(days.includes('2026-12-09 10:00') && days.includes('2026-12-21 10:00'));
    assert.ok(!days.some((d) => d < '2026-12-08'), 'the series\' first day (11-28) is not this window\'s');
    const one = got.find((x) => x.start === '2026-12-09 10:00');
    assert.equal(one.end, '2026-12-09 11:00');
    assert.match(one.block, /SUMMARY:maud infirmère/);
});

test('a wall-clock time stays put across a clock change; a UTC time follows UTC', () => {
    assert.deepEqual(starts(series('FREQ=DAILY', 'DTSTART;TZID=Europe/Paris:20270327T100000', 'DTEND;TZID=Europe/Paris:20270327T110000'), '2027-03-27', '2027-03-29'),
        ['2027-03-27 10:00', '2027-03-28 10:00', '2027-03-29 10:00']);
    assert.deepEqual(starts(series('FREQ=DAILY', 'DTSTART:20270327T090000Z', 'DTEND:20270327T100000Z'), '2027-03-27', '2027-03-29'),
        ['2027-03-27 10:00', '2027-03-28 11:00', '2027-03-29 11:00']);
});

test('weekly: BYDAY, INTERVAL, COUNT, UNTIL', () => {
    /* Every other week, Monday and Thursday, from Monday 2026-11-30. */
    assert.deepEqual(starts(series('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH', 'DTSTART;TZID=Europe/Paris:20261130T090000', 'DTEND;TZID=Europe/Paris:20261130T100000'), '2026-11-30', '2026-12-31'),
        ['2026-11-30 09:00', '2026-12-03 09:00', '2026-12-14 09:00', '2026-12-17 09:00', '2026-12-28 09:00', '2026-12-31 09:00']);
    /* COUNT counts from the first date, not from the window. */
    assert.deepEqual(starts(series('FREQ=WEEKLY;COUNT=4', 'DTSTART;TZID=Europe/Paris:20261103T080000', 'DTEND;TZID=Europe/Paris:20261103T090000'), '2026-11-20', '2027-01-31'),
        ['2026-11-24 08:00']);
    /* UNTIL in UTC (as Google writes it), the last date kept. */
    assert.deepEqual(starts(series('FREQ=WEEKLY;UNTIL=20261215T225959Z', 'DTSTART;TZID=Europe/Paris:20261201T120000', 'DTEND;TZID=Europe/Paris:20261201T130000'), '2026-12-01', '2027-01-31'),
        ['2026-12-01 12:00', '2026-12-08 12:00', '2026-12-15 12:00']);
});

test('monthly and yearly: a ranked weekday, a month day, all-day dates, a missing 31st', () => {
    assert.deepEqual(starts(series('FREQ=MONTHLY;BYDAY=-1FR', 'DTSTART;TZID=Europe/Paris:20261127T180000', 'DTEND;TZID=Europe/Paris:20261127T190000'), '2026-12-01', '2027-02-28'),
        ['2026-12-25 18:00', '2027-01-29 18:00', '2027-02-26 18:00']);
    assert.deepEqual(starts(series('FREQ=MONTHLY;BYDAY=2TU', 'DTSTART;TZID=Europe/Paris:20261208T140000', 'DTEND;TZID=Europe/Paris:20261208T150000'), '2026-12-01', '2027-01-31'),
        ['2026-12-08 14:00', '2027-01-12 14:00']);
    assert.deepEqual(starts(series('FREQ=MONTHLY', 'DTSTART;TZID=Europe/Paris:20261031T090000', 'DTEND;TZID=Europe/Paris:20261031T100000'), '2026-11-01', '2027-01-31'),
        ['2026-12-31 09:00', '2027-01-31 09:00'], 'no 31 November');
    assert.deepEqual(starts(series('FREQ=MONTHLY;BYMONTHDAY=1,15', 'DTSTART;TZID=Europe/Paris:20261201T090000', 'DTEND;TZID=Europe/Paris:20261201T093000'), '2026-12-01', '2027-01-10'),
        ['2026-12-01 09:00', '2026-12-15 09:00', '2027-01-01 09:00']);
    /* A birthday, all day, as Google writes one: the date only, its end the next day. */
    const bd = expandSeries(series('FREQ=YEARLY', 'DTSTART;VALUE=DATE:20241214', 'DTEND;VALUE=DATE:20241215'), { fromDay: '2026-12-08', toDay: '2026-12-21' });
    assert.deepEqual(bd.map((x) => [x.start, x.end]), [['2026-12-14', '2026-12-15']]);
    assert.deepEqual(starts(series('FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'DTSTART;VALUE=DATE:20250330', 'DTEND;VALUE=DATE:20250331'), '2026-01-01', '2027-12-31'),
        ['2026-03-29', '2027-03-28']);
    assert.deepEqual(starts(series('FREQ=DAILY;UNTIL=20261203', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261202'), '2026-11-01', '2026-12-31'),
        ['2026-12-01', '2026-12-02', '2026-12-03']);
});

test('an all-day event crossing into the window counts; a cancelled moved date is out; a server that expanded is left alone', () => {
    assert.deepEqual(starts(series('FREQ=WEEKLY', 'DTSTART;VALUE=DATE:20261205', 'DTEND;VALUE=DATE:20261208'), '2026-12-07', '2026-12-08'), ['2026-12-05']);
    const cancelled = cal(
        ev(['DTSTART;TZID=Europe/Paris:20261201T100000', 'DTEND;TZID=Europe/Paris:20261201T110000', 'RRULE:FREQ=DAILY;COUNT=3', 'UID:c', 'SUMMARY:x']),
        ev(['DTSTART;TZID=Europe/Paris:20261202T100000', 'DTEND;TZID=Europe/Paris:20261202T110000', 'RECURRENCE-ID;TZID=Europe/Paris:20261202T100000', 'STATUS:CANCELLED', 'UID:c', 'SUMMARY:x']));
    assert.deepEqual(starts(cancelled, '2026-12-01', '2026-12-31'), ['2026-12-01 10:00', '2026-12-03 10:00']);
    const done = cal(ev(['DTSTART:20261202T090000Z', 'DTEND:20261202T100000Z', 'RECURRENCE-ID:20261202T090000Z', 'UID:e', 'SUMMARY:x']));
    assert.equal(expandSeries(done, { fromDay: '2026-12-01', toDay: '2026-12-31' }), null);
    assert.equal(expandSeries(cal(ev(['DTSTART;TZID=Europe/Paris:20261208T113000', 'DTEND;TZID=Europe/Paris:20261208T120000', 'UID:o', 'SUMMARY:Livraison DPD'])), { fromDay: '2026-12-01', toDay: '2026-12-31' }), null,
        'a one-off event: the time zone\'s own RRULE lines are not a series');
});

test('a rule never runs away: a daily series over a long window is capped', () => {
    const n = expandSeries(series('FREQ=DAILY', 'DTSTART;TZID=Europe/Paris:19000101T100000', 'DTEND;TZID=Europe/Paris:19000101T110000'), { fromDay: '2026-01-01', toDay: '2029-12-31' }).length;
    assert.ok(n > 0 && n <= 1000, `${n}`);
});
