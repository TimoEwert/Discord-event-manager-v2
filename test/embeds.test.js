const test = require('node:test');
const assert = require('node:assert/strict');
const { buildEventEmbed, buildEventComponents, buildDashboardEmbed, splitRoster, compositionText } = require('../src/embeds');
const commands = require('../src/commands');

function makeEvent(overrides = {}) {
    return {
        title: 'Ludra', description: 'Taktik: Kopf runter', time: 'x',
        eventType: 'raid', maxMembers: 10, bgImage: null,
        creator: '<@1>', creatorId: '1', channelId: 'c1', guildId: 'g1',
        startTimestamp: Date.UTC(2026, 11, 25, 19, 0), expireTimestamp: null,
        signups: new Map(), ...overrides
    };
}

function signup(ev, id, className, emoji, joinedAt) {
    ev.signups.set(id, { tag: `<@${id}>`, className, emoji, joinedAt });
}

test('Reserve: Reihenfolge nach Anmeldezeit, Überlauf in Reserve', () => {
    const ev = makeEvent({ eventType: 'group', maxMembers: 5 });
    for (let i = 0; i < 7; i++) signup(ev, `u${i}`, 'Magier', '🔥', 100 - i); // spätere IDs früher angemeldet
    const { main, reserve } = splitRoster(ev);
    assert.equal(main.length, 5);
    assert.deepEqual(reserve.map(([id]) => id), ['u1', 'u0']);
});

test('Zusammensetzung und Hinweis auf fehlende Rollen', () => {
    const ev = makeEvent();
    signup(ev, 'a', 'Templer', '🛡️', 1);
    signup(ev, 'b', 'Assasine', '🗡️', 2);
    signup(ev, 'c', 'Kantor', '⚜️', 3);
    assert.equal(compositionText(splitRoster(ev).main), '🛡️ 1 Tank · ⚜️ 1 Support · ⚔️ 1 DD');
    const json = buildEventEmbed(ev).toJSON();
    const comp = json.fields.find(f => f.name.includes('Zusammensetzung'));
    assert.match(comp.value, /Es fehlt noch: Heiler/);
    assert.match(json.fields.find(f => f.name.startsWith('👥')).value, /Assassine/);
    assert.match(json.fields.find(f => f.name.startsWith('🕒')).value, /<t:\d+:F>/);
});

test('Embed bleibt in Discord-Limits, auch bei vielen Reserve-Spielern und leerer Beschreibung', () => {
    const ev = makeEvent({ description: '' });
    for (let i = 0; i < 200; i++) signup(ev, `12345678901234567${i}`, 'Kleriker', '❤️', i);
    const json = buildEventEmbed(ev).toJSON();
    for (const f of json.fields) assert.ok(f.value.length <= 1024, f.name);
    assert.equal(json.description, undefined);
});

test('Dashboard: nur Events des Servers, sortiert nach Startzeit, max. 4096 Zeichen', () => {
    const events = new Map();
    events.set('m2', makeEvent({ title: 'Später', startTimestamp: 2000 }));
    events.set('m1', makeEvent({ title: 'Früher', startTimestamp: 1000 }));
    events.set('m3', makeEvent({ title: 'Anderer Server', guildId: 'g2' }));
    const desc = buildDashboardEmbed(events, 'g1').toJSON().description;
    assert.ok(desc.indexOf('Früher') < desc.indexOf('Später'));
    assert.ok(!desc.includes('Anderer Server'));

    const many = new Map();
    for (let i = 0; i < 100; i++) many.set(`m${i}`, makeEvent({ title: `Event ${i}`, startTimestamp: i }));
    const big = buildDashboardEmbed(many, 'g1').toJSON().description;
    assert.ok(big.length <= 4096);
    assert.match(big, /weitere Events/);
});

test('Komponenten und Slash-Commands sind gültig (Discord-Validierung)', () => {
    for (const row of buildEventComponents()) row.toJSON();
    const names = commands.map(c => c.toJSON().name);
    assert.deepEqual(names, ['event-create', 'dashboard', 'events', 'meine-events']);
    // Alte Custom-IDs bleiben kompatibel zu bereits geposteten Event-Nachrichten
    const ids = buildEventComponents().flatMap(r => r.toJSON().components.map(c => c.custom_id));
    assert.ok(ids.includes('select_class') && ids.includes('event_decline'));
});
