// events/eventRoleSync.js
// Keeps event ping roles in step with scheduled events: binds coded events or prompts
// #hosting for tokenless ones, rebinds when a code changes, and frees a role once no
// live event uses it.

const {
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, GuildScheduledEventStatus,
} = require('discord.js');
const storage = require('../database/storage');
const { HOSTING_CHANNEL_ID } = require('../config');
const {
    parseTitleCode, resolveOrCreateRole, backfillRole, addMemberRole, removeMemberRole,
    deleteRoleIfUnused, logRoleRebind, logRoleDeleted,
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

// Ids of the guild's live events, or null when the fetch fails so callers skip deletion
// rather than drop a role a sibling event still needs.
async function liveEventIdSet(guild) {
    const events = await guild.scheduledEvents.fetch().catch(() => null);
    return events ? new Set([...events.keys()]) : null;
}

// Move a bound event to its new code's role, then free the old role if unused. The old
// role is freed before the binding moves, so it is still known as a tracked event role;
// the move is synchronous, so the event is never seen pointing at a deleted role.
async function rebindEvent(guild, event, code, binding, liveEventIds) {
    const newRole = await resolveOrCreateRole(guild, code);
    if (!newRole) {
        console.warn(`[eventRoleSync] rebind code ${code} clashes with a non-event role; left ${event.id} on ${binding.roleName}`);
        return;
    }
    const deleted = await deleteRoleIfUnused(guild, binding.roleId, { excludeEventId: event.id, liveEventIds });
    storage.bindEventRole(event.id, newRole.id, newRole.name);
    await backfillRole(guild, event, newRole);
    logRoleRebind(guild.client, event, binding.roleName, newRole, deleted);
}

// Free a gone event's role if no live event still uses it, then drop its binding. The
// binding is dropped even when the delete fails, keeping the table consistent.
async function removeEventRole(guild, eventId, liveEventIds, context) {
    const binding = storage.getEventRole(eventId);
    if (!binding) return;
    let deleted = false;
    if (binding.roleId) {
        deleted = await deleteRoleIfUnused(guild, binding.roleId, { excludeEventId: eventId, liveEventIds });
    }
    storage.deleteEventRole(eventId);
    if (deleted) logRoleDeleted(guild.client, binding.roleName, context);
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
    if (!guild) return;

    // A completed or canceled non-recurring event releases its role; a recurring one is
    // left for Discord to roll over. Keyed on the binding so a renamed event still releases.
    if ((event.status === GuildScheduledEventStatus.Completed
        || event.status === GuildScheduledEventStatus.Canceled) && !event.recurrenceRule) {
        if (!storage.getEventRole(event.id)) return;
        const liveEventIds = await liveEventIdSet(guild);
        const why = event.status === GuildScheduledEventStatus.Canceled ? 'canceled' : 'completed';
        await removeEventRole(guild, event.id, liveEventIds, `event "${event.name ?? event.id}" ${why}`);
        return;
    }

    // Binding and rebinding apply only to ops-titled events.
    if (!isOpsEvent(event.name)) return;

    const code = parseTitleCode(event.name);
    const binding = storage.getEventRole(event.id);

    if (!code) return;                                        // tag removed: keep any binding
    if (!binding) { await autoBind(guild, event, code); return; }
    if (!binding.roleId) return;                              // deliberate "no role" stays
    if (binding.roleName && binding.roleName.toLowerCase() === code.toLowerCase()) return;

    const liveEventIds = await liveEventIdSet(guild);
    await rebindEvent(guild, event, code, binding, liveEventIds);
}

async function onEventDelete(event) {
    const guild = event.guild;
    if (!guild || !storage.getEventRole(event.id)) return; // only our tracked events
    const liveEventIds = await liveEventIdSet(guild);
    await removeEventRole(guild, event.id, liveEventIds, `event "${event.name ?? event.id}" was deleted`);
}

module.exports = (client) => {
    client.on('guildScheduledEventCreate', event =>
        onEventCreate(event).catch(err => console.error('[eventRoleSync] create', err.message)));

    client.on('guildScheduledEventUpdate', (_old, event) =>
        onEventUpdate(event).catch(err => console.error('[eventRoleSync] update', err.message)));

    client.on('guildScheduledEventDelete', event =>
        onEventDelete(event).catch(err => console.error('[eventRoleSync] delete', err.message)));

    client.on('guildScheduledEventUserAdd', (event, user) => {
        const binding = storage.getEventRole(event.id);
        if (binding && binding.roleId && event.guild) addMemberRole(event.guild, user.id, binding.roleId);
    });

    client.on('guildScheduledEventUserRemove', (event, user) => {
        const binding = storage.getEventRole(event.id);
        if (binding && binding.roleId && event.guild) removeMemberRole(event.guild, user.id, binding.roleId);
    });

    // Startup: bind coded events, prompt once per tokenless unbound title, then clear
    // bindings whose events are gone and free their roles. Single-guild.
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

                const liveEventIds = new Set(events.map(e => e.id));
                for (const b of storage.allEventRoleBindings()) {
                    if (liveEventIds.has(b.event_id)) continue;
                    await removeEventRole(guild, b.event_id, liveEventIds,
                        'its event no longer exists (removed while the bot was offline)');
                }
            } catch (err) {
                console.error('[eventRoleSync] startup', guild.id, err.message);
            }
        }
    });
};
