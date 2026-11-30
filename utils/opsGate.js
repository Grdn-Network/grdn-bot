// utils/opsGate.js
// Opens and closes the ops channels with the session. /session start opens them,
// end and the stale auto-close close them, and startup re-applies the right state
// from whether a session is active, so a crash cannot leave them open.
//
// Scope: #ops-chat plus the voice channels under the ops category. Crew VCs exist
// only during an open op and /crewvc refuses while closed, so there are none to gate
// when closed; only the persistent channels are touched.
//
// Closing snapshots each channel's current overwrites to the DB, then denies the
// gated permissions on @everyone and on any non-staff role that currently allows
// them, and grants them to Admin, DVMP Command, Host and the bot. A role overwrite
// that allows a permission beats an @everyone deny, so the allowers have to be denied
// too. Opening restores the snapshot exactly, so the channels' own permission setup
// is never guessed at. The snapshot's presence is the "closed" flag, which makes
// close and open idempotent across restarts.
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

function snapshotChannel(channel) {
    return [...channel.permissionOverwrites.cache.values()].map(o => ({
        id: o.id,
        type: o.type,
        allow: o.allow.bitfield.toString(),
        deny: o.deny.bitfield.toString(),
    }));
}

function mapKeys(keys, val) {
    const o = {};
    for (const k of keys) o[k] = val;
    return o;
}

// Close the ops channels. No-op if already closed (a snapshot exists).
async function closeOpsChannels(guild) {
    if (storage.getOpsGateSnapshot(guild.id)) return;
    const hide = OPS_CLOSED_MODE === 'hide';
    const botId = guild.client.user?.id;
    const channels = opsChannels(guild);

    // Snapshot and persist before mutating, so a crash mid-close can still be undone.
    const snapshot = {};
    for (const ch of channels) snapshot[ch.id] = snapshotChannel(ch);
    storage.setOpsGateSnapshot(guild.id, snapshot);

    for (const ch of channels) {
        const keys = gatedKeys(ch, hide);
        try {
            // Roles that already allow a gated permission would beat the @everyone
            // deny, so collect them first (editing mutates the cache) and deny there too.
            const allowers = [...ch.permissionOverwrites.cache.values()]
                .filter(o => o.type === 0
                    && o.id !== guild.id
                    && o.id !== botId
                    && !STAFF_ROLES.includes(o.id)
                    && keys.some(k => o.allow.has(k)))
                .map(o => o.id);

            await ch.permissionOverwrites.edit(guild.id, mapKeys(keys, false));
            for (const id of allowers) {
                await ch.permissionOverwrites.edit(id, mapKeys(keys, false)).catch(() => {});
            }
            for (const id of [...STAFF_ROLES, botId].filter(Boolean)) {
                await ch.permissionOverwrites.edit(id, mapKeys(keys, true)).catch(() => {});
            }
        } catch (err) {
            console.error('[opsGate] close', ch.id, err.message);
        }
    }
}

// Open the ops channels by restoring the snapshot exactly. No-op if not closed.
async function openOpsChannels(guild) {
    const snapshot = storage.getOpsGateSnapshot(guild.id);
    if (!snapshot) return;
    for (const [channelId, overwrites] of Object.entries(snapshot)) {
        const ch = guild.channels.cache.get(channelId);
        if (!ch) continue;
        try {
            await ch.permissionOverwrites.set(overwrites.map(o => ({
                id: o.id,
                type: o.type,
                allow: BigInt(o.allow),
                deny: BigInt(o.deny),
            })));
        } catch (err) {
            console.error('[opsGate] open', channelId, err.message);
        }
    }
    storage.clearOpsGateSnapshot(guild.id);
}

// Re-apply the correct state from whether a session is active. Used on startup.
async function reapplyOpsGate(guild) {
    return storage.getActiveSession(guild.id) ? openOpsChannels(guild) : closeOpsChannels(guild);
}

module.exports = { openOpsChannels, closeOpsChannels, reapplyOpsGate };
