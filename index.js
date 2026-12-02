// ==========================================
// Projekt: Shugo-Eventplaner (Version 9.1)
// Beschreibung: PostgreSQL-Persistenz (Railway), Gruppe (max. 5) vs. Raid (max. 10),
// Aufstellung mit Rollen-Plätzen je Gruppe (Tank/Heiler/Support), Reserve-System mit Nachrück-Benachrichtigung, DM-Wizard, Erinnerungen,
// Event-Verwaltung (Zeit/Text ändern, Teilnehmer entfernen, Ping, Absage),
// Live-Dashboard pro Server & Auto-Delete (Europe/Berlin).
// Code by Cyrill
// ==========================================

const { Pool } = require('pg');
const {
    Client,
    Events,
    Partials,
    GatewayIntentBits,
    PermissionFlagsBits,
    MessageFlags,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    UserSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    EmbedBuilder,
    escapeMarkdown
} = require('discord.js');

const {
    VERSION,
    AUTO_DELETE_DELAY_MINUTES,
    REMINDER_MINUTES,
    WIZARD_TIMEOUT_MINUTES,
    EVENT_TYPES,
    PREDEFINED_GROUP_TITLES,
    PREDEFINED_RAID_TITLES,
    SETUP_PRESETS,
    ROLES,
    GROUP_SIZE,
    findClass
} = require('./src/config');
const { presetById, parseCustomSetup, setupText, setupSummary, signupRole } = require('./src/roster');
const { parseEventTime, formatBerlin, formatInput, discordTimestamp, MINUTE } = require('./src/time');
const { createDb } = require('./src/db');
const {
    splitRoster,
    signupLabel,
    buildEventEmbed,
    buildEventComponents,
    buildDashboardEmbed,
    buildDashboardComponents,
    sortedGuildEvents,
    eventSummaryLine,
    eventLink,
    joinLines
} = require('./src/embeds');

const EPHEMERAL = MessageFlags.Ephemeral;
const MAX_TITLE_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 2000;

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent
    ],
    // Channel: DMs auch nach einem Neustart empfangen; Message: Löschungen ungecachter Nachrichten erkennen
    partials: [Partials.Channel, Partials.Message]
});

// ==========================================
// PostgreSQL Datenbank-Pool (Railway)
// ==========================================
if (!process.env.DATABASE_URL) {
    console.warn('[PostgreSQL] WARNUNG: DATABASE_URL ist nicht gesetzt!');
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false }
});

pool.on('error', (err) => {
    console.error('[PostgreSQL] Unerwarteter Pool-Fehler:', err);
});

const db = createDb(pool);

const activeEvents = new Map();     // messageId -> EventData
const activeDashboards = new Map(); // channelId -> { messageId, guildId }
const wizardSessions = new Map();   // userId -> Wizard State

/** Führt eine DB-Aktion aus, ohne dass ein DB-Ausfall den Bot lahmlegt. */
async function dbSafe(label, fn) {
    try {
        await fn();
        return true;
    } catch (err) {
        console.error(`[PostgreSQL] Fehler bei "${label}":`, err.message || err);
        return false;
    }
}

// ==========================================
// Allgemeine Hilfsfunktionen
// ==========================================
function canManage(interaction, ev) {
    if (!ev) return false;
    if (ev.creatorId === interaction.user.id) return true;
    const perms = interaction.memberPermissions;
    return Boolean(perms && (perms.has(PermissionFlagsBits.ManageMessages) || perms.has(PermissionFlagsBits.ManageEvents)));
}

async function sendDm(userId, payload) {
    try {
        const user = await client.users.fetch(userId);
        await user.send(payload);
        return true;
    } catch {
        return false; // DMs geschlossen o.ä.
    }
}

function eventWhen(ev) {
    return ev.startTimestamp
        ? `${discordTimestamp(ev.startTimestamp, 'F')} (${discordTimestamp(ev.startTimestamp, 'R')})`
        : ev.time;
}

function mainIds(ev) {
    return splitRoster(ev).main.map(([id]) => id);
}

/** Benachrichtigt Spieler, die von der Reserve in den Hauptkader nachgerückt sind. */
async function notifyPromotions(messageId, ev, beforeMainIds) {
    const promoted = mainIds(ev).filter(id => !beforeMainIds.includes(id));
    for (const userId of promoted) {
        await sendDm(userId, `🎉 Du bist bei **${ev.title}** (${eventWhen(ev)}) von der Reserve in die Aufstellung nachgerückt!\n${eventLink(ev, messageId)}`);
    }
}

/**
 * Anzeigename statt Erwähnung: Discord zeigt <@id> in Embeds nur dann als Namen,
 * wenn der Client des Betrachters das Mitglied schon kennt – sonst erscheint die
 * nackte Nummer. Darum steht im Embed der Server-Anzeigename als Text.
 */
function displayTag(memberOrUser, fallbackId) {
    const name = memberOrUser
        && (memberOrUser.displayName || memberOrUser.nickname || memberOrUser.globalName || memberOrUser.username
            || (memberOrUser.user && (memberOrUser.user.globalName || memberOrUser.user.username)));
    return name ? escapeMarkdown(String(name)) : `<@${fallbackId}>`;
}

async function fetchDisplayTag(guildId, userId) {
    try {
        const guilds = client.guilds;
        const guild = guildId && guilds ? (guilds.cache.get(guildId) || await guilds.fetch(guildId).catch(() => null)) : null;
        const member = guild ? await guild.members.fetch(userId).catch(() => null) : null;
        if (member) return displayTag(member, userId);
        const user = client.users ? await client.users.fetch(userId).catch(() => null) : null;
        return displayTag(user, userId);
    } catch {
        return `<@${userId}>`;
    }
}

const MENTION_ONLY = /^<@!?(\d+)>$/;

/** Alte Einträge (nur <@id>) beim Start in Anzeigenamen umwandeln und Nachrichten auffrischen. */
async function migrateMentionTags() {
    for (const [messageId, ev] of activeEvents) {
        let changed = false;
        if (MENTION_ONLY.test(ev.creator || '') && ev.creatorId) {
            const tag = await fetchDisplayTag(ev.guildId, ev.creatorId);
            if (!MENTION_ONLY.test(tag)) {
                ev.creator = tag; changed = true;
                await dbSafe('Ersteller-Name speichern', () => db.updateEvent(messageId, ev));
            }
        }
        for (const [userId, s] of ev.signups) {
            if (!MENTION_ONLY.test(s.tag || '')) continue;
            const tag = await fetchDisplayTag(ev.guildId, userId);
            if (MENTION_ONLY.test(tag)) continue;
            s.tag = tag; changed = true;
            await dbSafe('Anmelde-Name speichern', () => db.upsertSignup(messageId, userId, s));
        }
        if (changed) await refreshEventMessage(messageId);
    }
}

async function fetchEventMessage(messageId, ev) {
    const channel = await client.channels.fetch(ev.channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return null;
    return channel.messages.fetch(messageId).catch(() => null);
}

/** Aktualisiert Embed + Komponenten der Event-Nachricht im Kanal. */
async function refreshEventMessage(messageId) {
    const ev = activeEvents.get(messageId);
    if (!ev) return;
    const msg = await fetchEventMessage(messageId, ev);
    if (msg) {
        await msg.edit({ embeds: [buildEventEmbed(ev)], components: buildEventComponents() }).catch(err => {
            console.error('Fehler beim Aktualisieren der Event-Nachricht:', err.message || err);
        });
    }
}

/**
 * Entfernt ein Event aus Speicher, DB und (optional) Kanal.
 * @param {object} opts.notifyText  Wenn gesetzt, werden alle Angemeldeten per DM informiert.
 */
async function removeEvent(messageId, { deleteMessage = true, notifyText = null } = {}) {
    const ev = activeEvents.get(messageId);
    if (!ev) return false;
    activeEvents.delete(messageId); // zuerst, damit messageDelete das Event nicht doppelt behandelt

    if (deleteMessage) {
        const msg = await fetchEventMessage(messageId, ev);
        if (msg) await msg.delete().catch(() => null);
    }

    await dbSafe('Event löschen', () => db.deleteEvent(messageId));

    if (notifyText) {
        for (const userId of ev.signups.keys()) {
            if (userId !== ev.creatorId) await sendDm(userId, notifyText);
        }
    }

    scheduleDashboardUpdate();
    return true;
}

// ==========================================
// Live-Dashboard (pro Server, gebündelte Aktualisierung)
// ==========================================
let dashboardTimer = null;

function scheduleDashboardUpdate() {
    if (dashboardTimer) return;
    dashboardTimer = setTimeout(() => {
        dashboardTimer = null;
        updateAllDashboards().catch(err => console.error('Dashboard-Update fehlgeschlagen:', err));
    }, 1500);
}

async function updateAllDashboards() {
    const components = buildDashboardComponents();
    const embedCache = new Map();

    for (const [channelId, dashInfo] of activeDashboards.entries()) {
        try {
            const channel = await client.channels.fetch(channelId).catch(() => null);
            const dashMsg = channel && channel.isTextBased()
                ? await channel.messages.fetch(dashInfo.messageId).catch(() => null)
                : null;
            if (!dashMsg) {
                activeDashboards.delete(channelId);
                await dbSafe('Dashboard löschen', () => db.deleteDashboard(channelId));
                continue;
            }

            if (!embedCache.has(dashInfo.guildId)) {
                embedCache.set(dashInfo.guildId, buildDashboardEmbed(activeEvents, dashInfo.guildId));
            }
            await dashMsg.edit({ embeds: [embedCache.get(dashInfo.guildId)], components });
        } catch (err) {
            console.error('Fehler beim Aktualisieren des Dashboards:', err.message || err);
        }
    }
}

// ==========================================
// Slash Commands
// ==========================================
const commands = require('./src/commands');

// ==========================================
// DM-Wizard
// ==========================================
const STEP_TIME_TEXT = '🕒 **Schritt 4/5:** Wann findet das Event statt?\n'
    + '*(z.B. `25.10.2026 20:00`, `25.10. 20:00`, `heute 20:00`, `morgen 19:30`, `Freitag 20 Uhr` – Zeitzone: Deutschland)*';

function cancelRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('wizard_cancel').setLabel('Abbrechen').setStyle(ButtonStyle.Secondary)
    );
}

function touchSession(session) {
    session.updatedAt = Date.now();
}

async function startWizard(interaction) {
    const targetChannel = interaction.channel;
    const me = interaction.guild && interaction.guild.members.me;
    const perms = targetChannel && me ? targetChannel.permissionsFor(me) : null;
    const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    if (!perms || !perms.has(needed)) {
        return interaction.reply({
            content: '❌ Mir fehlen in diesem Kanal Rechte (Kanal sehen, Nachrichten senden, Links einbetten).',
            flags: EPHEMERAL
        });
    }

    const typeRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('wizard_type_group').setLabel(`👥 Gruppe (max. ${EVENT_TYPES.group.maxMembers} Member)`).setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('wizard_type_raid').setLabel(`⚔️ Raid (max. ${EVENT_TYPES.raid.maxMembers} Member)`).setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('wizard_cancel').setLabel('Abbrechen').setStyle(ButtonStyle.Secondary)
    );

    try {
        await interaction.user.send({
            content: `🎯 **Schritt 1/5:** Neues Event für <#${targetChannel.id}>.\nMöchtest du eine **Gruppe (max. 5 Member)** oder einen **Raid (max. 10 Member)** planen?\n*(Du kannst jederzeit „abbrechen“ schreiben.)*`,
            components: [typeRow]
        });
    } catch {
        return interaction.reply({
            content: '❌ Ich konnte dir keine Direktnachricht schicken. Bitte erlaube DMs von Servermitgliedern (Server-Einstellungen → Privatsphäre) und versuche es erneut.',
            flags: EPHEMERAL
        });
    }

    wizardSessions.set(interaction.user.id, {
        step: 'SELECT_TYPE',
        channelId: targetChannel.id,
        guildId: interaction.guildId,
        updatedAt: Date.now()
    });

    return interaction.reply({ content: '📬 Ich habe dir eine Direktnachricht geschickt, um das Event zu erstellen!', flags: EPHEMERAL });
}

async function publishEvent(message, session) {
    const userId = message.author.id;
    const startTimestamp = session.startTimestamp;
    const eventType = session.eventType || 'group';

    const ev = {
        title: session.title,
        description: session.description || '',
        time: formatBerlin(startTimestamp),
        eventType,
        maxMembers: EVENT_TYPES[eventType].maxMembers,
        roleSetup: session.roleSetup || null,
        bgImage: session.bgImage || null,
        creator: await fetchDisplayTag(session.guildId, userId),
        creatorId: userId,
        channelId: session.channelId,
        guildId: session.guildId,
        startTimestamp,
        expireTimestamp: startTimestamp + AUTO_DELETE_DELAY_MINUTES * MINUTE,
        reminderSent: false,
        signups: new Map()
    };

    const targetChannel = await client.channels.fetch(session.channelId);
    const sentMessage = await targetChannel.send({ embeds: [buildEventEmbed(ev)], components: buildEventComponents() });

    activeEvents.set(sentMessage.id, ev);
    const saved = await dbSafe('Event speichern', () => db.insertEvent(sentMessage.id, ev));
    scheduleDashboardUpdate();

    const adminRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`creator_delete_${sentMessage.id}`).setLabel('🗑️ Event löschen').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('dm_refresh_dashboard').setLabel('🔄 Dashboard aktualisieren').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setLabel('Zum Event').setStyle(ButtonStyle.Link).setURL(sentMessage.url)
    );

    const typeLabel = eventType === 'raid' ? 'Raid' : 'Gruppen-Event';
    await message.reply({
        content: `✅ Dein ${typeLabel} **"${ev.title}"** (${ev.time}, max. ${ev.maxMembers} Member, ${setupSummary(ev)}) wurde im Kanal veröffentlicht!\n`
            + 'Zeit, Titel und Beschreibung kannst du später über **⚙️ Verwalten** am Event ändern.'
            + (saved ? '' : '\n⚠️ Achtung: Das Event konnte nicht in der Datenbank gespeichert werden und geht bei einem Neustart verloren.'),
        components: [adminRow]
    });
}

async function handleWizardMessage(message) {
    const userId = message.author.id;
    const session = wizardSessions.get(userId);
    if (!session) return;

    const content = message.content.trim();
    if (/^(abbrechen|abbruch|cancel|stop)$/i.test(content)) {
        wizardSessions.delete(userId);
        return message.reply('🛑 Event-Erstellung abgebrochen.');
    }
    touchSession(session);

    if (session.step === 'INPUT_CUSTOM_TITLE') {
        if (content.length === 0 || content.length > MAX_TITLE_LENGTH) {
            return message.reply(`❌ Der Titel muss zwischen 1 und ${MAX_TITLE_LENGTH} Zeichen lang sein. Bitte versuche es erneut:`);
        }
        session.title = content;
        session.step = 'INPUT_TIME';
        return message.reply({ content: `✅ Eigener Titel gespeichert!\n\n${STEP_TIME_TEXT}`, components: [cancelRow()] });
    }

    if (session.step === 'INPUT_TIME') {
        const parsed = parseEventTime(content);
        if (!parsed.ok) {
            return message.reply(`❌ ${parsed.error}\nBitte versuche es erneut:`);
        }
        session.startTimestamp = parsed.timestamp;
        session.step = 'INPUT_DESC';
        return message.reply({
            content: `✅ Termin: **${formatBerlin(parsed.timestamp)}** (${discordTimestamp(parsed.timestamp, 'R')})\n\n`
                + `📝 **Schritt 5/5:** Schreib noch eine kurze Beschreibung oder Taktik in den Chat (oder \`-\` für keine):`,
            components: [cancelRow()]
        });
    }

    if (session.step === 'INPUT_DESC') {
        if (content.length > MAX_DESCRIPTION_LENGTH) {
            return message.reply(`❌ Die Beschreibung ist zu lang (max. ${MAX_DESCRIPTION_LENGTH} Zeichen). Bitte kürze sie:`);
        }
        session.description = content === '-' ? '' : content;
        session.step = 'PUBLISHING'; // verhindert doppeltes Veröffentlichen bei schnellen Nachrichten

        try {
            // Zeit erneut prüfen, falls der Wizard lange offen war
            if (session.startTimestamp < Date.now() - MINUTE) {
                session.step = 'INPUT_TIME';
                return message.reply(`❌ Der gewählte Termin liegt inzwischen in der Vergangenheit.\n\n${STEP_TIME_TEXT}`);
            }
            await publishEvent(message, session);
        } catch (err) {
            console.error('Fehler bei der Event-Finalisierung:', err);
            await message.reply('❌ Ein Fehler ist aufgetreten. Konnte das Event nicht im Kanal posten. Fehlen mir dort Rechte?');
        }
        wizardSessions.delete(userId);
    }
}

// ==========================================
// Interaktionen
// ==========================================
async function handleCommand(interaction) {
    switch (interaction.commandName) {
        case 'event-create':
            return startWizard(interaction);

        case 'dashboard': {
            await interaction.deferReply({ flags: EPHEMERAL });

            // Altes Dashboard in diesem Kanal ersetzen statt Duplikate zu erzeugen
            const old = activeDashboards.get(interaction.channelId);
            if (old) {
                const oldMsg = await interaction.channel.messages.fetch(old.messageId).catch(() => null);
                if (oldMsg) await oldMsg.delete().catch(() => null);
            }

            const dashMessage = await interaction.channel.send({
                embeds: [buildDashboardEmbed(activeEvents, interaction.guildId)],
                components: buildDashboardComponents()
            });
            const pinned = await dashMessage.pin().then(() => true).catch(() => false);

            activeDashboards.set(interaction.channelId, { messageId: dashMessage.id, guildId: interaction.guildId });
            const saved = await dbSafe('Dashboard speichern', () => db.upsertDashboard(interaction.channelId, interaction.guildId, dashMessage.id));

            return interaction.editReply({
                content: `✅ Live-Dashboard erstellt${pinned ? ' und angepinnt' : ' (Anpinnen fehlgeschlagen – fehlt das Recht „Nachrichten verwalten“?)'}`
                    + (saved ? '.' : '.\n⚠️ Konnte nicht in der Datenbank gespeichert werden.')
            });
        }

        case 'events': {
            const events = sortedGuildEvents(activeEvents, interaction.guildId);
            const embed = new EmbedBuilder()
                .setTitle('📅 Geplante Events')
                .setColor(0xFFD700)
                .setDescription(events.length === 0
                    ? '*Derzeit sind keine Events geplant.* Erstelle eins mit `/event-create`.'
                    : joinLines(events.map(([id, ev]) => eventSummaryLine(id, ev)), 4096));
            return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
        }

        case 'meine-events': {
            const lines = [];
            for (const [id, ev] of sortedGuildEvents(activeEvents, interaction.guildId)) {
                const signup = ev.signups.get(interaction.user.id);
                const isCreator = ev.creatorId === interaction.user.id;
                if (!signup && !isCreator) continue;

                let status = '👑 Ersteller (nicht angemeldet)';
                if (signup) {
                    const { main, reserve } = splitRoster(ev);
                    const reserveIndex = reserve.findIndex(([uid]) => uid === interaction.user.id);
                    status = reserveIndex >= 0
                        ? `⏳ Reserve Platz ${reserveIndex + 1}`
                        : `✅ Aufstellung (${main.length}/${ev.maxMembers})`;
                    status = `${signup.emoji} ${signupLabel(signup)} · ${status}`;
                    if (isCreator) status += ' · 👑';
                }
                lines.push(`**${ev.title}** – ${eventWhen(ev)}\n　└ ${status} · [Zum Event](${eventLink(ev, id)})`);
            }
            const embed = new EmbedBuilder()
                .setTitle('🙋 Meine Events')
                .setColor(0x2ECC71)
                .setDescription(lines.length === 0 ? '*Du bist bei keinem Event angemeldet.*' : joinLines(lines, 4096));
            return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
        }
    }
}

async function handleClassSelect(interaction) {
    const messageId = interaction.message.id;
    const ev = activeEvents.get(messageId);
    if (!ev) {
        return interaction.reply({ content: '❌ Event nicht gefunden (evtl. bereits beendet oder gelöscht).', flags: EPHEMERAL });
    }

    // Wert "Klasse" oder "Klasse|rolle" (z.B. "Kantor|heal")
    const [selectedClass, selectedRole] = interaction.values[0].split('|');
    const cls = findClass(selectedClass);
    const role = cls && selectedRole && (cls.altRoles || []).includes(selectedRole) ? selectedRole : null;
    const existing = ev.signups.get(interaction.user.id);
    const before = mainIds(ev);
    const entry = {
        tag: displayTag(interaction.member || interaction.user, interaction.user.id),
        className: cls ? cls.name : selectedClass,
        emoji: cls ? cls.emoji : '📌',
        role,
        joinedAt: existing ? existing.joinedAt : Date.now()
    };

    ev.signups.set(interaction.user.id, entry);
    await dbSafe('Anmeldung speichern', () => db.upsertSignup(messageId, interaction.user.id, entry));

    await interaction.update({ embeds: [buildEventEmbed(ev)], components: buildEventComponents() });
    scheduleDashboardUpdate();

    const { main, reserve, max } = splitRoster(ev);
    const reserveIndex = reserve.findIndex(([uid]) => uid === interaction.user.id);
    const label = signupLabel(entry);
    const why = main.length < max ? ` – die Plätze für **${ROLES[signupRole(entry)].label}** sind belegt` : ' – die Aufstellung ist voll';
    let text;
    if (reserveIndex >= 0) {
        text = `${existing ? `🔁 Klasse geändert auf ${entry.emoji} **${label}**.\n` : ''}`
            + `⏳ Du stehst als ${entry.emoji} **${label}** auf der **Reserve (Platz ${reserveIndex + 1})**${why}. Ich schreibe dir, wenn du nachrückst.`;
    } else if (existing) {
        text = `🔁 Klasse geändert auf ${entry.emoji} **${label}**.`;
    } else {
        text = `✅ Angemeldet als ${entry.emoji} **${label}**.`
            + (REMINDER_MINUTES > 0 ? ` Ich erinnere dich ${REMINDER_MINUTES} Min. vor Start per DM.` : '');
    }
    await interaction.followUp({ content: text, flags: EPHEMERAL }).catch(() => null);
    // Durch einen Rollenwechsel kann jemand anderes nachrücken
    if (existing) await notifyPromotions(messageId, ev, before);
}

async function handleDecline(interaction) {
    const messageId = interaction.message.id;
    const ev = activeEvents.get(messageId);
    if (!ev) return interaction.reply({ content: '❌ Event nicht gefunden.', flags: EPHEMERAL });

    if (!ev.signups.has(interaction.user.id)) {
        return interaction.reply({ content: 'Du stehst auf keiner Anmeldeliste.', flags: EPHEMERAL });
    }

    const before = mainIds(ev);
    ev.signups.delete(interaction.user.id);
    await dbSafe('Anmeldung löschen', () => db.deleteSignup(messageId, interaction.user.id));

    await interaction.update({ embeds: [buildEventEmbed(ev)], components: buildEventComponents() });
    await interaction.followUp({ content: '👋 Du wurdest ausgetragen.', flags: EPHEMERAL }).catch(() => null);
    scheduleDashboardUpdate();
    await notifyPromotions(messageId, ev, before);
}

function manageMenu(messageId) {
    return [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`manage_time:${messageId}`).setLabel('Zeit ändern').setEmoji('🕒').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`manage_text:${messageId}`).setLabel('Titel/Beschreibung').setEmoji('✏️').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`manage_ping:${messageId}`).setLabel('Teilnehmer anpingen').setEmoji('📣').setStyle(ButtonStyle.Secondary)
        ),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`manage_kick:${messageId}`).setLabel('Teilnehmer entfernen').setEmoji('🚪').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`manage_delete:${messageId}`).setLabel('Event absagen').setEmoji('🗑️').setStyle(ButtonStyle.Danger)
        )
    ];
}

async function handleManageButton(interaction) {
    const [action, idFromCustomId] = interaction.customId.split(':');
    const messageId = action === 'event_manage' ? interaction.message.id : idFromCustomId;
    const ev = activeEvents.get(messageId);

    if (!ev) return interaction.reply({ content: '❌ Event existiert nicht mehr.', flags: EPHEMERAL });
    if (!canManage(interaction, ev)) {
        return interaction.reply({
            content: '🔒 Nur der Ersteller des Events oder Moderatoren (Recht „Nachrichten verwalten“) können es verwalten.',
            flags: EPHEMERAL
        });
    }

    switch (action) {
        case 'event_manage':
            return interaction.reply({ content: `⚙️ **${ev.title}** verwalten:`, components: manageMenu(messageId), flags: EPHEMERAL });

        case 'manage_time': {
            const modal = new ModalBuilder()
                .setCustomId(`modal_time:${messageId}`)
                .setTitle('Startzeit ändern')
                .addComponents(new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('time')
                        .setLabel('Neue Startzeit (Deutschland)')
                        .setPlaceholder('z.B. 25.10.2026 20:00 oder morgen 19:30')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setMaxLength(40)
                        .setValue(ev.startTimestamp ? formatInput(ev.startTimestamp) : (ev.time || '').slice(0, 40))
                ));
            return interaction.showModal(modal);
        }

        case 'manage_text': {
            const titleInput = new TextInputBuilder()
                .setCustomId('title')
                .setLabel('Titel')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setMaxLength(MAX_TITLE_LENGTH)
                .setValue(ev.title.slice(0, MAX_TITLE_LENGTH));
            const descInput = new TextInputBuilder()
                .setCustomId('description')
                .setLabel('Beschreibung / Taktik')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(false)
                .setMaxLength(MAX_DESCRIPTION_LENGTH);
            if (ev.description) descInput.setValue(ev.description.slice(0, MAX_DESCRIPTION_LENGTH));

            const modal = new ModalBuilder()
                .setCustomId(`modal_text:${messageId}`)
                .setTitle('Event bearbeiten')
                .addComponents(
                    new ActionRowBuilder().addComponents(titleInput),
                    new ActionRowBuilder().addComponents(descInput)
                );
            return interaction.showModal(modal);
        }

        case 'manage_ping': {
            const ids = Array.from(ev.signups.keys());
            if (ids.length === 0) return interaction.update({ content: 'ℹ️ Es ist noch niemand angemeldet.', components: [] });
            const channel = await client.channels.fetch(ev.channelId).catch(() => null);
            if (!channel) return interaction.update({ content: '❌ Kanal nicht gefunden.', components: [] });
            await channel.send({
                content: `📣 **${ev.title}** (${eventWhen(ev)}) – Aufruf von <@${interaction.user.id}>:\n${ids.map(id => `<@${id}>`).join(' ')}\n${eventLink(ev, messageId)}`,
                allowedMentions: { users: ids }
            });
            return interaction.update({ content: `✅ ${ids.length} Teilnehmer angepingt.`, components: [] });
        }

        case 'manage_kick': {
            if (ev.signups.size === 0) return interaction.update({ content: 'ℹ️ Es ist noch niemand angemeldet.', components: [] });
            const select = new UserSelectMenuBuilder()
                .setCustomId(`manage_kick_select:${messageId}`)
                .setPlaceholder('Wen möchtest du austragen?')
                .setMinValues(1)
                .setMaxValues(Math.min(25, ev.signups.size));
            return interaction.update({
                content: `🚪 Wähle die Teilnehmer, die aus **${ev.title}** ausgetragen werden sollen:`,
                components: [new ActionRowBuilder().addComponents(select)]
            });
        }

        case 'manage_delete':
            return interaction.update({
                content: `⚠️ **${ev.title}** wirklich absagen? Alle Angemeldeten werden per DM informiert.`,
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`manage_delete_confirm:${messageId}`).setLabel('Ja, absagen').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`manage_back:${messageId}`).setLabel('Zurück').setStyle(ButtonStyle.Secondary)
                )]
            });

        case 'manage_delete_confirm':
            await interaction.deferUpdate(); // DM-Versand kann länger als 3 s dauern
            await removeEvent(messageId, {
                notifyText: `❌ Das Event **${ev.title}** (${eventWhen(ev)}) wurde abgesagt.`
            });
            return interaction.editReply({ content: '🗑️ Event wurde abgesagt und gelöscht.', components: [] });

        case 'manage_back':
            return interaction.update({ content: `⚙️ **${ev.title}** verwalten:`, components: manageMenu(messageId) });
    }
}

async function handleKickSelect(interaction) {
    const messageId = interaction.customId.split(':')[1];
    const ev = activeEvents.get(messageId);
    if (!ev) return interaction.update({ content: '❌ Event existiert nicht mehr.', components: [] });
    if (!canManage(interaction, ev)) return interaction.update({ content: '🔒 Keine Berechtigung.', components: [] });

    await interaction.deferUpdate();
    const before = mainIds(ev);
    const removed = [];
    for (const userId of interaction.values) {
        if (ev.signups.delete(userId)) {
            removed.push(userId);
            await dbSafe('Anmeldung löschen', () => db.deleteSignup(messageId, userId));
            await sendDm(userId, `ℹ️ Du wurdest von <@${interaction.user.id}> aus dem Event **${ev.title}** (${eventWhen(ev)}) ausgetragen.`);
        }
    }

    if (removed.length === 0) {
        return interaction.editReply({ content: 'ℹ️ Keiner der gewählten Nutzer war angemeldet.', components: [] });
    }

    await refreshEventMessage(messageId);
    scheduleDashboardUpdate();
    await notifyPromotions(messageId, ev, before);
    return interaction.editReply({ content: `✅ Ausgetragen: ${removed.map(id => `<@${id}>`).join(', ')}`, components: [] });
}

async function handleModal(interaction) {
    const [action, messageId] = interaction.customId.split(':');
    const ev = activeEvents.get(messageId);
    if (!ev) return interaction.reply({ content: '❌ Event existiert nicht mehr.', flags: EPHEMERAL });
    if (!canManage(interaction, ev)) return interaction.reply({ content: '🔒 Keine Berechtigung.', flags: EPHEMERAL });

    if (action === 'modal_time') {
        const parsed = parseEventTime(interaction.fields.getTextInputValue('time'));
        if (!parsed.ok) return interaction.reply({ content: `❌ ${parsed.error}`, flags: EPHEMERAL });

        await interaction.deferReply({ flags: EPHEMERAL });
        const oldWhen = eventWhen(ev);
        ev.startTimestamp = parsed.timestamp;
        ev.time = formatBerlin(parsed.timestamp);
        ev.expireTimestamp = parsed.timestamp + AUTO_DELETE_DELAY_MINUTES * MINUTE;
        ev.reminderSent = false;
        await dbSafe('Event aktualisieren', () => db.updateEvent(messageId, ev));
        await refreshEventMessage(messageId);
        scheduleDashboardUpdate();

        for (const userId of ev.signups.keys()) {
            if (userId === interaction.user.id) continue;
            await sendDm(userId, `🕒 Neue Startzeit für **${ev.title}**: ${eventWhen(ev)}\n*(vorher: ${oldWhen})*\n${eventLink(ev, messageId)}`);
        }
        return interaction.editReply({ content: `✅ Neue Startzeit: **${ev.time}**. Angemeldete wurden informiert.` });
    }

    if (action === 'modal_text') {
        const title = interaction.fields.getTextInputValue('title').trim();
        if (!title) return interaction.reply({ content: '❌ Der Titel darf nicht leer sein.', flags: EPHEMERAL });
        ev.title = title;
        ev.description = interaction.fields.getTextInputValue('description').trim();
        await dbSafe('Event aktualisieren', () => db.updateEvent(messageId, ev));
        await refreshEventMessage(messageId);
        scheduleDashboardUpdate();
        return interaction.reply({ content: '✅ Event aktualisiert.', flags: EPHEMERAL });
    }
}

function setupStepPayload(session, prefix = '') {
    const isRaid = session.eventType === 'raid';
    const groups = Math.ceil(EVENT_TYPES[session.eventType].maxMembers / GROUP_SIZE);
    const head = isRaid
        ? `✅ Modus gewählt: **⚔️ Raid (max. ${EVENT_TYPES.raid.maxMembers} Member = ${groups} Gruppen à ${GROUP_SIZE})**`
        : `✅ Modus gewählt: **👥 Gruppe (max. ${EVENT_TYPES.group.maxMembers} Member)**`;
    const presetLines = SETUP_PRESETS.map(p => `${p.emoji} **${p.label}:** ${setupText(p.perGroup)}`);
    const row = new ActionRowBuilder().addComponents(
        ...SETUP_PRESETS.map(p => new ButtonBuilder()
            .setCustomId(`wizard_setup_${p.id}`)
            .setLabel(p.label)
            .setEmoji(p.emoji)
            .setStyle(p.id === 'standard' ? ButtonStyle.Success : ButtonStyle.Primary)),
        new ButtonBuilder().setCustomId('wizard_setup_custom').setLabel('Eigene…').setEmoji('✏️').setStyle(ButtonStyle.Secondary)
    );
    return {
        content: `${prefix}${head}\n\n🧩 **Schritt 2/5:** Wie soll die Aufstellung ${isRaid ? '**je Gruppe**' : 'der Gruppe'} aussehen?\n`
            + presetLines.join('\n')
            + '\n*Freie Plätze kann jede Rolle belegen. Wer sich anmeldet, wenn die Plätze seiner Rolle voll sind, kommt auf die Reserve.*',
        components: [row, cancelRow()]
    };
}

function customSetupModal() {
    const field = (role, value) => new ActionRowBuilder().addComponents(
        new TextInputBuilder()
            .setCustomId(role)
            .setLabel(`${ROLES[role].label} je Gruppe`)
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(1)
            .setPlaceholder('0')
            .setValue(value)
    );
    return new ModalBuilder()
        .setCustomId('wizard_setup_modal')
        .setTitle(`Eigene Aufstellung (${GROUP_SIZE} Plätze je Gruppe)`)
        .addComponents(field('tank', '1'), field('heal', '1'), field('support', '0'), field('dd', '0'));
}

function titleStepPayload(session) {
    const isRaid = session.eventType === 'raid';
    const optionsList = isRaid ? PREDEFINED_RAID_TITLES : PREDEFINED_GROUP_TITLES;
    const titleSelect = new StringSelectMenuBuilder()
        .setCustomId('wizard_title_select')
        .setPlaceholder(isRaid ? 'Wähle einen Raid aus (max. 10 Member)...' : 'Wähle ein Gruppen-Event aus (max. 5 Member)...')
        .addOptions(optionsList.map(item =>
            new StringSelectMenuOptionBuilder()
                .setLabel(item.label)
                .setValue(item.value)
                .setDescription(item.description)
                .setEmoji(item.emoji)
        ));
    const summary = setupSummary({ eventType: session.eventType, maxMembers: EVENT_TYPES[session.eventType].maxMembers, roleSetup: session.roleSetup });
    return {
        content: `✅ Aufstellung: **${summary}**\n\n📌 **Schritt 3/5:** ${isRaid ? 'Welchen Raid möchtest du planen?' : 'Welches Gruppen-Event möchtest du planen?'}`,
        components: [new ActionRowBuilder().addComponents(titleSelect), cancelRow()]
    };
}

async function handleSetupModal(interaction) {
    const session = wizardSessions.get(interaction.user.id);
    if (!session || session.step !== 'SELECT_SETUP') {
        return interaction.reply({ content: '⌛ Diese Event-Erstellung ist abgelaufen. Starte sie mit `/event-create` neu.' });
    }
    touchSession(session);
    const values = {};
    for (const role of Object.keys(ROLES)) {
        try { values[role] = interaction.fields.getTextInputValue(role); } catch { values[role] = ''; }
    }
    const parsed = parseCustomSetup(values);
    if (!parsed.ok) {
        return interaction.reply(setupStepPayload(session, `❌ ${parsed.error} Bitte wähle erneut.\n\n`));
    }
    session.roleSetup = parsed.setup;
    session.step = 'SELECT_TITLE';
    return interaction.reply(titleStepPayload(session));
}

async function handleWizardInteraction(interaction) {
    const session = wizardSessions.get(interaction.user.id);
    if (!session) {
        return interaction.update({
            content: '⌛ Diese Event-Erstellung ist abgelaufen. Starte sie mit `/event-create` neu.',
            components: []
        });
    }
    touchSession(session);

    if (interaction.customId === 'wizard_cancel') {
        wizardSessions.delete(interaction.user.id);
        return interaction.update({ content: '🛑 Event-Erstellung abgebrochen.', components: [] });
    }

    // Schritt 1/5: Gruppe oder Raid
    if (interaction.customId === 'wizard_type_group' || interaction.customId === 'wizard_type_raid') {
        const isRaid = interaction.customId === 'wizard_type_raid';
        session.eventType = isRaid ? 'raid' : 'group';
        session.step = 'SELECT_SETUP';
        return interaction.update(setupStepPayload(session));
    }

    // Schritt 2/5: Aufstellung (Vorlage oder eigene)
    if (interaction.customId.startsWith('wizard_setup_')) {
        if (session.step !== 'SELECT_SETUP') return interaction.update({ content: 'ℹ️ Dieser Schritt ist schon erledigt.', components: [] });
        const id = interaction.customId.slice('wizard_setup_'.length);

        if (id === 'custom') {
            return interaction.showModal(customSetupModal());
        }
        const preset = presetById(id);
        if (!preset) return interaction.update(setupStepPayload(session));
        session.roleSetup = preset.perGroup ? { ...preset.perGroup } : null;
        session.step = 'SELECT_TITLE';
        return interaction.update(titleStepPayload(session));
    }

    // Schritt 3/5: Titel
    if (interaction.customId === 'wizard_title_select') {
        const selectedVal = interaction.values[0];
        const sourceList = session.eventType === 'raid' ? PREDEFINED_RAID_TITLES : PREDEFINED_GROUP_TITLES;

        if (selectedVal === 'CUSTOM_TITLE') {
            session.step = 'INPUT_CUSTOM_TITLE';
            session.bgImage = null;
            await interaction.update({ content: '✏️ Du hast **Eigener Titel** gewählt.', components: [] });
            return interaction.user.send({ content: `Bitte schreibe jetzt deinen **gewünschten Event-Namen** in den Chat (max. ${MAX_TITLE_LENGTH} Zeichen):`, components: [cancelRow()] });
        }

        const selectedItem = sourceList.find(item => item.value === selectedVal);
        session.title = selectedItem ? selectedItem.value : selectedVal;
        session.bgImage = selectedItem ? (selectedItem.bgImage || null) : null;
        session.step = 'INPUT_TIME';

        await interaction.update({ content: `✅ Titel gewählt: **${session.title}**`, components: [] });
        return interaction.user.send({ content: STEP_TIME_TEXT, components: [cancelRow()] });
    }
}

async function handleCreatorDelete(interaction) {
    const targetMsgId = interaction.customId.replace('creator_delete_', '');
    const ev = activeEvents.get(targetMsgId);
    if (!ev) return interaction.update({ content: 'ℹ️ Event existiert nicht mehr.', components: [] });
    if (ev.creatorId !== interaction.user.id) return interaction.reply({ content: '🔒 Keine Berechtigung.' });

    await interaction.deferUpdate();
    await removeEvent(targetMsgId, { notifyText: `❌ Das Event **${ev.title}** (${eventWhen(ev)}) wurde abgesagt.` });
    return interaction.editReply({ content: '🗑️ Event wurde erfolgreich gelöscht.', components: [] });
}

async function handleInteraction(interaction) {
    if (interaction.isChatInputCommand()) return handleCommand(interaction);

    if (interaction.isModalSubmit()) {
        if (interaction.customId === 'wizard_setup_modal') return handleSetupModal(interaction);
        return handleModal(interaction);
    }

    if (interaction.isUserSelectMenu() && interaction.customId.startsWith('manage_kick_select:')) {
        return handleKickSelect(interaction);
    }

    if (interaction.isStringSelectMenu()) {
        if (interaction.customId === 'select_class') return handleClassSelect(interaction);
        if (interaction.customId === 'wizard_title_select') return handleWizardInteraction(interaction);
    }

    if (interaction.isButton()) {
        const id = interaction.customId;
        if (id.startsWith('wizard_')) return handleWizardInteraction(interaction);
        if (id === 'event_decline') return handleDecline(interaction);
        if (id === 'event_manage' || id.startsWith('manage_')) return handleManageButton(interaction);
        if (id.startsWith('creator_delete_')) return handleCreatorDelete(interaction);
        if (id === 'dashboard_refresh_btn' || id === 'dm_refresh_dashboard') {
            await interaction.deferReply({ flags: EPHEMERAL });
            await updateAllDashboards();
            return interaction.editReply({ content: '🔄 Dashboard wurde aktualisiert!' });
        }
    }
}

client.on(Events.InteractionCreate, async (interaction) => {
    try {
        await handleInteraction(interaction);
    } catch (err) {
        console.error(`Fehler bei Interaktion "${interaction.customId || interaction.commandName}":`, err);
        if (!interaction.isRepliable()) return;
        const payload = { content: '❌ Da ist etwas schiefgelaufen. Bitte versuche es erneut.', flags: EPHEMERAL };
        try {
            if (interaction.replied || interaction.deferred) await interaction.followUp(payload);
            else await interaction.reply(payload);
        } catch { /* Interaktion bereits abgelaufen */ }
    }
});

client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot || message.guild) return;
    try {
        await handleWizardMessage(message);
    } catch (err) {
        console.error('Fehler im DM-Wizard:', err);
    }
});

// Event-Nachricht oder Dashboard manuell gelöscht -> aufräumen
client.on(Events.MessageDelete, async (message) => {
    if (activeEvents.has(message.id)) {
        console.log(`[Aufräumen] Event-Nachricht ${message.id} wurde manuell gelöscht.`);
        await removeEvent(message.id, { deleteMessage: false });
    }
    for (const [channelId, dash] of activeDashboards.entries()) {
        if (dash.messageId === message.id) {
            activeDashboards.delete(channelId);
            await dbSafe('Dashboard löschen', () => db.deleteDashboard(channelId));
        }
    }
});

client.on(Events.ChannelDelete, async (channel) => {
    for (const [messageId, ev] of Array.from(activeEvents.entries())) {
        if (ev.channelId === channel.id) await removeEvent(messageId, { deleteMessage: false });
    }
    if (activeDashboards.delete(channel.id)) {
        await dbSafe('Dashboard löschen', () => db.deleteDashboard(channel.id));
    }
});

// ==========================================
// Hintergrund-Aufgaben: Erinnerungen, Auto-Delete, Wizard-Timeout
// ==========================================
async function sendReminders(messageId, ev) {
    const { main, reserve } = splitRoster(ev);
    const link = eventLink(ev, messageId);
    for (const [userId, s] of main) {
        await sendDm(userId, `⏰ **Erinnerung:** **${ev.title}** startet ${discordTimestamp(ev.startTimestamp, 'R')} (${discordTimestamp(ev.startTimestamp, 't')}).\nDu bist dabei als ${s.emoji} **${signupLabel(s)}**.\n${link}`);
    }
    for (const [index, [userId]] of reserve.entries()) {
        await sendDm(userId, `⏰ **${ev.title}** startet ${discordTimestamp(ev.startTimestamp, 'R')}. Du stehst auf der **Reserve (Platz ${index + 1})** – halte dich bereit!\n${link}`);
    }
}

let tickRunning = false;

async function backgroundTick() {
    if (tickRunning) return;
    tickRunning = true;
    try {
        const now = Date.now();

        for (const [messageId, ev] of Array.from(activeEvents.entries())) {
            if (REMINDER_MINUTES > 0 && !ev.reminderSent && ev.startTimestamp
                && now >= ev.startTimestamp - REMINDER_MINUTES * MINUTE && now < ev.startTimestamp + 5 * MINUTE) {
                ev.reminderSent = true;
                await dbSafe('Erinnerung markieren', () => db.setReminderSent(messageId, true));
                if (ev.signups.size > 0) {
                    console.log(`[Erinnerung] Sende Erinnerung für "${ev.title}" an ${ev.signups.size} Spieler.`);
                    await sendReminders(messageId, ev);
                }
            }

            if (ev.expireTimestamp && now >= ev.expireTimestamp) {
                console.log(`[Auto-Delete] Lösche Event "${ev.title}" (${AUTO_DELETE_DELAY_MINUTES} Min. nach Start).`);
                await removeEvent(messageId);
            }
        }

        for (const [userId, session] of wizardSessions.entries()) {
            if (now - (session.updatedAt || 0) > WIZARD_TIMEOUT_MINUTES * MINUTE && session.step !== 'PUBLISHING') {
                wizardSessions.delete(userId);
            }
        }
    } catch (err) {
        console.error('Fehler im Hintergrund-Check:', err);
    } finally {
        tickRunning = false;
    }
}

client.once(Events.ClientReady, async () => {
    try {
        await db.ensureSchema();
        await db.loadAll(activeEvents, activeDashboards);
        console.log(`[PostgreSQL] ${activeEvents.size} Events und ${activeDashboards.size} Dashboards geladen.`);
    } catch (dbErr) {
        console.error('[PostgreSQL] Fehler bei Initialisierung/Laden – Bot läuft ohne Persistenz weiter:', dbErr.message || dbErr);
    }

    console.log(`[Shugo-Eventplaner v${VERSION}] Bot ist eingeloggt als ${client.user.tag}!`);
    try {
        await client.application.commands.set(commands);
        console.log('Slash Commands erfolgreich registriert.');
    } catch (error) {
        console.error('Fehler beim Registrieren der Slash Commands:', error);
    }

    migrateMentionTags().catch(err => console.error('[Namen] Umstellung alter Einträge fehlgeschlagen:', err.message || err));

    setInterval(backgroundTick, 15 * 1000).unref();
    backgroundTick();
    scheduleDashboardUpdate();
});

client.on(Events.Error, (err) => console.error('[Discord] Client-Fehler:', err));
process.on('unhandledRejection', (err) => console.error('[Prozess] Unbehandelte Promise-Ablehnung:', err));

async function shutdown(signal) {
    console.log(`[Shugo-Eventplaner] ${signal} empfangen, fahre herunter...`);
    try { await client.destroy(); } catch { /* egal */ }
    try { await pool.end(); } catch { /* egal */ }
    process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

if (!process.env.DISCORD_TOKEN) {
    console.error('DISCORD_TOKEN ist nicht gesetzt – Bot kann nicht starten.');
    process.exit(1);
}
client.login(process.env.DISCORD_TOKEN);
