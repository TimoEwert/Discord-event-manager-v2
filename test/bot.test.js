// Durchlauftest des kompletten Bots mit simuliertem Discord-Client und In-Memory-PostgreSQL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { newDb } = require('pg-mem');

let fakeClient;
const users = new Map();
const channels = new Map();
let msgCounter = 1000;

function getUser(id) {
    if (!users.has(id)) users.set(id, { id, tag: `user${id}`, dms: [], async send(p) { this.dms.push(typeof p === 'string' ? p : p.content); return {}; } });
    return users.get(id);
}

function makeChannel(id, guildId) {
    const messages = new Map();
    const channel = {
        id, guildId, sent: [],
        isTextBased: () => true,
        permissionsFor: () => ({ has: () => true }),
        messages: {
            cache: messages,
            fetch: async (mid) => { if (!messages.has(mid)) throw new Error('Unknown Message'); return messages.get(mid); }
        },
        async send(payload) {
            const msg = {
                id: String(msgCounter++), payload, deleted: false,
                url: `https://discord.com/channels/${guildId}/${id}/x`,
                async edit(p) { this.payload = { ...this.payload, ...p }; return this; },
                async delete() { this.deleted = true; messages.delete(this.id); fakeClient.emit('messageDelete', this); },
                async pin() {}
            };
            messages.set(msg.id, msg);
            channel.sent.push(msg);
            return msg;
        }
    };
    channels.set(id, channel);
    return channel;
}

// --- discord.js und pg patchen, bevor index.js geladen wird ---
const realDiscord = require('discord.js');
class FakeClient extends EventEmitter {
    constructor() {
        super();
        fakeClient = this;
        this.user = { id: 'bot', tag: 'Shugo#0001' };
        this.channels = { fetch: async (id) => { if (!channels.has(id)) throw new Error('Unknown Channel'); return channels.get(id); } };
        this.users = { fetch: async (id) => getUser(id) };
        this.application = { commands: { set: async (cmds) => { this.registered = cmds.map(c => c.toJSON()); } } };
    }
    async login() { return 'ok'; }
    async destroy() {}
}
require.cache[require.resolve('discord.js')].exports = { ...realDiscord, Client: FakeClient };

const mem = newDb({ noAstCoverageCheck: true });
const memPg = mem.adapters.createPg();
const realPg = require('pg');
require.cache[require.resolve('pg')].exports = { ...realPg, Pool: memPg.Pool };

process.env.DISCORD_TOKEN = 'test';
process.env.DATABASE_URL = 'postgres://mem';

function interaction(kind, props) {
    const it = {
        user: getUser(props.userId || 'u1'),
        guildId: 'g1', channelId: 'c1', channel: channels.get('c1'),
        guild: { members: { me: {} } },
        memberPermissions: { has: () => Boolean(props.mod) },
        replied: false, deferred: false, out: [],
        isChatInputCommand: () => kind === 'command',
        isModalSubmit: () => kind === 'modal',
        isUserSelectMenu: () => kind === 'userselect',
        isStringSelectMenu: () => kind === 'select',
        isButton: () => kind === 'button',
        isRepliable: () => true,
        async reply(p) { this.replied = true; this.out.push(['reply', p]); },
        async update(p) { this.replied = true; this.out.push(['update', p]); },
        async deferUpdate() { this.deferred = true; },
        async deferReply() { this.deferred = true; },
        async editReply(p) { this.out.push(['editReply', p]); },
        async followUp(p) { this.out.push(['followUp', p]); },
        async showModal(m) { this.out.push(['modal', m.toJSON()]); },
        ...props
    };
    return it;
}

async function fire(it) {
    fakeClient.emit('interactionCreate', it);
    await new Promise(r => setTimeout(r, 30));
    return it;
}

async function dm(userId, content) {
    const replies = [];
    fakeClient.emit('messageCreate', { author: { id: userId, bot: false }, guild: null, content, async reply(p) { replies.push(typeof p === 'string' ? p : p.content); } });
    await new Promise(r => setTimeout(r, 30));
    return replies;
}

const lastText = (it) => { const o = it.out[it.out.length - 1]; return o && (o[1].content || ''); };

test('kompletter Ablauf: Wizard, Anmeldung, Reserve, Verwaltung, Absage', async () => {
    makeChannel('c1', 'g1');
    require('../index.js');
    fakeClient.emit('clientReady');
    await new Promise(r => setTimeout(r, 200));
    assert.equal(fakeClient.registered.length, 4);

    // /event-create -> DM-Wizard
    let it = await fire(interaction('command', { commandName: 'event-create', userId: 'creator' }));
    assert.match(lastText(it), /Direktnachricht/);
    assert.match(getUser('creator').dms[0], /Schritt 1\/5/);

    await fire(interaction('button', { customId: 'wizard_type_group', userId: 'creator' }));
    it = await fire(interaction('button', { customId: 'wizard_setup_free', userId: 'creator' }));
    assert.match(lastText(it), /Schritt 3\/5/);
    await fire(interaction('select', { customId: 'wizard_title_select', values: ['Draupnir Erkundung'], userId: 'creator' }));
    let replies = await dm('creator', 'gestern 20:00');
    assert.match(replies[0], /❌/);
    replies = await dm('creator', 'morgen 20:00');
    assert.match(replies[0], /Termin/);
    replies = await dm('creator', 'Bitte pünktlich sein');
    assert.match(replies[0], /veröffentlicht/);

    const eventMsg = channels.get('c1').sent[0];
    const embed = () => eventMsg.payload.embeds[0].toJSON();
    assert.match(embed().title, /Draupnir Erkundung/);

    // 6 Anmeldungen bei max. 5 -> 1 Reserve
    const classes = ['Templer', 'Kleriker', 'Magier', 'Gladiator', 'Kantor', 'Waldläufer'];
    for (let i = 0; i < classes.length; i++) {
        it = await fire(interaction('select', { customId: 'select_class', values: [classes[i]], userId: `p${i}`, message: eventMsg }));
        eventMsg.payload = { ...eventMsg.payload, ...it.out[0][1] };
        await new Promise(r => setTimeout(r, 5));
    }
    assert.match(lastText(it), /Reserve \(Platz 1\)/);
    assert.match(embed().fields.find(f => f.name.startsWith('⏳')).name, /Reserve \(1\)/);

    // Anzeigename statt nackter Nummer (Mitglied mit Server-Spitznamen)
    const named = interaction('select', { customId: 'select_class', values: ['Templer'], userId: 'p9', message: eventMsg });
    named.member = { displayName: 'Noryen | Heiko' };
    it = await fire(named);
    eventMsg.payload = { ...eventMsg.payload, ...it.out[0][1] };
    const allValues = embed().fields.map(f => f.value).join('\n');
    assert.match(allValues, /Noryen \\\| Heiko|Noryen \| Heiko/);
    assert.doesNotMatch(allValues, /<@p9>/);
    await fire(interaction('button', { customId: 'event_decline', userId: 'p9', message: eventMsg }));

    // Spieler p0 sagt ab -> p5 rückt nach und bekommt DM
    it = await fire(interaction('button', { customId: 'event_decline', userId: 'p0', message: eventMsg }));
    assert.match(getUser('p5').dms.join('\n'), /nachgerückt/);

    // Fremder darf nicht verwalten, Ersteller schon
    it = await fire(interaction('button', { customId: 'event_manage', userId: 'p1', message: eventMsg }));
    assert.match(lastText(it), /Nur der Ersteller/);
    it = await fire(interaction('button', { customId: 'event_manage', userId: 'creator', message: eventMsg }));
    assert.match(lastText(it), /verwalten/);

    // Zeit ändern per Modal -> Teilnehmer bekommen DM
    it = await fire(interaction('button', { customId: `manage_time:${eventMsg.id}`, userId: 'creator' }));
    assert.equal(it.out[0][0], 'modal');
    it = await fire(interaction('modal', {
        customId: `modal_time:${eventMsg.id}`, userId: 'creator',
        fields: { getTextInputValue: () => 'übermorgen 21:00' }
    }));
    assert.match(lastText(it), /Neue Startzeit/);
    assert.match(getUser('p1').dms.join('\n'), /Neue Startzeit/);

    // Moderator entfernt p1 -> DM
    it = await fire(interaction('userselect', { customId: `manage_kick_select:${eventMsg.id}`, values: ['p1', 'niemand'], userId: 'mod', mod: true }));
    assert.match(lastText(it), /Ausgetragen: <@p1>/);
    assert.match(getUser('p1').dms.join('\n'), /ausgetragen/);

    // /meine-events und /events
    it = await fire(interaction('command', { commandName: 'meine-events', userId: 'p2' }));
    assert.match(it.out[0][1].embeds[0].toJSON().description, /Magier/);
    it = await fire(interaction('command', { commandName: 'events', userId: 'p2' }));
    assert.match(it.out[0][1].embeds[0].toJSON().description, /Draupnir/);

    // Dashboard
    it = await fire(interaction('command', { commandName: 'dashboard', userId: 'mod', mod: true }));
    assert.match(lastText(it), /Dashboard erstellt/);

    // Absage -> Nachricht gelöscht, Teilnehmer informiert
    it = await fire(interaction('button', { customId: `manage_delete_confirm:${eventMsg.id}`, userId: 'creator' }));
    assert.match(lastText(it), /abgesagt/);
    assert.equal(eventMsg.deleted, true);
    assert.match(getUser('p2').dms.join('\n'), /abgesagt/);

    // Verwaiste Wizard-Buttons nach Neustart
    it = await fire(interaction('button', { customId: 'wizard_type_raid', userId: 'unbekannt' }));
    assert.match(lastText(it), /abgelaufen/);

    const rows = await new memPg.Pool().query('SELECT count(*)::int AS n FROM events');
    assert.equal(rows.rows[0].n, 0);
});

test('Raid mit eigener Aufstellung, Kantor als Heiler, Rollenwechsel lässt Reserve nachrücken', async () => {
    // Eigene Aufstellung: ungültig (zu viele Plätze), dann gültig
    await fire(interaction('command', { commandName: 'event-create', userId: 'boss' }));
    let it = await fire(interaction('button', { customId: 'wizard_type_raid', userId: 'boss' }));
    assert.match(lastText(it), /2 Gruppen à 5/);
    it = await fire(interaction('button', { customId: 'wizard_setup_custom', userId: 'boss' }));
    assert.equal(it.out[0][0], 'modal');
    const modal = (vals) => interaction('modal', { customId: 'wizard_setup_modal', userId: 'boss', fields: { getTextInputValue: (k) => vals[k] ?? '' } });
    it = await fire(modal({ tank: '3', heal: '3' }));
    assert.match(lastText(it), /nur 5 Plätze/);
    it = await fire(modal({ tank: '1', heal: '1', dd: '3' }));
    assert.match(lastText(it), /2 Gruppen à 1 Tank · 1 Heiler · 3 DD/);
    await fire(interaction('select', { customId: 'wizard_title_select', values: ['Ludra'], userId: 'boss' }));
    await dm('boss', 'morgen 21:00');
    const replies = await dm('boss', '-');
    assert.match(replies[0], /veröffentlicht/);

    const eventMsg = channels.get('c1').sent.at(-1);
    const embed = () => eventMsg.payload.embeds[0].toJSON();
    assert.ok(embed().fields.some(f => f.name.startsWith('👥 Gruppe 2')));

    const join = async (userId, value) => {
        const x = await fire(interaction('select', { customId: 'select_class', values: [value], userId, message: eventMsg }));
        eventMsg.payload = { ...eventMsg.payload, ...x.out[0][1] };
        await new Promise(r => setTimeout(r, 5));
        return x;
    };
    await join('k1', 'Kantor|heal');
    await join('h1', 'Kleriker');
    it = await join('h2', 'Kleriker'); // beide Heiler-Plätze belegt, keine freien Plätze -> Reserve
    assert.match(lastText(it), /Reserve \(Platz 1\).*Heiler/s);
    assert.match(embed().fields.find(f => f.name.startsWith('👥 Gruppe')).value, /Kantor als Heiler/);

    // Kantor wechselt auf DD -> Heiler h2 rückt nach
    it = await join('k1', 'Kantor|dd');
    assert.match(lastText(it), /Klasse geändert/);
    assert.match(getUser('h2').dms.join('\n'), /nachgerückt/);
});
