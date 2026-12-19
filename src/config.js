// ==========================================
// Zentrale Konfiguration (per Umgebungsvariablen überschreibbar)
// ==========================================

function intFromEnv(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const VERSION = '9.3';
const TIMEZONE = 'Europe/Berlin';

// Löschzeit in Minuten nach dem Event-Start
const AUTO_DELETE_DELAY_MINUTES = intFromEnv('AUTO_DELETE_DELAY_MINUTES', 30);

// Erinnerung per DM X Minuten vor dem Start (0 = aus)
const REMINDER_MINUTES = intFromEnv('REMINDER_MINUTES', 15);

// Abgebrochene DM-Wizards werden nach dieser Zeit verworfen
const WIZARD_TIMEOUT_MINUTES = intFromEnv('WIZARD_TIMEOUT_MINUTES', 30);

// Bilder liegen im GitHub-Repo; bei einem Fork kann die Basis-URL umgestellt werden
const IMAGE_BASE_URL = (process.env.IMAGE_BASE_URL
    || 'https://raw.githubusercontent.com/TimoEwert/Discord-event-manager-v2/main/images').replace(/\/+$/, '');

const img = (file) => `${IMAGE_BASE_URL}/${file}`;

const EVENT_TYPES = {
    group: { label: 'Gruppe', icon: '👥', maxMembers: 5, color: 0x0099FF },
    raid: { label: 'Raid', icon: '⚔️', maxMembers: 10, color: 0xE74C3C }
};

// Vordefinierte Auswahl für GRUPPE (max. 5 Member)
const PREDEFINED_GROUP_TITLES = [
    { label: 'Kraohöhle (Erkundung)', value: 'Kraohöhle Erkundung', description: 'Dungeon Erkundung', emoji: '🗺️', bgImage: img('Kraohoehle.jpg') },
    { label: 'Kraohöhle (Eroberung)', value: 'Kraohöhle Eroberung', description: 'Dungeon Eroberung', emoji: '⚔️', bgImage: img('Kraohoehle.jpg') },
    { label: 'Draupnir (Erkundung)', value: 'Draupnir Erkundung', description: 'Dungeon Erkundung', emoji: '🗺️', bgImage: img('Draupnir.jpg') },
    { label: 'Draupnir (Eroberung)', value: 'Draupnir Eroberung', description: 'Dungeon Eroberung', emoji: '⚔️', bgImage: img('Draupnir.jpg') },
    { label: 'Uruguguschlucht (Erkundung)', value: 'Uruguguschlucht Erkundung', description: 'Dungeon Erkundung', emoji: '🗺️', bgImage: img('Uruguguschlucht.jpg') },
    { label: 'Uruguguschlucht (Eroberung)', value: 'Uruguguschlucht Eroberung', description: 'Dungeon Eroberung', emoji: '⚔️', bgImage: img('Uruguguschlucht.jpg') },
    { label: 'Vakrons Luftinsel (Erkundung)', value: 'Vakrons Luftinsel Erkundung', description: 'Dungeon Erkundung', emoji: '🗺️', bgImage: img('Vakrons_Luftinsel.jpg') },
    { label: 'Vakrons Luftinsel (Eroberung)', value: 'Vakrons Luftinsel Eroberung', description: 'Dungeon Eroberung', emoji: '⚔️', bgImage: img('Vakrons_Luftinsel.jpg') },
    { label: 'Feuertempel (Erkundung)', value: 'Feuertempel Erkundung', description: 'Dungeon Erkundung', emoji: '🗺️', bgImage: img('Feuertempel.jpg') },
    { label: 'Feuertempel (Eroberung)', value: 'Feuertempel Eroberung', description: 'Dungeon Eroberung', emoji: '⚔️', bgImage: img('Feuertempel.jpg') },
    { label: 'Grimmhornhöhle (Erkundung)', value: 'Grimmhornhöhle Erkundung', description: 'Dungeon Erkundung', emoji: '🗺️', bgImage: img('Grimmhornhoehle.jpg') },
    { label: 'Grimmhornhöhle (Eroberung)', value: 'Grimmhornhöhle Eroberung', description: 'Dungeon Eroberung', emoji: '⚔️', bgImage: img('Grimmhornhoehle.jpg') },
    { label: 'Versunkener Lebenstempel (Erkundung)', value: 'Versunkener Lebenstempel Erkundung', description: 'Dungeon Erkundung', emoji: '🗺️', bgImage: img('Versunkener_Lebenstempel.jpg') },
    { label: 'Versunkener Lebenstempel (Eroberung)', value: 'Versunkener Lebenstempel Eroberung', description: 'Dungeon Eroberung', emoji: '⚔️', bgImage: img('Versunkener_Lebenstempel.jpg') },
    { label: 'Wiege des Nichts (Erkundung)', value: 'Wiege des Nichts Erkundung', description: 'Dungeon Erkundung', emoji: '🗺️', bgImage: img('Wiege_des_Nichts.jpg') },
    { label: 'Wiege des Nichts (Eroberung)', value: 'Wiege des Nichts Eroberung', description: 'Dungeon Eroberung', emoji: '⚔️', bgImage: img('Wiege_des_Nichts.jpg') },
    { label: 'Abyss Raid', value: 'Abyss Raid', description: 'Abyss (Gruppe)', emoji: '🔥', bgImage: img('Abys.jpg') },
    { label: 'Transzendenz', value: 'Transzendenz', description: 'Transzendenz', emoji: '✨', bgImage: img('Transzendenz.jpg') },
    { label: 'Arena', value: 'Arena', description: 'Arena', emoji: '🛡️', bgImage: img('Arena.jpg') },
    { label: 'Farming', value: 'Farming', description: 'Farming', emoji: '🌾', bgImage: null },
    { label: 'Eigener Titel', value: 'CUSTOM_TITLE', description: 'Gib einen eigenen Gruppen-Namen ein', emoji: '✏️', bgImage: null }
];

// Vordefinierte Auswahl für RAID (max. 10 Member)
const PREDEFINED_RAID_TITLES = [
    { label: 'Ludra', value: 'Ludra', description: '10 Spieler Raid', emoji: '🐉', bgImage: img('ludra.jpg') },
    { label: 'Läuterungsstätte der Korrosion', value: 'Läuterungsstätte der Korrosion', description: '10 Spieler Raid', emoji: '🔥', bgImage: img('ldk.jpg') },
    // Hinweis: images/raid.jpg existiert nicht im Repo – daher vorerst kein Bild (sonst kaputtes Embed-Bild)
    { label: 'Sonstiger 10 Spieler Raid', value: 'Sonstiger 10 Spieler Raid', description: 'Allgemeiner 10 Spieler Raid', emoji: '⚔️', bgImage: null },
    { label: 'Eigener Raid-Titel', value: 'CUSTOM_TITLE', description: 'Gib einen eigenen Raid-Namen ein', emoji: '✏️', bgImage: null }
];

// Rollen für die Zusammensetzungs-Übersicht
const ROLES = {
    tank: { label: 'Tank', icon: '🛡️' },
    heal: { label: 'Heiler', icon: '❤️' },
    support: { label: 'Support', icon: '⚜️' },
    dd: { label: 'DD', icon: '⚔️' }
};

// Klassen (value bleibt kompatibel zu bestehenden Anmeldungen in der DB)
const CLASSES = [
    { name: 'Magier', emoji: '🔥', role: 'dd' },
    { name: 'Templer', emoji: '🛡️', role: 'tank' },
    { name: 'Gladiator', emoji: '⚔️', role: 'dd' },
    { name: 'Assasine', label: 'Assassine', emoji: '🗡️', role: 'dd' },
    { name: 'Waldläufer', emoji: '🏹', role: 'dd' },
    { name: 'Beschwörer', emoji: '👻', role: 'dd' },
    { name: 'Brawler', emoji: '👊', role: 'dd' },
    { name: 'Kleriker', emoji: '❤️', role: 'heal' },
    // Kantor ist eigentlich Support, kann aber auch als Heiler oder DD mitlaufen -> Rolle bei der Anmeldung wählbar
    { name: 'Kantor', emoji: '⚜️', role: 'support', altRoles: ['heal', 'dd'] }
];

// Plätze pro Gruppe. Ein Raid besteht aus mehreren Gruppen (10 Spieler = 2 Gruppen à 5).
const GROUP_SIZE = 5;

// Aufstellungs-Vorlagen beim Erstellen (Plätze je Gruppe; nicht vergebene Plätze sind frei für jede Rolle).
// perGroup: null = keine Rollenvorgabe (alle Plätze frei, nur Gesamtzahl zählt).
const SETUP_PRESETS = [
    { id: 'standard', label: 'Standard', emoji: '🛡️', perGroup: { tank: 1, heal: 1 } },
    { id: 'support', label: 'Mit Support', emoji: '⚜️', perGroup: { tank: 1, heal: 1, support: 1 } },
    { id: 'free', label: 'Ohne Vorgabe', emoji: '🎲', perGroup: null }
];

function findClass(name) {
    return CLASSES.find(c => c.name === name || c.label === name) || null;
}

module.exports = {
    VERSION,
    TIMEZONE,
    AUTO_DELETE_DELAY_MINUTES,
    REMINDER_MINUTES,
    WIZARD_TIMEOUT_MINUTES,
    IMAGE_BASE_URL,
    EVENT_TYPES,
    PREDEFINED_GROUP_TITLES,
    PREDEFINED_RAID_TITLES,
    ROLES,
    CLASSES,
    GROUP_SIZE,
    SETUP_PRESETS,
    findClass
};
