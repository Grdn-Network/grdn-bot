// utils/opsGate.js
// Opens and closes the ops channels with the session. /session start opens them,
// end (and the stale auto-close) closes them, and startup re-applies the right state
// from whether a session is active, so a crash cannot leave them open.
//
// Scope: the #ops-chat text channel and every voice channel under the ops category.
// Crew VCs exist only during an open op and /crewvc refuses while closed, so there
// are none to gate when closed; only the persistent channels are touched.
//
// Target role is @everyone. Admin, DVMP Command and Host get an explicit allow so
// they always keep access (a role overwrite beats the @everyone deny). OPS_CLOSED_MODE
// picks the closed state: 'lock' leaves the channels visible but no send / no connect,
// 'hide' also denies view.

const { ChannelType } = require('discord.js');
const storage = require('../database/storage');
const {
    OPS_CHAT_CHANNEL_ID, OPS_CATEGORY_ID, OPS_CLOSED_MODE,
    ADMIN_ROLE, DVMP_COMMAND_ROLE, HOST_ROLE,
} = require('../config');

const STAFF_ROLES = [ADMIN_ROLE, DVMP_COMMAND_ROLE, HOST_ROLE];

// The permission keys gated on each channel type.
function gatedKeys(channel) {
    return channel.type === ChannelType.GuildVoice
        ? ['Connect', 'SendMessages']
        : ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads'];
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

async function setGate(guild, closed) {
    const hide = OPS_CLOSED_MODE === 'hide';
    for (const ch of opsChannels(guild)) {
        const keys = gatedKeys(ch);
        try {
            if (closed) {
                const everyone = {};
                for (const k of keys) everyone[k] = false;
                if (hide) everyone.ViewChannel = false;
                await ch.permissionOverwrites.edit(guild.id, everyone);
                for (const role of STAFF_ROLES) {
                    const allow = { ViewChannel: true };
                    for (const k of keys) allow[k] = true;
                    await ch.permissionOverwrites.edit(role, allow).catch(() => {});
                }
            } else {
                const clear = { ViewChannel: null };
                for (const k of keys) clear[k] = null;
                await ch.permissionOverwrites.edit(guild.id, clear);
                for (const role of STAFF_ROLES) {
                    await ch.permissionOverwrites.edit(role, clear).catch(() => {});
                }
            }
        } catch (err) {
            console.error('[opsGate]', closed ? 'close' : 'open', ch.id, err.message);
        }
    }
}

async function openOpsChannels(guild)  { return setGate(guild, false); }
async function closeOpsChannels(guild) { return setGate(guild, true); }

// Re-apply the correct state from whether a session is active. Used on startup.
async function reapplyOpsGate(guild) {
    return setGate(guild, !storage.getActiveSession(guild.id));
}

module.exports = { openOpsChannels, closeOpsChannels, reapplyOpsGate };
