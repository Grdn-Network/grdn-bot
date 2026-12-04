// utils/opsGate.js
// Opens/closes the ops channels (#ops-chat + ops-category voice) with the session; startup
// re-applies state so a crash can't leave them open. Close persists a per-bit snapshot of
// each touched overwrite and restores exactly that on open, so a channel's own setup
// survives (snapshot presence = the "closed" flag). Editing overwrites needs Manage Roles.

const { ChannelType, MessageFlags } = require('discord.js');
const storage = require('../database/storage');
const {
    OPS_CHAT_CHANNEL_ID, OPS_CATEGORY_ID, OPS_EVENT_VOICE_ID,
    ADMIN_ROLE, DVMP_COMMAND_ROLE, HOST_ROLE,
} = require('../config');

const STAFF_ROLES = [ADMIN_ROLE, DVMP_COMMAND_ROLE, HOST_ROLE];
const STATE_TO_VALUE = { allow: true, deny: false, neutral: null };

// Posted in #ops-chat on close, deleted on open. No emoji, no mentions.
const LOCK_NOTICE =
    '-# Valley Comms are offline while no operation is running.\n' +
    '-# The voice channels are hidden until the next op starts, to keep the channel list tidy.';

// Permission keys gated per channel type. The ops voice channels are hidden and locked.
// #ops-chat keeps view so the lock notice stays readable, locks sending and blocks new
// threads, but leaves its existing per-op threads usable between ops. Ops Radio East keeps
// view too, since Discord hides a scheduled event from members who can't see its channel.
function gatedKeys(channel) {
    if (channel.id === OPS_EVENT_VOICE_ID) return ['Connect', 'SendMessages'];
    return channel.type === ChannelType.GuildVoice
        ? ['ViewChannel', 'Connect', 'SendMessages']
        : ['SendMessages', 'CreatePublicThreads', 'CreatePrivateThreads'];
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

// Post the #ops-chat lock notice unless the persisted id still resolves to a live one,
// editing it in place when the text changed. Returns whether a notice is in place after.
async function postLockNotice(guild) {
    try {
        const channel = guild.channels.cache.get(OPS_CHAT_CHANNEL_ID);
        if (!channel) return false;
        const existingId = storage.getOpsLockNoticeId(guild.id);
        if (existingId) {
            const found = await channel.messages.fetch(existingId).catch(() => null);
            if (found) {
                if (found.content !== LOCK_NOTICE) {
                    await found.edit({ content: LOCK_NOTICE, allowedMentions: { parse: [] } });
                }
                return true;
            }
        }
        const msg = await channel.send({ content: LOCK_NOTICE, allowedMentions: { parse: [] }, flags: MessageFlags.SuppressNotifications });
        storage.setOpsLockNoticeId(guild.id, msg.id);
        return true;
    } catch (err) {
        console.error('[opsGate] lock notice post', guild.id, err.message);
        return false;
    }
}

// Delete the #ops-chat lock notice and forget its id, even if the delete fails.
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

// Close the ops channels. Skip the permission mutation if already closed, but reconcile
// the notice every call so a hand-deleted one is restored.
// Returns { channels, failed, already, notice }.
async function closeOpsChannels(guild) {
    const already = !!storage.getOpsGateSnapshot(guild.id);
    let channels = 0;
    let failed = 0;
    if (!already) {
        const botId = guild.client.user?.id;
        const list = opsChannels(guild);
        channels = list.length;

        // Snapshot and persist before mutating, so a crash mid-close can still be undone.
        const snapshot = {};
        for (const ch of list) snapshot[ch.id] = snapshotChannel(ch, gatedKeys(ch), guild, botId);
        storage.setOpsGateSnapshot(guild.id, snapshot);

        for (const ch of list) {
            const keys = gatedKeys(ch);
            const grantIds = new Set([...STAFF_ROLES, botId].filter(Boolean));
            try {
                // Every recorded overwrite: staff and the bot are allowed the gated keys,
                // @everyone and the allowers are denied them. Count and log a failed edit
                // (for example a missing Manage Roles) rather than swallowing it, or the
                // gate would look closed while nothing actually locked.
                for (const id of Object.keys(snapshot[ch.id])) {
                    await ch.permissionOverwrites.edit(id, mapKeys(keys, grantIds.has(id)))
                        .catch(err => { failed++; console.error('[opsGate] close', ch.id, id, err.message); });
                }
            } catch (err) {
                console.error('[opsGate] close', ch.id, err.message);
            }
        }
    }
    const notice = await postLockNotice(guild);
    return { channels, failed, already, notice };
}

// Open the ops channels, restoring each recorded bit; remove the notice either way.
// Returns { channels, failed }.
async function openOpsChannels(guild) {
    const snapshot = storage.getOpsGateSnapshot(guild.id);
    let channels = 0;
    let failed = 0;
    if (snapshot) {
        channels = Object.keys(snapshot).length;
        for (const [channelId, overwrites] of Object.entries(snapshot)) {
            const ch = guild.channels.cache.get(channelId);
            if (!ch) continue;
            for (const [owId, perms] of Object.entries(overwrites)) {
                const opts = {};
                for (const [k, state] of Object.entries(perms)) opts[k] = STATE_TO_VALUE[state];
                await ch.permissionOverwrites.edit(owId, opts)
                    .catch(err => { failed++; console.error('[opsGate] open', channelId, owId, err.message); });
            }
        }
        storage.clearOpsGateSnapshot(guild.id);
    }
    await removeLockNotice(guild);
    return { channels, failed };
}

// Re-apply the correct state from whether a session is active. Used on startup.
async function reapplyOpsGate(guild) {
    return storage.getActiveSession(guild.id) ? openOpsChannels(guild) : closeOpsChannels(guild);
}

module.exports = { openOpsChannels, closeOpsChannels, reapplyOpsGate };
