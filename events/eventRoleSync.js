// events/eventRoleSync.js
// Keeps event ping roles in sync with scheduled events: auto-binds a coded event or
// prompts #hosting for a tokenless one, backfills Interested subscribers on first bind,
// and adds or removes the role live as people subscribe or unsubscribe. A rename that
// adds a [CODE] binds without a restart, and a rename that CHANGES the code rebinds to
// the new role and frees the old one if no other live event uses it.
//
// When an event goes away the role is released: a deleted event, or a non-recurring one
// going Completed or Canceled, unbinds and (if no other scheduled or active event shares
// the role) deletes it. Recurring events are left alone; Discord rolls them to the next
// date on the same id. Only roles tracked in event_roles are ever deleted, so a hand-made
// role is never touched, and a failed delete is logged but still leaves the table clean.
//
// On startup it binds coded events it has not seen, prompts once per tokenless unbound
// title (a title already answered or asked about is skipped), and clears bindings whose
// events no longer exist, freeing their roles under the same unused check.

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

// The ids of the guild's scheduled and active events, or null if the fetch failed. A
// null set means "cannot tell what still exists", so callers skip role deletion rather
// than risk removing a role a sibling event still needs.
async function liveEventIdSet(guild) {
    const events = await guild.scheduledEvents.fetch().catch(() => null);
    return events ? new Set([...events.keys()]) : null;
}

// A bound event whose title code changed: move it to the new code's role (same resolve
// and clash rules as autoBind), then free the old role if no other live event uses it.
// The old role is checked and freed BEFORE the binding moves, so it is still proven to
// be a tracked event role; the move itself is synchronous, so the event is never seen
// pointing at a deleted role. A clash leaves the existing binding untouched.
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

// An event that is gone (deleted, ended, or canceled): free its role if no other live
// event uses it, then drop its binding. The role is freed before the unbind so it is
// still proven to be a tracked event role. The binding is dropped either way, so a
// failed delete (logged inside the helper) still leaves the table consistent.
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

    // Event ending: a non-recurring event going Completed or Canceled releases its role.
    // A recurring event is left alone; Discord rolls it to its next date, same id and role.
    // Keyed on the binding, not the title, so a tracked event still releases its role even
    // if its name was changed to no longer read as an ops event.
    if ((event.status === GuildScheduledEventStatus.Completed
        || event.status === GuildScheduledEventStatus.Canceled) && !event.recurrenceRule) {
        if (!storage.getEventRole(event.id)) return;
        const liveEventIds = await liveEventIdSet(guild);
        const why = event.status === GuildScheduledEventStatus.Canceled ? 'canceled' : 'completed';
        await removeEventRole(guild, event.id, liveEventIds, `event "${event.name ?? event.id}" ${why}`);
        return;
    }

    // Binding and rebinding only apply to events whose title reads as an ops event.
    if (!isOpsEvent(event.name)) return;

    const code = parseTitleCode(event.name);
    const binding = storage.getEventRole(event.id);

    // No code now (tag removed, or never had one): keep any existing binding as-is.
    if (!code) return;
    // Newly coded and unbound: bind it, same as a create.
    if (!binding) { await autoBind(guild, event, code); return; }
    // A deliberate "No role" tombstone stays as chosen; a bound role whose name already
    // matches the code needs nothing.
    if (!binding.roleId) return;
    if (binding.roleName && binding.roleName.toLowerCase() === code.toLowerCase()) return;

    // The code changed on a bound event (host fixed a typo): rebind to the new role.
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

    // A rename that adds or changes a [CODE] rebinds without a restart; a completed or
    // canceled non-recurring event releases its role.
    client.on('guildScheduledEventUpdate', (_old, event) =>
        onEventUpdate(event).catch(err => console.error('[eventRoleSync] update', err.message)));

    // A deleted event releases its role (if no other live event shares it).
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

    // Startup: bind coded events not yet seen; prompt once per tokenless unbound title,
    // skipping any title already answered or previously asked about; then clear bindings
    // whose events no longer exist (deleted while offline) and free their roles. The bot
    // is single-guild, so every binding belongs to the guild whose events we fetched.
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
