// ==========================================
// Embeds & Komponenten (Event-Nachricht, Dashboard)
// ==========================================
const {
    EmbedBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ButtonBuilder,
    ButtonStyle
} = require('discord.js');
const { VERSION, EVENT_TYPES, CLASSES, ROLES, findClass } = require('./config');
const { discordTimestamp } = require('./time');

const FIELD_LIMIT = 1024;
const DESCRIPTION_LIMIT = 4096;

function truncate(text, limit) {
    if (text.length <= limit) return text;
    return text.slice(0, limit - 1) + '…';
}

/** Fügt Zeilen hinzu, solange das Limit nicht überschritten wird. */
function joinLines(lines, limit, moreText = (n) => `… und ${n} weitere`) {
    let out = '';
    for (let i = 0; i < lines.length; i++) {
        const candidate = out + lines[i] + '\n';
        const suffix = i < lines.length - 1 ? moreText(lines.length - i) : '';
        if (candidate.length + suffix.length > limit) {
            return out + moreText(lines.length - i);
        }
        out = candidate;
    }
    return out.trimEnd();
}

function typeInfo(ev) {
    return EVENT_TYPES[ev.eventType] || EVENT_TYPES.group;
}

function getSortedSignups(ev) {
    return Array.from(ev.signups.entries())
        .sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
}

/** Teilt die Anmeldungen in Hauptkader und Reserve (nach Anmeldezeitpunkt). */
function splitRoster(ev) {
    const max = ev.maxMembers || typeInfo(ev).maxMembers;
    const sorted = getSortedSignups(ev);
    return { main: sorted.slice(0, max), reserve: sorted.slice(max), max };
}

/** z.B. "🛡️ 1 Tank · ❤️ 1 Heiler · ⚔️ 3 DD" */
function compositionText(entries) {
    const counts = {};
    for (const [, s] of entries) {
        const cls = findClass(s.className);
        const role = cls ? cls.role : 'dd';
        counts[role] = (counts[role] || 0) + 1;
    }
    return Object.keys(ROLES)
        .filter(r => counts[r])
        .map(r => `${ROLES[r].icon} ${counts[r]} ${ROLES[r].label}`)
        .join(' · ');
}

/** Hinweise auf fehlende Rollen im Hauptkader. */
function missingRoles(mainEntries) {
    const roles = new Set(mainEntries.map(([, s]) => (findClass(s.className) || {}).role));
    const missing = [];
    if (!roles.has('tank')) missing.push('Tank');
    if (!roles.has('heal')) missing.push('Heiler');
    return missing;
}

function classLabel(name) {
    const cls = findClass(name);
    return cls ? (cls.label || cls.name) : name;
}

function timeText(ev) {
    if (ev.startTimestamp) {
        return `${discordTimestamp(ev.startTimestamp, 'F')}\n${discordTimestamp(ev.startTimestamp, 'R')}`;
    }
    return ev.time || '—';
}

function buildEventEmbed(ev) {
    const info = typeInfo(ev);
    const { main, reserve, max } = splitRoster(ev);

    const mainLines = main.map(([, s]) => `${s.emoji} **${classLabel(s.className)}**: ${s.tag}`);
    const free = max - main.length;
    if (main.length > 0 && free > 0) mainLines.push(`▫️ *${free} ${free === 1 ? 'Platz' : 'Plätze'} frei*`);
    const mainText = main.length === 0 ? '*Noch keine Anmeldungen*' : joinLines(mainLines, FIELD_LIMIT);

    const embed = new EmbedBuilder()
        .setTitle(truncate(`📅 ${info.label}: ${ev.title}`, 256))
        .setColor(info.color);

    if (ev.description) embed.setDescription(truncate(ev.description, DESCRIPTION_LIMIT));
    if (ev.bgImage) embed.setImage(ev.bgImage);

    const fields = [
        { name: '🕒 Datum / Uhrzeit', value: timeText(ev), inline: true },
        { name: '🎯 Modus', value: `${info.icon} ${info.label} (max. ${max})`, inline: true },
        { name: '👑 Erstellt von', value: ev.creator, inline: true },
        { name: `👥 Aufstellung (${main.length}/${max})`, value: mainText, inline: false }
    ];

    if (main.length > 0) {
        const missing = missingRoles(main);
        let comp = compositionText(main);
        if (missing.length > 0 && main.length < max) comp += `\n⚠️ Es fehlt noch: ${missing.join(', ')}`;
        fields.push({ name: '🧩 Zusammensetzung', value: truncate(comp, FIELD_LIMIT), inline: false });
    }

    if (reserve.length > 0) {
        const reserveLines = reserve.map(([, s], i) => `${i + 1}. ${s.emoji} **${classLabel(s.className)}**: ${s.tag}`);
        fields.push({ name: `⏳ Reserve (${reserve.length})`, value: joinLines(reserveLines, FIELD_LIMIT), inline: false });
    }

    embed.addFields(fields)
        .setFooter({ text: `Shugo-Eventplaner v${VERSION} – Klasse wählen zum Anmelden, erneut wählen zum Wechseln.` })
        .setTimestamp();

    return embed;
}

function buildEventComponents() {
    const classSelect = new StringSelectMenuBuilder()
        .setCustomId('select_class')
        .setPlaceholder('Melde dich mit deiner Klasse an...')
        .addOptions(CLASSES.map(c =>
            new StringSelectMenuOptionBuilder()
                .setLabel(c.label || c.name)
                .setValue(c.name)
                .setEmoji(c.emoji)
                .setDescription(ROLES[c.role].label)
        ));

    const declineButton = new ButtonBuilder()
        .setCustomId('event_decline')
        .setLabel('Austragen / Absagen')
        .setStyle(ButtonStyle.Danger);

    const manageButton = new ButtonBuilder()
        .setCustomId('event_manage')
        .setLabel('Verwalten')
        .setEmoji('⚙️')
        .setStyle(ButtonStyle.Secondary);

    return [
        new ActionRowBuilder().addComponents(classSelect),
        new ActionRowBuilder().addComponents(declineButton, manageButton)
    ];
}

function eventLink(ev, messageId) {
    return `https://discord.com/channels/${ev.guildId}/${ev.channelId}/${messageId}`;
}

/** Events eines Servers, sortiert nach Startzeit (ohne Startzeit ans Ende). */
function sortedGuildEvents(activeEvents, guildId) {
    return Array.from(activeEvents.entries())
        .filter(([, ev]) => !guildId || ev.guildId === guildId)
        .sort((a, b) => (a[1].startTimestamp || Infinity) - (b[1].startTimestamp || Infinity));
}

function eventSummaryLine(messageId, ev) {
    const info = typeInfo(ev);
    const { main, reserve, max } = splitRoster(ev);
    const when = ev.startTimestamp
        ? `${discordTimestamp(ev.startTimestamp, 'f')} (${discordTimestamp(ev.startTimestamp, 'R')})`
        : `*${ev.time}*`;
    const count = reserve.length > 0 ? `${main.length}/${max} + ${reserve.length} Reserve` : `${main.length}/${max}`;
    const full = main.length >= max ? ' ✅ voll' : '';
    const comp = main.length > 0 ? ` · ${compositionText(main)}` : '';
    return `${info.icon} **${ev.title}** – ${when}\n　└ 👥 ${count}${full}${comp} · [Zum Event](${eventLink(ev, messageId)})`;
}

function buildDashboardEmbed(activeEvents, guildId) {
    const events = sortedGuildEvents(activeEvents, guildId);
    const embed = new EmbedBuilder()
        .setTitle('📋 Shugo-Eventplaner Dashboard (Live)')
        .setColor(0xFFD700)
        .setFooter({ text: `Shugo-Eventplaner v${VERSION} – Neues Event: /event-create` })
        .setTimestamp();

    if (events.length === 0) {
        embed.setDescription('Übersicht aller aktiven Gruppen und Raids.\n\n*Derzeit sind keine Events geplant.*');
        return embed;
    }

    const lines = events.map(([id, ev]) => eventSummaryLine(id, ev));
    embed.setDescription(joinLines(
        [`Übersicht aller aktiven Gruppen und Raids (${events.length}).\n`, ...lines],
        DESCRIPTION_LIMIT,
        (n) => `… und ${n} weitere Events (siehe /events)`
    ));
    return embed;
}

function buildDashboardComponents() {
    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('dashboard_refresh_btn')
            .setLabel('🔄 Dashboard aktualisieren')
            .setStyle(ButtonStyle.Secondary)
    )];
}

module.exports = {
    getSortedSignups,
    splitRoster,
    compositionText,
    classLabel,
    buildEventEmbed,
    buildEventComponents,
    buildDashboardEmbed,
    buildDashboardComponents,
    sortedGuildEvents,
    eventSummaryLine,
    eventLink,
    joinLines,
    truncate
};
