const test = require('node:test');
const assert = require('node:assert/strict');
const { parseEventTime, berlinToUtc, formatBerlin, formatInput } = require('../src/time');

// Fester Bezugspunkt: Mi, 01.12.2026 12:00 Uhr Berlin (= 11:00 UTC)
const NOW = Date.UTC(2026, 11, 1, 11, 0);

test('Winterzeit: 25.12.2026 20:00 Berlin = 19:00 UTC', () => {
    const r = parseEventTime('25.12.2026 20:00', NOW);
    assert.equal(r.ok, true);
    assert.equal(r.timestamp, Date.UTC(2026, 11, 25, 19, 0));
});

test('Sommerzeit: 01.07.2027 20:00 Berlin = 18:00 UTC', () => {
    const r = parseEventTime('01.07.2027 20:00', NOW);
    assert.equal(r.timestamp, Date.UTC(2027, 6, 1, 18, 0));
});

test('Zeitumstellung März/Oktober korrekt', () => {
    assert.equal(berlinToUtc(2027, 3, 28, 1, 30), Date.UTC(2027, 2, 28, 0, 30)); // noch Winterzeit
    assert.equal(berlinToUtc(2027, 3, 28, 3, 30), Date.UTC(2027, 2, 28, 1, 30)); // schon Sommerzeit
    assert.equal(berlinToUtc(2027, 10, 31, 4, 0), Date.UTC(2027, 9, 31, 3, 0));
});

test('ungültige Daten werden abgelehnt', () => {
    assert.equal(parseEventTime('31.02.2027 20:00', NOW).ok, false);
    assert.equal(parseEventTime('25.12.2026 25:00', NOW).ok, false);
    assert.equal(parseEventTime('irgendwann', NOW).ok, false);
    assert.equal(parseEventTime('', NOW).ok, false);
    assert.equal(parseEventTime('25.12.2026', NOW).ok, false, 'Uhrzeit fehlt');
});

test('Vergangenheit und ferne Zukunft werden abgelehnt', () => {
    assert.match(parseEventTime('30.11.2026 20:00', NOW).error, /Vergangenheit/);
    assert.equal(parseEventTime('heute 10:00', NOW).ok, false);
    assert.equal(parseEventTime('01.01.2029 20:00', NOW).ok, false);
});

test('Varianten: Jahr kurz, ohne Jahr, "Uhr", "um", ISO', () => {
    const expected = Date.UTC(2026, 11, 25, 19, 0);
    for (const input of ['25.12.26 20:00', '25.12. 20:00', '25.12.2026 20 Uhr', '25.12.2026, 20.00', '25.12.2026 um 20:00 Uhr', '2026-12-25 20:00', '  25.12.2026   20:00 ']) {
        const r = parseEventTime(input, NOW);
        assert.equal(r.ok, true, input);
        assert.equal(r.timestamp, expected, input);
    }
});

test('ohne Jahr und schon vorbei -> nächstes Jahr', () => {
    const r = parseEventTime('15.01. 20:00', NOW);
    assert.equal(r.timestamp, Date.UTC(2027, 0, 15, 19, 0));
});

test('heute / morgen / übermorgen / nur Uhrzeit', () => {
    assert.equal(parseEventTime('heute 20:00', NOW).timestamp, Date.UTC(2026, 11, 1, 19, 0));
    assert.equal(parseEventTime('20:00', NOW).timestamp, Date.UTC(2026, 11, 1, 19, 0));
    assert.equal(parseEventTime('morgen 19:30', NOW).timestamp, Date.UTC(2026, 11, 2, 18, 30));
    assert.equal(parseEventTime('Übermorgen 20 Uhr', NOW).timestamp, Date.UTC(2026, 11, 3, 19, 0));
});

test('Wochentage (01.12.2026 ist ein Dienstag)', () => {
    assert.equal(parseEventTime('Freitag 20:00', NOW).timestamp, Date.UTC(2026, 11, 4, 19, 0));
    assert.equal(parseEventTime('fr. 20 uhr', NOW).timestamp, Date.UTC(2026, 11, 4, 19, 0));
    assert.equal(parseEventTime('Dienstag 20:00', NOW).timestamp, Date.UTC(2026, 11, 1, 19, 0), 'heute, noch in der Zukunft');
    assert.equal(parseEventTime('Dienstag 09:00', NOW).timestamp, Date.UTC(2026, 11, 8, 8, 0), 'heute vorbei -> nächste Woche');
    assert.equal(parseEventTime('Montag', NOW).ok, false, 'Uhrzeit fehlt');
});

test('Formatierung in deutscher Zeit, unabhängig von der Server-Zeitzone', () => {
    const ts = Date.UTC(2026, 11, 25, 19, 0);
    assert.equal(formatInput(ts), '25.12.2026 20:00');
    assert.match(formatBerlin(ts), /25\.12\.2026.*20:00 Uhr/);
    assert.equal(parseEventTime(formatInput(ts), NOW).timestamp, ts, 'Rundreise');
});
