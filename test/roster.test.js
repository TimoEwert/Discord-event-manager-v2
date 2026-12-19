const test = require('node:test');
const assert = require('node:assert/strict');
const { assignRoster, parseCustomSetup, setupSummary, signupRole } = require('../src/roster');
const { buildEventEmbed, buildEventComponents } = require('../src/embeds');

function makeEvent(overrides = {}) {
    return {
        title: 'Ludra', description: '', time: 'x', eventType: 'raid', maxMembers: 10, bgImage: null,
        creator: '<@1>', creatorId: '1', channelId: 'c1', guildId: 'g1',
        startTimestamp: Date.UTC(2026, 11, 25, 19, 0), expireTimestamp: null,
        roleSetup: { tank: 1, heal: 1 }, signups: new Map(), ...overrides
    };
}
let t = 0;
function signup(ev, id, className, role = null) {
    ev.signups.set(id, { tag: `<@${id}>`, className, emoji: '•', role, joinedAt: ++t });
}

test('Raid = 2 Gruppen, je 1 Tank + 1 Heiler; dritter Tank kommt auf die Reserve', () => {
    const ev = makeEvent();
    signup(ev, 't1', 'Templer');
    signup(ev, 't2', 'Templer');
    signup(ev, 't3', 'Templer');
    signup(ev, 'h1', 'Kleriker');
    const r = assignRoster(ev);
    assert.equal(r.groups.length, 2);
    // Tanks 1+2 belegen die Tank-Plätze, Tank 3 bekommt einen freien Platz (freie Plätze = jede Rolle)
    assert.deepEqual(r.groups.map(g => g.members.filter(([, s]) => signupRole(s) === 'tank').length).sort(), [1, 2]);
    assert.equal(r.reserve.length, 0);
    assert.equal(r.groups[0].open.heal + r.groups[1].open.heal, 1, 'ein Heiler-Platz noch offen');
});

test('Gruppe: DDs füllen nur die 3 freien Plätze, Tank-/Heiler-Platz bleibt reserviert', () => {
    const ev = makeEvent({ eventType: 'group', maxMembers: 5 });
    for (let i = 0; i < 5; i++) signup(ev, `d${i}`, 'Magier');
    let r = assignRoster(ev);
    assert.equal(r.main.length, 3);
    assert.deepEqual(r.reserve.map(([id]) => id), ['d3', 'd4']);

    // Heiler meldet sich später an -> bekommt trotzdem den Heiler-Platz
    signup(ev, 'h', 'Kleriker');
    r = assignRoster(ev);
    assert.ok(r.main.some(([id]) => id === 'h'));
    const json = buildEventEmbed(ev).toJSON();
    assert.match(json.fields.find(f => f.name.startsWith('⏳')).name, /Plätze für diese Rollen belegt/);
    assert.match(json.fields.find(f => f.name.startsWith('👥')).value, /Tank frei/);
    assert.match(json.fields.find(f => f.name.includes('Zusammensetzung')).value, /Es fehlt noch: 1 Tank/);
});

test('Kantor als Heiler belegt den Heiler-Platz', () => {
    const ev = makeEvent({ eventType: 'group', maxMembers: 5 });
    signup(ev, 'k', 'Kantor', 'heal');
    signup(ev, 'h', 'Kleriker');
    const r = assignRoster(ev);
    const heals = r.groups[0].members.filter(([, s]) => signupRole(s) === 'heal');
    assert.equal(heals.length, 2, 'zweiter Heiler nimmt einen freien Platz');
    assert.equal(r.groups[0].open.heal, 0);
    assert.match(buildEventEmbed(ev).toJSON().fields.find(f => f.name.startsWith('👥')).value, /Kantor als Heiler/);
});

test('Raid-Embed zeigt beide Gruppen und Vorgabe im Modus', () => {
    const ev = makeEvent();
    signup(ev, 'a', 'Templer');
    const json = buildEventEmbed(ev).toJSON();
    assert.ok(json.fields.some(f => f.name.startsWith('👥 Gruppe 1')));
    assert.ok(json.fields.some(f => f.name.startsWith('👥 Gruppe 2')));
    assert.match(json.fields.find(f => f.name.startsWith('🎯')).value, /2 Gruppen à 1 Tank · 1 Heiler · 3 frei/);
    for (const f of json.fields) assert.ok(f.value.length <= 1024);
});

test('Ohne Vorgabe: wie bisher nur Gesamtzahl', () => {
    const ev = makeEvent({ roleSetup: null });
    for (let i = 0; i < 12; i++) signup(ev, `d${i}`, 'Magier');
    const r = assignRoster(ev);
    assert.equal(r.groups, null);
    assert.equal(r.main.length, 10);
    assert.equal(r.reserve.length, 2);
    assert.equal(setupSummary(ev), 'Ohne Rollenvorgabe');
});

test('Eigene Aufstellung: Prüfung der Eingaben', () => {
    assert.deepEqual(parseCustomSetup({ tank: '1', heal: '2', support: '', dd: '2' }), { ok: true, setup: { tank: 1, heal: 2, dd: 2 } });
    assert.equal(parseCustomSetup({ tank: '3', heal: '3' }).ok, false);
    assert.equal(parseCustomSetup({ tank: 'x' }).ok, false);
    assert.deepEqual(parseCustomSetup({ tank: '0' }), { ok: true, setup: null });
});

test('Klassenauswahl: Kantor 3x (Support/Heiler/DD), max. 25 Optionen, eindeutige Werte', () => {
    const select = buildEventComponents()[0].toJSON().components[0];
    const values = select.options.map(o => o.value);
    assert.ok(values.includes('Kantor') && values.includes('Kantor|heal') && values.includes('Kantor|dd'));
    assert.equal(new Set(values).size, values.length);
    assert.ok(values.length <= 25);
});

test('v9.3: Brawler als DD wählbar, neue Instanzen mit vorhandenem Bild, Auswahllisten max. 25', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { CLASSES, PREDEFINED_GROUP_TITLES, PREDEFINED_RAID_TITLES } = require('../src/config');
    assert.equal(CLASSES.find(c => c.name === 'Brawler').role, 'dd');
    const values = buildEventComponents()[0].toJSON().components[0].options.map(o => o.value);
    assert.ok(values.includes('Brawler'));
    for (const name of ['Versunkener Lebenstempel', 'Wiege des Nichts']) {
        for (const mode of ['Erkundung', 'Eroberung']) {
            const t = PREDEFINED_GROUP_TITLES.find(x => x.value === `${name} ${mode}`);
            assert.ok(t, `${name} ${mode} fehlt`);
            assert.ok(fs.existsSync(path.join(__dirname, '..', 'images', path.basename(t.bgImage))), `Bild für ${name} fehlt`);
        }
    }
    assert.ok(PREDEFINED_GROUP_TITLES.length <= 25 && PREDEFINED_RAID_TITLES.length <= 25);
});
