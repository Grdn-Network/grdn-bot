// events/eventRoleSync.js
// Keeps event ping roles in sync with scheduled events: auto-binds a coded event or
// prompts #hosting for a tokenless one, backfills Interested subscribers on first bind,
// and adds or removes the role live as people subscribe or unsubscribe. A rename that
// adds a [CODE] binds without a restart. On startup it binds coded events it has not
// seen and prompts once per tokenless unbound title; a title it has already answered or
// asked about (storage.isTitlePrompted) is not asked again.

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const storage = require('../database/storage');
const { HOSTING_CHANNEL_ID } = require('../config');
const {
    parseTitleCode, resolveOrCreateRole, backfillRole, addMemberRole, removeMemberRole,
} = require('../utils/eventRoles');
const { isOpsEvent } = require('../utils/opsEvent');

async function autoBind(guild, event, code) {
    const role = await resolveOrCreateRole(guild, code);
    if (!role) {
        console.warn(`[eventRoleSync] code ${code} clashes with a non-event role; skipped ${event.id}`);
        return null;
    }
    storage.bindEventRole(event.id, role.id, role.name);
    await backfillRole(guild, event, role);
    return role;
}

async function postPrompt(guild, event) {
    const channel = guild.channels.cache.get(HOSTING_CHANNEL_ID);
    if (!channel) return;
    storage.markTitlePrompted(event.name);
    const creator = event.creatorId ? `<@${event.creatorId}>` : 'A host';
    const embed = new EmbedBuilder()
        .setTitle('Set up a ping role for this event')
        .setColor(0x5865F2)
        .setDescription(
            `${creator} just created **${event.name}**.\n` +
            'Give it a short code (2 to 6 letters or numbers) and the bot will make a ping role, ' +
            'add everyone Interested, and tag it when an op for this event starts.'
        )
        .setTimestamp();
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`eventrole:setup:${event.id}`).setLabel('Set up ping role').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`eventrole:norole:${event.id}`).setLabel('No role').setStyle(ButtonStyle.Secondary)
    );
    await channel.send({
        content: creator,
        embeds: [embed],
        components: [row],
        allowedMentions: { users: event.creatorId ? [event.creatorId] : [] },
    }).catch(err => console.error('[eventRoleSync] prompt', event.id, err.message));
}

// A title is handled if it was already asked about, or a same-title event is bound.
function titleHandled(event, allEvents) {
    if (storage.isTitlePrompted(event.name)) return true;
    return allEvents.some(e => e.name === event.name && storage.getEventRole(e.id));
}

async function onEventCreate(event) {
    const guild = event.guild;
    if (!guild || !isOpsEvent(event.name)) return;
    const code = parseTitleCode(event.name);
    if (code) {
        await autoBind(guild, event, code).catch(err => console.error('[eventRoleSync] autoBind', event.id, err.message));
        return;
    }
    // Tokenless: one prompt per title, never for a title already answered or asked about.
    if (storage.getEventRole(event.id) || storage.isTitlePrompted(event.name)) return;
    await postPrompt(guild, event);
}

async function onEventUpdate(event) {
    const guild = event.guild;
    if (!guild || !isOpsEvent(event.name)) return;
    const code = parseTitleCode(event.name);
    if (code && !storage.getEventRole(event.id)) {
        await autoBind(guild, event, code).catch(err => console.error('[eventRoleSync] update', event.id, err.message));
    }
}

module.exports = (client) => {
    client.on('guildScheduledEventCreate', event =>
        onEventCreate(event).catch(err => console.error('[eventRoleSync] create', err.message)));

    // A rename that adds a [CODE] binds without waiting for a restart.
    client.on('guildScheduledEventUpdate', (_old, event) =>
        onEventUpdate(event).catch(err => console.error('[eventRoleSync] update', err.message)));

    client.on('guildScheduledEventUserAdd', (event, user) => {
        const binding = storage.getEventRole(event.id);
        if (binding && binding.roleId && event.guild) addMemberRole(event.guild, user.id, binding.roleId);
    });

    client.on('guildScheduledEventUserRemove', (event, user) => {
        const binding = storage.getEventRole(event.id);
        if (binding && binding.roleId && event.guild) removeMemberRole(event.guild, user.id, binding.roleId);
    });

    // Startup: bind coded events not yet seen; prompt once per tokenless unbound title,
    // skipping any title already answered or previously asked about.
    client.once('ready', async () => {
        for (const [, guild] of client.guilds.cache) {
            try {
                const events = [...(await guild.scheduledEvents.fetch()).values()];
                for (const event of events) {
                    if (!isOpsEvent(event.name)) continue;
                    const code = parseTitleCode(event.name);
                    if (code) {
                        if (!storage.getEventRole(event.id)) await autoBind(guild, event, code);
                        continue;
                    }
                    if (titleHandled(event, events)) continue;
                    await postPrompt(guild, event);
                }
            } catch (err) {
                console.error('[eventRoleSync] startup', guild.id, err.message);
            }
        }
    });
};
