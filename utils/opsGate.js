// utils/opsGate.js
// Opens and closes the ops channels with the session. /session start opens them,
// end and the stale auto-close close them, and startup re-applies the right state
// from whether a session is active, so a crash cannot leave them open.
//
// Scope: #ops-chat plus the voice channels under the ops category. Crew VCs exist
// only during an open op and /crewvc refuses while closed, so there are none to gate
// when closed; only the persistent channels are touched.
//
// Closing records, per channel, the pre-close state (allow / deny / neutral) of each
// gated permission on every overwrite it will touch: @everyone, any non-staff role
// that already allows a gated permission (a role allow beats the @everyone deny, so
// it has to be denied too), the staff roles and the bot. That snapshot is persisted,
// so a restart mid-op can still restore. Closing then denies the gated bits on
// @everyone and the allowers and grants them to staff and the bot. Opening restores
// each recorded bit to its prior state, touching only those bits, so a channel's own
// setup (for example a members-only view that protects the newcomer boundary, or an
// overwrite added by hand while closed) is preserved. The snapshot's presence is the
// "closed" flag, which makes close and open idempotent across restarts.
//
// Closing also posts a short notice in #ops-chat and opening deletes it. The notice's
// message id is persisted, so a repeat close or a startup while closed does not post a
// second one, and a notice deleted by hand is reposted. The notice is reconciled on
// every close, outside the gate's own early-return, so it tracks reality even when the
// permission state is already applied. A failed post or delete is logged and never
// blocks or undoes the gate change.
//
// Editing channel overwrites needs Manage Roles (the "Manage Permissions" right),
// not just Manage Channels.

const { ChannelType } = require('discord.js');
const storage = require('../database/storage');
const {
    OPS_CHAT_CHANNEL_ID, OPS_CATEGORY_ID, OPS_CLOSED_MODE,
    ADMIN_ROLE, DVMP_COMMAND_ROLE, HOST_ROLE,
} = require('../config');

const STAFF_ROLES = [ADMIN_ROLE, DVMP_COMMAND_ROLE, HOST_ROLE];
const STATE_TO_VALUE = { allow: true, deny: false, neutral: null };

// Posted in #ops-chat on close, deleted on open. No emoji, no mentions.
const LOCK_NOTICE =
    'Valley Comms are offline while no operation is running.\n' +
    'These channels are kept clear for live ops.';

// Permission keys gated per channel type. 'hide' also pulls view.
function gatedKeys(channel, hide) {
    const keys = channel.type === ChannelType.GuildVoice
        ? ['Connect', 'SendMessages']
        : ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads'];
    if (hide) keys.push('ViewChannel');
    return keys;
}

// #ops-chat plus the voice channels under the ops category.
function opsChannels(guild) {
    const out = [];
    const chat = guild.channels.cache.get(OPS_CHAT_CHANNEL_ID);
    if (chat) out.push(chat);
    for (const ch of guild.channels.cache.values()) {
        if (ch.parentId === OPS_CATEGORY_ID && ch.type === ChannelType.GuildVoice) out.push(ch);
    }
    return out;
}

function triState(overwrite, key) {
    if (!overwrite) return 'neutral';
    if (overwrite.allow.has(key)) return 'allow';
    if (overwrite.deny.has(key)) return 'deny';
    return 'neutral';
}

function mapKeys(keys, val) {
    const o = {};
    for (const k of keys) o[k] = val;
    return o;
}

// True when the overwrite belongs to a guild member who holds a staff role, so their
// own channel allow is left untouched by the gate (a member overwrite beats a role
// one, so denying a staff member here would lock them out despite the staff-role allow).
function isStaffMember(guild, userId) {
    const m = guild.members.cache.get(userId);
    return !!m && STAFF_ROLES.some(r => m.roles.cache.has(r));
}

// Prior state of each gated key on every overwrite close will touch: @everyone, any
// non-staff role or member that currently allows a gated key, the staff roles, the bot.
function snapshotChannel(ch, keys, guild, botId) {
    const guildId = guild.id;
    const rec = {};
    const add = (id) => {
        const ow = ch.permissionOverwrites.cache.get(id);
        const perms = {};
        for (const k of keys) perms[k] = triState(ow, k);
        rec[id] = perms;
    };
    add(guildId);
    for (const ow of ch.permissionOverwrites.cache.values()) {
        if (ow.id === guildId || ow.id === botId) continue;
        if (ow.type === 0 && STAFF_ROLES.includes(ow.id)) continue;   // staff role, allowed below
        if (ow.type === 1 && isStaffMember(guild, ow.id)) continue;   // staff member, left alone
        if (keys.some(k => ow.allow.has(k))) add(ow.id);              // non-staff allower (role or member)
    }
    for (const id of STAFF_ROLES) add(id);
    if (botId) add(botId);
    return rec;
}

// Post the #ops-chat lock notice, unless it is already up. The persisted id is the
// truth: if it still resolves to a live message the notice is there (repeat close,
// startup while closed) and nothing is posted; if the stored message is gone (deleted
// by hand) a fresh one is posted. Never throws: a failed post is logged only.
async function postLockNotice(guild) {
    try {
        const channel = guild.channels.cache.get(OPS_CHAT_CHANNEL_ID);
        if (!channel) return;
        const existingId = storage.getOpsLockNoticeId(guild.id);
        if (existingId) {
            const found = await channel.messages.fetch(existingId).catch(() => null);
            if (found) return;
        }
        const msg = await channel.send({ content: LOCK_NOTICE, allowedMentions: { parse: [] } });
        storage.setOpsLockNoticeId(guild.id, msg.id);
    } catch (err) {
        console.error('[opsGate] lock notice post', guild.id, err.message);
    }
}

// Delete the #ops-chat lock notice and forget its id. A delete that fails (already
// gone, or a transient error) is logged; the id is cleared either way so open stays
// idempotent and a stale id never suppresses the next close's notice.
async function removeLockNotice(guild) {
    const existingId = storage.getOpsLockNoticeId(guild.id);
    if (!existingId) return;
    try {
        const channel = guild.channels.cache.get(OPS_CHAT_CHANNEL_ID);
        const msg = channel ? await channel.messages.fetch(existingId).catch(() => null) : null;
        if (msg) await msg.delete();
    } catch (err) {
        console.error('[opsGate] lock notice delete', guild.id, err.message);
    }
    storage.clearOpsLockNotice(guild.id);
}

// Close the ops channels. The permission mutation is skipped if already closed (a
// snapshot exists); the lock notice is reconciled on every call regardless.
async function closeOpsChannels(guild) {
    if (!storage.getOpsGateSnapshot(guild.id)) {
        const hide = OPS_CLOSED_MODE === 'hide';
        const botId = guild.client.user?.id;
        const channels = opsChannels(guild);

        // Snapshot and persist before mutating, so a crash mid-close can still be undone.
        const snapshot = {};
        for (const ch of channels) snapshot[ch.id] = snapshotChannel(ch, gatedKeys(ch, hide), guild, botId);
        storage.setOpsGateSnapshot(guild.id, snapshot);

        for (const ch of channels) {
            const keys = gatedKeys(ch, hide);
            const grantIds = new Set([...STAFF_ROLES, botId].filter(Boolean));
            try {
                // Every recorded overwrite: staff and the bot are allowed the gated keys,
                // @everyone and the allowers are denied them. Log a failed edit (for example
                // a missing Manage Roles) rather than swallowing it, or the gate would look
                // closed while nothing actually locked.
                for (const id of Object.keys(snapshot[ch.id])) {
                    await ch.permissionOverwrites.edit(id, mapKeys(keys, grantIds.has(id)))
                        .catch(err => console.error('[opsGate] close', ch.id, id, err.message));
                }
            } catch (err) {
                console.error('[opsGate] close', ch.id, err.message);
            }
        }
    }
    await postLockNotice(guild);
}

// Open the ops channels by restoring each recorded bit to its prior state. The
// permission restore is skipped if not closed; the lock notice is removed regardless.
async function openOpsChannels(guild) {
    const snapshot = storage.getOpsGateSnapshot(guild.id);
    if (snapshot) {
        for (const [channelId, overwrites] of Object.entries(snapshot)) {
            const ch = guild.channels.cache.get(channelId);
            if (!ch) continue;
            for (const [owId, perms] of Object.entries(overwrites)) {
                const opts = {};
                for (const [k, state] of Object.entries(perms)) opts[k] = STATE_TO_VALUE[state];
                await ch.permissionOverwrites.edit(owId, opts)
                    .catch(err => console.error('[opsGate] open', channelId, owId, err.message));
            }
        }
        storage.clearOpsGateSnapshot(guild.id);
    }
    await removeLockNotice(guild);
}

// Re-apply the correct state from whether a session is active. Used on startup.
async function reapplyOpsGate(guild) {
    return storage.getActiveSession(guild.id) ? openOpsChannels(guild) : closeOpsChannels(guild);
}

module.exports = { openOpsChannels, closeOpsChannels, reapplyOpsGate };
