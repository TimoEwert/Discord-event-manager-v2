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
const { VERSION, EVENT_TYPES, CLASSES, ROLES, GROUP_SIZE, findClass } = require('./config');
const { discordTimestamp } = require('./time');
const { signupRole, sortedSignups, assignRoster, openRoleSlots, setupSummary, ROLE_ORDER } = require('./roster');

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
    return sortedSignups(ev);
}

/** Teilt die Anmeldungen in Aufstellung (ggf. nach Gruppen/Rollen) und Reserve. */
function splitRoster(ev) {
    return assignRoster(ev);
}

/** z.B. "🛡️ 1 Tank · ❤️ 1 Heiler · ⚔️ 3 DD" */
function compositionText(entries) {
    const counts = {};
    for (const [, s] of entries) {
        const role = signupRole(s);
        counts[role] = (counts[role] || 0) + 1;
    }
    return Object.keys(ROLES)
        .filter(r => counts[r])
        .map(r => `${ROLES[r].icon} ${counts[r]} ${ROLES[r].label}`)
        .join(' · ');
}

/** Hinweise auf fehlende Rollen: mit Vorgabe die offenen Rollen-Plätze, sonst Tank/Heiler. */
function missingRoles(roster) {
    if (roster.groups) {
        const open = openRoleSlots(roster.groups);
        return ROLE_ORDER.filter(r => open[r]).map(r => `${open[r]} ${ROLES[r].label}`);
    }
    const roles = new Set(roster.main.map(([, s]) => signupRole(s)));
    const missing = [];
    if (!roles.has('tank')) missing.push('Tank');
    if (!roles.has('heal')) missing.push('Heiler');
    return missing;
}

/** Klasse + gewählte Rolle, falls sie von der Standardrolle abweicht (z.B. "Kantor (Heiler)"). */
function signupLabel(s) {
    const cls = findClass(s.className);
    const role = signupRole(s);
    const label = classLabel(s.className);
    return cls && cls.role !== role ? `${label} als ${ROLES[role].label}` : label;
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

function memberLine([, s]) {
    return `${s.emoji} **${signupLabel(s)}**: ${s.tag}`;
}

/** Zeilen einer Gruppe: Mitglieder + offene Plätze. */
function groupLines(group) {
    const lines = group.members.map(memberLine);
    for (const role of ROLE_ORDER) {
        for (let i = 0; i < group.open[role]; i++) lines.push(`▫️ *${ROLES[role].icon} ${ROLES[role].label} frei*`);
    }
    const free = group.open.free;
    if (free > 0) lines.push(`▫️ *${free} ${free === 1 ? 'Platz' : 'Plätze'} frei (jede Rolle)*`);
    return lines;
}

function buildEventEmbed(ev) {
    const info = typeInfo(ev);
    const roster = splitRoster(ev);
    const { main, reserve, max, groups } = roster;

    const embed = new EmbedBuilder()
        .setTitle(truncate(`📅 ${info.label}: ${ev.title}`, 256))
        .setColor(info.color);

    if (ev.description) embed.setDescription(truncate(ev.description, DESCRIPTION_LIMIT));
    if (ev.bgImage) embed.setImage(ev.bgImage);

    const fields = [
        { name: '🕒 Datum / Uhrzeit', value: timeText(ev), inline: true },
        { name: '🎯 Modus', value: `${info.icon} ${info.label} (max. ${max})\n🧩 ${setupSummary(ev)}`, inline: true },
        { name: '👑 Erstellt von', value: ev.creator, inline: true }
    ];

    if (groups) {
        groups.forEach((g, i) => {
            const name = groups.length > 1
                ? `👥 Gruppe ${i + 1} (${g.members.length}/${GROUP_SIZE})`
                : `👥 Aufstellung (${main.length}/${max})`;
            fields.push({ name, value: joinLines(groupLines(g), FIELD_LIMIT), inline: false });
        });
    } else {
        const mainLines = main.map(memberLine);
        const free = max - main.length;
        if (main.length > 0 && free > 0) mainLines.push(`▫️ *${free} ${free === 1 ? 'Platz' : 'Plätze'} frei*`);
        const mainText = main.length === 0 ? '*Noch keine Anmeldungen*' : joinLines(mainLines, FIELD_LIMIT);
        fields.push({ name: `👥 Aufstellung (${main.length}/${max})`, value: mainText, inline: false });
    }

    if (main.length > 0) {
        const missing = missingRoles(roster);
        let comp = compositionText(main);
        if (missing.length > 0 && main.length < max) comp += `\n⚠️ Es fehlt noch: ${missing.join(', ')}`;
        fields.push({ name: '🧩 Zusammensetzung', value: truncate(comp, FIELD_LIMIT), inline: false });
    }

    if (reserve.length > 0) {
        const reserveLines = reserve.map((e, i) => `${i + 1}. ${memberLine(e)}`);
        const hint = main.length < max ? ' – Plätze für diese Rollen belegt' : '';
        fields.push({ name: `⏳ Reserve (${reserve.length})${hint}`, value: joinLines(reserveLines, FIELD_LIMIT), inline: false });
    }

    embed.addFields(fields)
        .setFooter({ text: `Shugo-Eventplaner v${VERSION} – Klasse wählen zum Anmelden, erneut wählen zum Wechseln.` })
        .setTimestamp();

    return embed;
}

/** Optionen der Klassenauswahl; Klassen mit Zusatzrollen (Kantor) erscheinen mehrfach. Wert: "Klasse" oder "Klasse|rolle". */
function classOptions() {
    const options = [];
    for (const c of CLASSES) {
        const name = c.label || c.name;
        options.push(new StringSelectMenuOptionBuilder()
            .setLabel(c.altRoles ? `${name} (${ROLES[c.role].label})` : name)
            .setValue(c.name)
            .setEmoji(c.emoji)
            .setDescription(ROLES[c.role].label));
        for (const role of c.altRoles || []) {
            options.push(new StringSelectMenuOptionBuilder()
                .setLabel(`${name} als ${ROLES[role].label}`)
                .setValue(`${c.name}|${role}`)
                .setEmoji(c.emoji)
                .setDescription(`${name} spielt ${ROLES[role].label}`));
        }
    }
    return options;
}

function buildEventComponents() {
    const classSelect = new StringSelectMenuBuilder()
        .setCustomId('select_class')
        .setPlaceholder('Melde dich mit deiner Klasse an...')
        .addOptions(classOptions());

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
    signupLabel,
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
