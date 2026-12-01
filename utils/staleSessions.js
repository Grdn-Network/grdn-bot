// utils/staleSessions.js
// Closes an op left open far longer than a real op runs: an entry parked open in a VC
// keeps counting as live time, so hours climb forever. Age-out, not close-on-startup:
// update.bat restarts the bot mid-op, which would otherwise end live sessions.

const { EmbedBuilder } = require('discord.js');
const db = require('../database/db');
const storage = require('../database/storage');
const { DISPATCH_CHANNEL_ID } = require('../config');
const { buildDispatchEmbed } = require('./dispatchEmbed');
const { sendLog } = require('../logging/logHelper');
const loggingConfig = require('../config/logging.json');
const { closeOpsChannels } = require('./opsGate');

// No real op runs this long, so anything older is a forgotten End Op.
const MAX_SESSION_MS = 18 * 60 * 60 * 1000;

const SWEEP_INTERVAL_MS = 30 * 60 * 1000;

/** Closes any session that has been open longer than MAX_SESSION_MS. Never throws. */
async function sweepStaleSessions(client) {
    try {
        for (const session of storage.getStaleSessions(MAX_SESSION_MS)) {
            const now   = Date.now();
            const hours = ((now - session.started_at) / 3_600_000).toFixed(1);

            // closeSession writes final minutes and clears session_crew: stops the clock.
            const closedId = storage.closeSession(session.guild_id, client.user?.id ?? null, now);
            if (!closedId) continue;

            db.prepare(`UPDATE dispatch_settings SET ops_active = 0 WHERE id = 1`).run();
            console.warn(`[StaleSweep] Auto-closed session ${session.id} (${session.session_type}) after ${hours}h`);

            await refreshDispatchEmbed(client, session.guild_id);

            const guild = client.guilds.cache.get(session.guild_id);
            if (guild) {
                try { await closeOpsChannels(guild); }
                catch (err) { console.error('[StaleSweep] close ops channels failed:', err.message); }
            }

            const embed = new EmbedBuilder()
                .setTitle('🟠 Stale Ops Session Auto-Closed')
                .setColor(0xffaa00)
                .addFields(
                    { name: 'Session',  value: `#${session.id} (${session.session_type})`, inline: true },
                    { name: 'Open for', value: `${hours} h`,                                inline: true },
                    {
                        name: 'Why',
                        value: 'This session was never ended, so the hours clock was still running for anyone sitting in voice. '
                             + 'Hours have been saved and the clock stopped. Nicknames and crew VCs were left alone, so tidy those up if needed.',
                    },
                )
                .setTimestamp();
            sendLog(client, loggingConfig.logChannel, embed);
        }
    } catch (err) {
        console.error('[StaleSweep]', err.message);
    }
}

async function refreshDispatchEmbed(client, guildId) {
    try {
        const row = db.prepare(`SELECT message_id FROM dispatch_embed WHERE id = 1`).get();
        if (!row) return;
        const channel = client.guilds.cache.get(guildId)?.channels?.cache?.get(DISPATCH_CHANNEL_ID);
        if (!channel) return;
        const msg = await channel.messages.fetch(row.message_id).catch(() => null);
        if (msg) await msg.edit({ embeds: [buildDispatchEmbed()], components: msg.components });
    } catch (err) {
        console.error('[StaleSweep] embed refresh failed:', err.message);
    }
}

module.exports = { sweepStaleSessions, MAX_SESSION_MS, SWEEP_INTERVAL_MS };
