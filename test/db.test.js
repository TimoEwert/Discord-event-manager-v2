const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const { createDb } = require('../src/db');

test('Migration einer v8-Datenbank und Laden alter Events', async () => {
    const mem = newDb({ noAstCoverageCheck: true });
    const { Pool } = mem.adapters.createPg();
    const pool = new Pool();

    // Altes v8-Schema ohne start_timestamp / reminder_sent
    await pool.query(`CREATE TABLE events (message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
        title TEXT NOT NULL, description TEXT NOT NULL, event_time TEXT NOT NULL, event_type TEXT NOT NULL,
        max_members INTEGER NOT NULL, bg_image TEXT, creator TEXT NOT NULL, creator_id TEXT NOT NULL,
        expire_timestamp BIGINT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query(`INSERT INTO events (message_id, guild_id, channel_id, title, description, event_time, event_type, max_members, creator, creator_id, expire_timestamp)
        VALUES ('old', 'g', 'c', 'Alt', 'd', '25.12.2026 20:00', 'group', 5, '<@1>', '1', 1800000)`);

    const db = createDb(pool);
    await db.ensureSchema();
    await db.ensureSchema(); // idempotent

    const ev = {
        guildId: 'g', channelId: 'c', title: 'Neu', description: '', time: 'Fr', eventType: 'raid', maxMembers: 10,
        bgImage: null, creator: '<@2>', creatorId: '2', expireTimestamp: 5000, startTimestamp: 4000, reminderSent: false,
        roleSetup: { tank: 1, heal: 1 }
    };
    await db.insertEvent('new', ev);
    await db.upsertSignup('new', 'u1', { tag: '<@u1>', className: 'Templer', emoji: '🛡️', joinedAt: 1 });
    await db.upsertSignup('new', 'u1', { tag: '<@u1>', className: 'Kleriker', emoji: '❤️', joinedAt: 99 });
    await db.upsertSignup('new', 'u2', { tag: '<@u2>', className: 'Kantor', emoji: '⚜️', role: 'heal', joinedAt: 5 });
    await db.setReminderSent('new', true);
    await db.updateEvent('new', { ...ev, title: 'Neu 2', reminderSent: true });

    const events = new Map();
    const dashboards = new Map();
    await db.upsertDashboard('c', 'g', 'dash');
    await db.loadAll(events, dashboards);

    const old = events.get('old');
    assert.equal(old.startTimestamp, 0, 'Startzeit aus Löschzeit minus 30 Min. zurückgerechnet');
    assert.equal(old.reminderSent, true, 'alte Events werden nicht nachträglich erinnert');

    const neu = events.get('new');
    assert.equal(neu.title, 'Neu 2');
    assert.equal(neu.startTimestamp, 4000);
    assert.equal(neu.reminderSent, true);
    assert.deepEqual(neu.signups.get('u1'), { tag: '<@u1>', className: 'Kleriker', emoji: '❤️', role: null, joinedAt: 1 });
    assert.equal(neu.signups.get('u2').role, 'heal', 'gewählte Kantor-Rolle bleibt gespeichert');
    assert.deepEqual(neu.roleSetup, { tank: 1, heal: 1 });
    assert.equal(old.roleSetup, null, 'alte Events: ohne Rollenvorgabe');
    assert.deepEqual(dashboards.get('c'), { messageId: 'dash', guildId: 'g' });

    await db.deleteEvent('new');
    await db.loadAll(events, dashboards);
    assert.equal(events.has('new'), false);
});
