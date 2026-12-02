// ==========================================
// PostgreSQL Persistenz (Schema, Migration, Laden, Speichern, Löschen)
// ==========================================
const { AUTO_DELETE_DELAY_MINUTES } = require('./config');
const { normalizeSetup } = require('./roster');

function parseSetup(raw) {
    if (!raw) return null;
    try { return normalizeSetup(typeof raw === 'string' ? JSON.parse(raw) : raw); } catch { return null; }
}

function createDb(pool) {
    async function ensureSchema() {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS events (
                message_id TEXT PRIMARY KEY,
                guild_id TEXT NOT NULL,
                channel_id TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                event_time TEXT NOT NULL,
                event_type TEXT NOT NULL CHECK (event_type IN ('group', 'raid')),
                max_members INTEGER NOT NULL CHECK (max_members IN (5, 10)),
                bg_image TEXT,
                creator TEXT NOT NULL,
                creator_id TEXT NOT NULL,
                expire_timestamp BIGINT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);

        // v9: echte Startzeit + Erinnerungs-Status (Migration für bestehende Datenbanken)
        await pool.query(`ALTER TABLE events ADD COLUMN IF NOT EXISTS start_timestamp BIGINT;`);
        await pool.query(`ALTER TABLE events ADD COLUMN IF NOT EXISTS reminder_sent BOOLEAN NOT NULL DEFAULT FALSE;`);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS event_signups (
                event_id TEXT NOT NULL REFERENCES events(message_id) ON DELETE CASCADE,
                user_id TEXT NOT NULL,
                tag TEXT NOT NULL,
                class_name TEXT NOT NULL,
                emoji TEXT NOT NULL,
                joined_at BIGINT NOT NULL,
                PRIMARY KEY (event_id, user_id)
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS dashboards (
                channel_id TEXT PRIMARY KEY,
                guild_id TEXT NOT NULL,
                message_id TEXT NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);

        // v9.1: Aufstellung (Rollen-Plätze je Gruppe, JSON) + gewählte Rolle je Anmeldung (z.B. Kantor als Heiler)
        await pool.query(`ALTER TABLE events ADD COLUMN IF NOT EXISTS role_setup TEXT;`);
        await pool.query(`ALTER TABLE event_signups ADD COLUMN IF NOT EXISTS role TEXT;`);

        await pool.query(`CREATE INDEX IF NOT EXISTS idx_events_expire ON events(expire_timestamp);`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_signups_event_joined ON event_signups(event_id, joined_at);`);
    }

    /** Lädt alles aus der DB in die übergebenen Maps. */
    async function loadAll(activeEvents, activeDashboards) {
        activeEvents.clear();
        activeDashboards.clear();

        const eventsRes = await pool.query(`SELECT * FROM events ORDER BY created_at ASC`);
        for (const row of eventsRes.rows) {
            const expireTimestamp = row.expire_timestamp !== null && row.expire_timestamp !== undefined
                ? Number(row.expire_timestamp) : null;
            let startTimestamp = row.start_timestamp !== null && row.start_timestamp !== undefined
                ? Number(row.start_timestamp) : null;
            // Events aus v8 haben keine Startzeit -> aus der Löschzeit zurückrechnen
            if (startTimestamp === null && expireTimestamp !== null) {
                startTimestamp = expireTimestamp - AUTO_DELETE_DELAY_MINUTES * 60 * 1000;
            }

            activeEvents.set(row.message_id, {
                title: row.title,
                description: row.description,
                time: row.event_time,
                eventType: row.event_type || 'group',
                maxMembers: Number(row.max_members) || 5,
                bgImage: row.bg_image || null,
                roleSetup: parseSetup(row.role_setup), // alte Events: null = ohne Rollenvorgabe
                creator: row.creator,
                creatorId: row.creator_id,
                channelId: row.channel_id,
                guildId: row.guild_id,
                startTimestamp,
                expireTimestamp,
                // Alte Events ohne Startzeit nicht nachträglich erinnern
                reminderSent: Boolean(row.reminder_sent) || row.start_timestamp === null || row.start_timestamp === undefined,
                signups: new Map()
            });
        }

        const signupsRes = await pool.query(`SELECT * FROM event_signups ORDER BY joined_at ASC`);
        for (const row of signupsRes.rows) {
            const ev = activeEvents.get(row.event_id);
            if (ev) {
                ev.signups.set(row.user_id, {
                    tag: row.tag,
                    className: row.class_name,
                    emoji: row.emoji,
                    role: row.role || null,
                    joinedAt: Number(row.joined_at)
                });
            }
        }

        const dashboardsRes = await pool.query(`SELECT * FROM dashboards`);
        for (const row of dashboardsRes.rows) {
            activeDashboards.set(row.channel_id, {
                messageId: row.message_id,
                guildId: row.guild_id
            });
        }
    }

    async function insertEvent(messageId, ev) {
        await pool.query(
            `INSERT INTO events (
                message_id, guild_id, channel_id, title, description, event_time,
                event_type, max_members, bg_image, creator, creator_id, expire_timestamp,
                start_timestamp, reminder_sent, role_setup
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
            [
                messageId, ev.guildId, ev.channelId, ev.title, ev.description || '', ev.time,
                ev.eventType, ev.maxMembers, ev.bgImage, ev.creator, ev.creatorId, ev.expireTimestamp,
                ev.startTimestamp, Boolean(ev.reminderSent),
                ev.roleSetup ? JSON.stringify(ev.roleSetup) : null
            ]
        );
    }

    /** Aktualisiert die veränderbaren Felder eines Events. */
    async function updateEvent(messageId, ev) {
        await pool.query(
            `UPDATE events SET
                title = $2, description = $3, event_time = $4,
                expire_timestamp = $5, start_timestamp = $6, reminder_sent = $7, creator = $8
             WHERE message_id = $1`,
            [messageId, ev.title, ev.description || '', ev.time, ev.expireTimestamp, ev.startTimestamp, Boolean(ev.reminderSent), ev.creator]
        );
    }

    async function setReminderSent(messageId, value = true) {
        await pool.query(`UPDATE events SET reminder_sent = $2 WHERE message_id = $1`, [messageId, value]);
    }

    async function upsertSignup(eventId, userId, s) {
        await pool.query(
            `INSERT INTO event_signups (event_id, user_id, tag, class_name, emoji, joined_at, role)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (event_id, user_id)
             DO UPDATE SET tag = EXCLUDED.tag, class_name = EXCLUDED.class_name, emoji = EXCLUDED.emoji, role = EXCLUDED.role`,
            [eventId, userId, s.tag, s.className, s.emoji, s.joinedAt, s.role || null]
        );
    }

    async function deleteSignup(eventId, userId) {
        await pool.query(`DELETE FROM event_signups WHERE event_id = $1 AND user_id = $2`, [eventId, userId]);
    }

    async function deleteEvent(messageId) {
        await pool.query(`DELETE FROM events WHERE message_id = $1`, [messageId]);
    }

    async function upsertDashboard(channelId, guildId, messageId) {
        await pool.query(
            `INSERT INTO dashboards (channel_id, guild_id, message_id, updated_at)
             VALUES ($1, $2, $3, NOW())
             ON CONFLICT (channel_id)
             DO UPDATE SET guild_id = EXCLUDED.guild_id, message_id = EXCLUDED.message_id, updated_at = NOW()`,
            [channelId, guildId, messageId]
        );
    }

    async function deleteDashboard(channelId) {
        await pool.query(`DELETE FROM dashboards WHERE channel_id = $1`, [channelId]);
    }

    return {
        ensureSchema,
        loadAll,
        insertEvent,
        updateEvent,
        setReminderSent,
        upsertSignup,
        deleteSignup,
        deleteEvent,
        upsertDashboard,
        deleteDashboard
    };
}

module.exports = { createDb };
