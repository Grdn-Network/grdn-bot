// utils/sessionConfig.js
// Builds and pushes /session-config to the host's GRDNConnect: change detection and
// cadence live here, not in the mod, which only stores what it is given.
const fetch = require('node-fetch');
const { ChannelType } = require('discord.js');
const { CREW_VC_CATEGORY_ID, MOD_SYNC_BETA, SYNC_PRESET_NAME } = require('../config');
const { cfAccessHeaders } = require('./hostConnect');
const sessionAuth = require('./sessionAuth');
const { getActivePreset } = require('./presets');
const storage = require('../database/storage');

const PUSH_TIMEOUT_MS = 3000;

// Last payload a host accepted, keyed by connect URL, so an unchanged push is a Map
// lookup. Cleared on any failure, so a host that missed a push is told again.
const lastPushed = new Map();

function crewChannels(guild) {
    return [...guild.channels.cache.values()]
        .filter(ch => ch.parentId === CREW_VC_CATEGORY_ID && ch.type === ChannelType.GuildVoice)
        .sort((a, b) => a.rawPosition - b.rawPosition)
        .map(ch => ({ name: ch.name, vcId: ch.id }));
}

// Tokens are left out: they change only when minted, and a mint always forces a push.
function fingerprint(botUrl, channels, modSync) {
    return JSON.stringify([botUrl, channels, modSync]);
}

// "1" when the mod-sync beta is on and Auto Sync is the active preset, so the host scans
// and pushes its mods; null otherwise. A string, since the mod reads the field as JSON text.
function modSyncFlag() {
    const on = MOD_SYNC_BETA
        && getActivePreset()?.name?.toLowerCase() === SYNC_PRESET_NAME.toLowerCase();
    return on ? '1' : null;
}

// A crew VC under the ops category, so unrelated channel edits do not trigger a push.
function isCrewChannel(channel) {
    return channel?.parentId === CREW_VC_CATEGORY_ID
        && channel?.type === ChannelType.GuildVoice;
}

// Push session config to the host unless nothing changed. opts: force (push even if
// unchanged), mint (fresh token pair, implies force), reason (log line). Returns
// { pushed, skipped?, error?, status? }.
async function pushSessionConfig(guild, { force = false, mint = false, reason = '' } = {}) {
    const connectUrl = storage.getDvBaseUrl();
    if (!connectUrl) return { pushed: false, skipped: 'no host tunnel' };

    const botUrl = process.env.BOT_PUBLIC_URL || '';
    if (!botUrl) {
        console.warn('[SessionConfig] BOT_PUBLIC_URL not set in .env: host will fall back to connect.cfg');
        return { pushed: false, skipped: 'BOT_PUBLIC_URL unset' };
    }

    let tokens = mint ? sessionAuth.mintTokens() : sessionAuth.currentTokens();
    if (mint) force = true;

    // No live token means the bot restarted mid-session, so the host's copy is dead:
    // mint and force regardless of the fingerprint.
    if (!tokens.hostToken) {
        tokens = sessionAuth.mintTokens();
        force  = true;
    }

    const channels = crewChannels(guild);
    const modSync  = modSyncFlag();
    const stamp    = fingerprint(botUrl, channels, modSync);

    if (!force && lastPushed.get(connectUrl) === stamp) {
        return { pushed: false, skipped: 'unchanged' };
    }

    const why = reason ? ` (${reason})` : '';

    try {
        const res = await fetch(`${connectUrl}/session-config`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json', ...cfAccessHeaders() },
            body:    JSON.stringify({
                botUrl,
                secret: tokens.hostToken,
                // Before channels: the host reads the first quoted run after the key, so a
                // crew VC named modSync must not sit ahead of the real field.
                ...(modSync ? { modSync } : {}),
                channels,
            }),
            timeout: PUSH_TIMEOUT_MS,
        });

        if (!res.ok) {
            lastPushed.delete(connectUrl);
            console.warn(`[SessionConfig] Host returned ${res.status}${why}`);
            return { pushed: false, status: res.status };
        }

        lastPushed.set(connectUrl, stamp);
        console.log(`[SessionConfig] Pushed to host: ${channels.length} channel(s)${modSync ? ', mod sync' : ''}${why}`);
        return { pushed: true };
    } catch (err) {
        // Unknown host state: drop the fingerprint so the next attempt pushes.
        lastPushed.delete(connectUrl);
        console.warn(`[SessionConfig] Could not reach host${why}: ${err.message}`);
        return { pushed: false, error: err.message };
    }
}

// Forget what a host holds, so the next push is unconditional. Call after a host restart.
function forgetHost(connectUrl) {
    if (connectUrl) lastPushed.delete(connectUrl);
    else            lastPushed.clear();
}

module.exports = { pushSessionConfig, crewChannels, isCrewChannel, forgetHost };
