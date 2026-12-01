// ==========================================
// Aufstellung: Rollen-Plätze je Gruppe, Verteilung der Anmeldungen, Reserve
// ==========================================
const { EVENT_TYPES, ROLES, GROUP_SIZE, SETUP_PRESETS, findClass } = require('./config');

const ROLE_ORDER = Object.keys(ROLES); // tank, heal, support, dd

/** Rolle einer Anmeldung: gewählte Rolle (z.B. Kantor als Heiler), sonst Standardrolle der Klasse. */
function signupRole(s) {
    if (s && s.role && ROLES[s.role]) return s.role;
    const cls = findClass(s && s.className);
    return cls ? cls.role : 'dd';
}

/** Bereinigt eine Rollenvorgabe je Gruppe. Gibt null zurück, wenn es keine (gültige) Vorgabe gibt. */
function normalizeSetup(perGroup) {
    if (!perGroup || typeof perGroup !== 'object') return null;
    const out = {};
    let sum = 0;
    for (const role of ROLE_ORDER) {
        const n = Number.parseInt(perGroup[role], 10);
        if (Number.isFinite(n) && n > 0) {
            out[role] = n;
            sum += n;
        }
    }
    if (sum === 0 || sum > GROUP_SIZE) return null;
    return out;
}

/**
 * Liest die Eingaben aus „Eigene Aufstellung“ (Zahlen je Gruppe).
 * @returns {{ok: true, setup: object|null} | {ok: false, error: string}}
 */
function parseCustomSetup(values) {
    const perGroup = {};
    let sum = 0;
    for (const role of ROLE_ORDER) {
        const raw = String(values[role] ?? '').trim();
        if (raw === '') continue;
        if (!/^\d+$/.test(raw)) return { ok: false, error: `„${raw}“ ist keine gültige Anzahl für ${ROLES[role].label}.` };
        const n = Number(raw);
        if (n > 0) perGroup[role] = n;
        sum += n;
    }
    if (sum > GROUP_SIZE) {
        return { ok: false, error: `Eine Gruppe hat nur ${GROUP_SIZE} Plätze – du hast ${sum} vergeben.` };
    }
    return { ok: true, setup: normalizeSetup(perGroup) };
}

function presetById(id) {
    return SETUP_PRESETS.find(p => p.id === id) || null;
}

function groupCount(ev) {
    const max = ev.maxMembers || (EVENT_TYPES[ev.eventType] || EVENT_TYPES.group).maxMembers;
    return Math.max(1, Math.ceil(max / GROUP_SIZE));
}

/** z.B. "1 Tank · 1 Heiler · 3 frei" */
function setupText(perGroup) {
    const setup = normalizeSetup(perGroup);
    if (!setup) return 'ohne Rollenvorgabe';
    const parts = ROLE_ORDER.filter(r => setup[r]).map(r => `${setup[r]} ${ROLES[r].label}`);
    const used = Object.values(setup).reduce((a, b) => a + b, 0);
    if (used < GROUP_SIZE) parts.push(`${GROUP_SIZE - used} frei`);
    return parts.join(' · ');
}

/** Beschreibung für Embed/Wizard, z.B. "2 Gruppen à 1 Tank · 1 Heiler · 3 frei" */
function setupSummary(ev) {
    const setup = normalizeSetup(ev.roleSetup);
    if (!setup) return 'Ohne Rollenvorgabe';
    const groups = groupCount(ev);
    return groups > 1 ? `${groups} Gruppen à ${setupText(setup)}` : setupText(setup);
}

function sortedSignups(ev) {
    return Array.from(ev.signups.entries())
        .sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
}

/**
 * Verteilt die Anmeldungen (nach Anmeldezeit) auf die Gruppen.
 * Mit Rollenvorgabe: zuerst passende Rollen-Plätze, dann freie Plätze (in die Gruppe mit den wenigsten Mitgliedern),
 * sonst Reserve. Ohne Vorgabe: die ersten max Anmeldungen sind dabei.
 *
 * @returns {{ main, reserve, max, groups: Array<{members, open}> | null }}
 *   groups ist null, wenn es keine Rollenvorgabe gibt. open = { tank, heal, support, dd, free } (offene Plätze)
 */
function assignRoster(ev) {
    const max = ev.maxMembers || (EVENT_TYPES[ev.eventType] || EVENT_TYPES.group).maxMembers;
    const sorted = sortedSignups(ev);
    const setup = normalizeSetup(ev.roleSetup);

    if (!setup) {
        return { main: sorted.slice(0, max), reserve: sorted.slice(max), max, groups: null };
    }

    const count = groupCount(ev);
    const used = Object.values(setup).reduce((a, b) => a + b, 0);
    const groups = [];
    for (let i = 0; i < count; i++) {
        const open = { free: GROUP_SIZE - used };
        for (const role of ROLE_ORDER) open[role] = setup[role] || 0;
        groups.push({ members: [], open });
    }

    const main = [];
    const reserve = [];
    for (const entry of sorted) {
        const role = signupRole(entry[1]);
        let target = groups.find(g => g.open[role] > 0);
        if (target) {
            target.open[role]--;
        } else {
            const withFree = groups.filter(g => g.open.free > 0);
            if (withFree.length > 0) {
                target = withFree.reduce((best, g) => (g.members.length < best.members.length ? g : best));
                target.open.free--;
            }
        }
        if (target) {
            target.members.push(entry);
            main.push(entry);
        } else {
            reserve.push(entry);
        }
    }

    // Innerhalb der Gruppe nach Rolle sortieren (Tank, Heiler, Support, DD), dann nach Anmeldezeit
    for (const g of groups) {
        g.members.sort((a, b) => ROLE_ORDER.indexOf(signupRole(a[1])) - ROLE_ORDER.indexOf(signupRole(b[1]))
            || (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
    }

    return { main, reserve, max, groups };
}

/** Noch offene Rollen-Plätze über alle Gruppen, z.B. { tank: 1, heal: 2 } */
function openRoleSlots(groups) {
    const out = {};
    for (const g of groups || []) {
        for (const role of ROLE_ORDER) {
            if (g.open[role] > 0) out[role] = (out[role] || 0) + g.open[role];
        }
    }
    return out;
}

module.exports = {
    ROLE_ORDER,
    signupRole,
    normalizeSetup,
    parseCustomSetup,
    presetById,
    groupCount,
    setupText,
    setupSummary,
    sortedSignups,
    assignRoster,
    openRoleSlots
};
