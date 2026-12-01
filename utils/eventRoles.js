// utils/eventRoles.js
// Core logic for event-bound ping roles. A scheduled event can be bound to a Discord
// role that /session start pings and the event's Interested subscribers carry.
// Binding is per event id; several events can share a role (a recurring event, or
// same-title one-offs), and a role is reused by name.
//
// A title ending in [CODE] or (CODE) (2-6 of A-Z0-9) auto-binds to a role named CODE.
// A title without one gets the #hosting prompt; the code given there also appends
// " [CODE]" to the title so future occurrences auto-bind.

const { EmbedBuilder } = require('discord.js');
const storage = require('../database/storage');
const { sendLog } = require('../logging/logHelper');
const loggingConfig = require('../config/logging.json');

const CODE_IN_TITLE = /[[(]([A-Za-z0-9]{2,6})[)\]]\s*$/;
const CODE_VALID = /^[A-Z0-9]{2,6}$/;
// Codes that render as a mention everyone reads as a mass ping. EVERYONE also fails the
// 2-6 length rule, but block both explicitly so the intent is clear.
const RESERVED_CODES = new Set(['HERE', 'EVERYONE']);
const BACKFILL_THROTTLE_MS = 250;
const EVENT_NAME_MAX = 100;

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Trailing [CODE] or (CODE) in a title, uppercased, or null.
function parseTitleCode(name) {
    const m = (name || '').match(CODE_IN_TITLE);
    if (!m) return null;
    const code = m[1].toUpperCase();
    return isValidCode(code) ? code : null; // a reserved token (e.g. [HERE]) is not a code
}

function isValidCode(code) {
    const c = (code || '').toUpperCase();
    return CODE_VALID.test(c) && !RESERVED_CODES.has(c);
}

// The role for a code: reuse a bound role of that name (case-insensitive) if it still
// exists, otherwise create a mentionable one.
async function resolveOrCreateRole(guild, code) {
    const existing = storage.getEventRoleByName(code);
    if (existing) {
        const role = guild.roles.cache.get(existing.roleId);
        if (role) return role;
    }
    // No event-bound role of this name. If a guild role already has it (ADMIN, HOST, any
    // real role), refuse rather than hijack or duplicate it: the caller picks another code.
    if (guild.roles.cache.find(r => r.name.toLowerCase() === code.toLowerCase())) return null;
    return guild.roles.create({ name: code, mentionable: true, reason: `Event ping role ${code}` });
}

// Add the role to the event's Interested subscribers. Throttled so a 50-plus backfill
// does not hammer the API; returns { added, failed }.
async function backfillRole(guild, event, role) {
    let added = 0, failed = 0, after;
    try {
        // Page through subscribers 100 at a time; a growing event can exceed one page.
        while (true) {
            const batch = await event.fetchSubscribers({ limit: 100, withMember: true, after });
            if (!batch.size) break;
            for (const sub of batch.values()) {
                const member = sub.member ?? await guild.members.fetch(sub.user.id).catch(() => null);
                if (!member) { failed++; continue; }
                try { await member.roles.add(role, 'Event ping role backfill'); added++; }
                catch { failed++; }
                await sleep(BACKFILL_THROTTLE_MS);
            }
            if (batch.size < 100) break;
            after = batch.lastKey();
        }
    } catch (err) {
        console.error('[eventRoles] backfill', event.id, err.message);
    }
    console.log(`[eventRoles] backfill ${role.name}: added ${added}, failed ${failed}`);
    return { added, failed };
}

async function addMemberRole(guild, userId, roleId) {
    const member = await guild.members.fetch(userId).catch(() => null);
    if (member) await member.roles.add(roleId, 'Event ping role')
        .catch(err => console.error('[eventRoles] add', userId, err.message));
}

async function removeMemberRole(guild, userId, roleId) {
    const member = await guild.members.fetch(userId).catch(() => null);
    if (member) await member.roles.remove(roleId, 'Event ping role')
        .catch(err => console.error('[eventRoles] remove', userId, err.message));
}

// Append " [CODE]" to an event's title unless it already ends with a code or would
// exceed Discord's 100-character limit. Returns what happened.
async function renameEventWithCode(event, code) {
    if (parseTitleCode(event.name)) return { renamed: false, reason: 'already coded' };
    const newName = `${event.name} [${code}]`;
    if (newName.length > EVENT_NAME_MAX) return { renamed: false, reason: 'name too long' };
    const oldName = event.name;
    try {
        await event.edit({ name: newName });
        return { renamed: true, oldName, newName };
    } catch (err) {
        console.error('[eventRoles] rename', event.id, err.message);
        return { renamed: false, reason: 'edit failed' };
    }
}

// Audit the title rename: old name, new name, who set the code.
function logRename(client, actor, oldName, newName) {
    const embed = new EmbedBuilder()
        .setTitle('Event code set')
        .setColor(0x5865F2)
        .addFields(
            { name: 'From', value: String(oldName).slice(0, 1024) },
            { name: 'To',   value: String(newName).slice(0, 1024) },
            { name: 'By',   value: `<@${actor.id}> (${actor.tag})` },
        )
        .setTimestamp();
    sendLog(client, loggingConfig.logChannel, embed);
}

// Delete an event ping role when nothing else needs it. A role is removed only if it is
// tracked in event_roles (one of the bot's own event roles, never a hand-made role) and
// no other event that still exists (its id is in liveEventIds) is bound to it. The event
// being rebound or removed is passed as excludeEventId so its own binding does not keep
// the role alive; call this while that binding still exists, so the role is still proven
// to be a tracked event role. If liveEventIds is null the live set could not be fetched,
// so nothing is deleted. Returns true only when the role was actually deleted.
async function deleteRoleIfUnused(guild, roleId, { excludeEventId, liveEventIds }) {
    if (!roleId || !liveEventIds) return false;
    const bound = storage.allEventRoleBindings().filter(b => b.role_id === roleId);
    if (!bound.length) return false; // not a tracked event role: never delete
    if (bound.some(b => b.event_id !== excludeEventId && liveEventIds.has(b.event_id))) return false;
    const role = guild.roles.cache.get(roleId);
    if (!role) return false; // already gone by hand
    try {
        await role.delete('Event ping role no longer used by any event');
        return true;
    } catch (err) {
        console.error('[eventRoles] role delete', roleId, err.message);
        return false;
    }
}

// Log an event role change: the event, the old role name, the new role, and whether the
// old role was deleted (unused) or kept (another event still uses it).
function logRoleRebind(client, event, fromRoleName, toRole, oldRoleDeleted) {
    const embed = new EmbedBuilder()
        .setTitle('Event role changed')
        .setColor(0x5865F2)
        .addFields(
            { name: 'Event', value: String(event.name || event.id).slice(0, 1024) },
            { name: 'From',  value: fromRoleName ? String(fromRoleName).slice(0, 1024) : '(none)' },
            { name: 'To',    value: String(toRole.name).slice(0, 1024) },
            { name: 'Old role', value: oldRoleDeleted ? 'deleted (unused)' : 'kept (still in use)' },
        )
        .setTimestamp();
    sendLog(client, loggingConfig.logChannel, embed);
}

// Log an event role removal: the role name and why it was removed.
function logRoleDeleted(client, roleName, context) {
    const embed = new EmbedBuilder()
        .setTitle('Event role removed')
        .setColor(0xED4245)
        .addFields(
            { name: 'Role',   value: roleName ? String(roleName).slice(0, 1024) : '(unknown)' },
            { name: 'Reason', value: String(context || 'no longer used').slice(0, 1024) },
        )
        .setTimestamp();
    sendLog(client, loggingConfig.logChannel, embed);
}

module.exports = {
    parseTitleCode, isValidCode, resolveOrCreateRole, backfillRole,
    addMemberRole, removeMemberRole, renameEventWithCode, logRename,
    deleteRoleIfUnused, logRoleRebind, logRoleDeleted,
};
