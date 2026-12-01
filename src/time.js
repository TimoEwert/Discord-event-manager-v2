// ==========================================
// Zeit-Eingaben (deutsch) robust parsen – unabhängig von der Server-Zeitzone.
// Alle Eingaben werden als Europe/Berlin interpretiert.
// ==========================================
const { TIMEZONE } = require('./config');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const MAX_FUTURE_DAYS = 366;

const WEEKDAYS = {
    so: 0, sonntag: 0,
    mo: 1, montag: 1,
    di: 2, dienstag: 2,
    mi: 3, mittwoch: 3,
    do: 4, donnerstag: 4,
    fr: 5, freitag: 5,
    sa: 6, samstag: 6
};

const partsFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    weekday: 'short'
});

const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Liefert Datum/Uhrzeit-Bestandteile eines Zeitpunkts in Europe/Berlin. */
function zonedParts(timestamp) {
    const parts = {};
    for (const p of partsFormatter.formatToParts(new Date(timestamp))) {
        parts[p.type] = p.value;
    }
    return {
        year: Number(parts.year),
        month: Number(parts.month),
        day: Number(parts.day),
        hour: Number(parts.hour),
        minute: Number(parts.minute),
        second: Number(parts.second),
        weekday: WEEKDAY_INDEX[parts.weekday]
    };
}

/** Offset (ms) der Zeitzone zum Zeitpunkt `timestamp` (z.B. +3600000 im Winter). */
function zoneOffset(timestamp) {
    const p = zonedParts(timestamp);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return asUtc - Math.floor(timestamp / 1000) * 1000;
}

/**
 * Wandelt eine Wanduhrzeit in Europe/Berlin in einen UTC-Timestamp um.
 * Gibt null zurück, wenn das Datum ungültig ist (z.B. 31.02.).
 */
function berlinToUtc(year, month, day, hour, minute) {
    const naive = Date.UTC(year, month - 1, day, hour, minute, 0);
    const check = new Date(naive);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
        || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
        return null;
    }
    // Zweimal annähern, damit Sommer-/Winterzeit-Wechsel korrekt behandelt werden
    let ts = naive - zoneOffset(naive);
    ts = naive - zoneOffset(ts);
    return ts;
}

function parseClock(str) {
    if (!str) return { hour: 20, minute: 0, implicit: true };
    const m = str.match(/^(\d{1,2})(?:[:.](\d{2}))?$/);
    if (!m) return null;
    const hour = Number(m[1]);
    const minute = m[2] !== undefined ? Number(m[2]) : 0;
    if (hour > 23 || minute > 59) return null;
    return { hour, minute, implicit: false };
}

const FORMAT_HELP = 'Beispiele: `25.10.2026 20:00`, `25.10. 20:00`, `heute 20:00`, `morgen 19:30`, `Freitag 20 Uhr`';

/**
 * Parst eine deutsche Zeitangabe.
 * @returns {{ ok: true, timestamp: number } | { ok: false, error: string }}
 */
function parseEventTime(input, now = Date.now()) {
    if (typeof input !== 'string' || input.trim() === '') {
        return { ok: false, error: `Bitte gib ein Datum mit Uhrzeit an. ${FORMAT_HELP}` };
    }

    const cleaned = input
        .toLowerCase()
        .replace(/,/g, ' ')
        .replace(/\bum\b/g, ' ')
        .replace(/\buhr\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const today = zonedParts(now);
    let year, month, day;
    let rest;
    let explicitYear = false;

    let m;
    if ((m = cleaned.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})?(?:\s+(.*))?$/))) {
        day = Number(m[1]);
        month = Number(m[2]);
        if (m[3]) {
            year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
            explicitYear = true;
        } else {
            year = today.year;
        }
        rest = m[4];
    } else if ((m = cleaned.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ t](.*))?$/))) {
        year = Number(m[1]);
        month = Number(m[2]);
        day = Number(m[3]);
        explicitYear = true;
        rest = m[4];
    } else if ((m = cleaned.match(/^(heute|morgen|übermorgen|uebermorgen)(?:\s+(.*))?$/))) {
        const offsetDays = m[1] === 'heute' ? 0 : m[1] === 'morgen' ? 1 : 2;
        const base = new Date(Date.UTC(today.year, today.month - 1, today.day + offsetDays));
        year = base.getUTCFullYear();
        month = base.getUTCMonth() + 1;
        day = base.getUTCDate();
        rest = m[2];
    } else if ((m = cleaned.match(/^([a-zäöü]+)\.?(?:\s+(.*))?$/)) && WEEKDAYS[m[1]] !== undefined) {
        const target = WEEKDAYS[m[1]];
        let diff = (target - today.weekday + 7) % 7;
        const clock = parseClock(m[2]);
        if (!clock) return { ok: false, error: `Uhrzeit nicht erkannt. ${FORMAT_HELP}` };
        // Heute, aber Uhrzeit schon vorbei -> nächste Woche
        if (diff === 0 && (clock.hour * 60 + clock.minute) <= (today.hour * 60 + today.minute)) diff = 7;
        const base = new Date(Date.UTC(today.year, today.month - 1, today.day + diff));
        year = base.getUTCFullYear();
        month = base.getUTCMonth() + 1;
        day = base.getUTCDate();
        rest = m[2];
    } else if (parseClock(cleaned) && !/^\d{1,2}$/.test(cleaned)) {
        // Nur Uhrzeit (z.B. "20:00") -> heute
        year = today.year;
        month = today.month;
        day = today.day;
        rest = cleaned;
    } else {
        return { ok: false, error: `Datum nicht erkannt. ${FORMAT_HELP}` };
    }

    const clock = parseClock(rest ? rest.trim() : '');
    if (!clock) return { ok: false, error: `Uhrzeit nicht erkannt. ${FORMAT_HELP}` };
    if (clock.implicit) {
        return { ok: false, error: `Bitte gib auch eine Uhrzeit an. ${FORMAT_HELP}` };
    }

    let timestamp = berlinToUtc(year, month, day, clock.hour, clock.minute);
    if (timestamp === null) return { ok: false, error: 'Dieses Datum gibt es nicht. Bitte prüfe Tag und Monat.' };

    // "25.10. 20:00" ohne Jahr, aber schon vorbei -> nächstes Jahr
    if (!explicitYear && /^\d{1,2}\.\d{1,2}\./.test(cleaned) && timestamp < now) {
        const next = berlinToUtc(year + 1, month, day, clock.hour, clock.minute);
        if (next !== null) timestamp = next;
    }

    if (timestamp < now - MINUTE) {
        return { ok: false, error: `Dieser Zeitpunkt (${formatBerlin(timestamp)}) liegt in der Vergangenheit.` };
    }
    if (timestamp > now + MAX_FUTURE_DAYS * DAY) {
        return { ok: false, error: 'Das Event liegt mehr als ein Jahr in der Zukunft.' };
    }

    return { ok: true, timestamp };
}

const displayFormatter = new Intl.DateTimeFormat('de-DE', {
    timeZone: TIMEZONE,
    weekday: 'short',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
});

/** z.B. "Fr., 25.10.2026, 20:00 Uhr" */
function formatBerlin(timestamp) {
    return `${displayFormatter.format(new Date(timestamp))} Uhr`;
}

/** z.B. "25.10.2026 20:00" – geeignet als Vorbelegung zum erneuten Parsen */
function formatInput(timestamp) {
    const p = zonedParts(timestamp);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(p.day)}.${pad(p.month)}.${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Discord-Timestamp-Markup: wird bei jedem Nutzer in seiner Zeitzone angezeigt */
function discordTimestamp(timestamp, style = 'F') {
    return `<t:${Math.floor(timestamp / 1000)}:${style}>`;
}

module.exports = {
    parseEventTime,
    berlinToUtc,
    zonedParts,
    formatBerlin,
    formatInput,
    discordTimestamp,
    FORMAT_HELP,
    MINUTE
};
