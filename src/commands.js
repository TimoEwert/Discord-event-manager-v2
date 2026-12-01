// ==========================================
// Slash Commands
// ==========================================
const { SlashCommandBuilder, InteractionContextType, PermissionFlagsBits } = require('discord.js');

const commands = [
    new SlashCommandBuilder()
        .setName('event-create')
        .setDescription('Startet die schrittweise Event-Erstellung (Gruppe oder Raid) per Direktnachricht.')
        .setContexts(InteractionContextType.Guild),
    new SlashCommandBuilder()
        .setName('dashboard')
        .setDescription('Postet (oder ersetzt) das Live-Event-Dashboard in diesem Kanal.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .setContexts(InteractionContextType.Guild),
    new SlashCommandBuilder()
        .setName('events')
        .setDescription('Zeigt dir alle geplanten Gruppen und Raids dieses Servers.')
        .setContexts(InteractionContextType.Guild),
    new SlashCommandBuilder()
        .setName('meine-events')
        .setDescription('Zeigt dir, wo du angemeldet bist (Aufstellung oder Reserve).')
        .setContexts(InteractionContextType.Guild)
];

module.exports = commands;
