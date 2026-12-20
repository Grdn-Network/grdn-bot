// commands/ops/session.js
// /session action:[start|end|jobs|board|embed]. Manages the ops session: open/close,
// list jobs, refresh the Train Board, post the dispatch embed.

const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const fetch    = require('node-fetch');
const fs       = require('fs');
const path     = require('path');
const db       = require('../../database/db');
const storage  = require('../../database/storage');
const { hasAnyRole }                             = require('../../utils/permissions');
const { updateTrainBoard }                       = require('../../utils/trainBoard');
const { buildDispatchEmbed, buildDispatchComponents, deriveDvConnectUrl } = require('../../utils/dispatchEmbed');
const { deleteAllCrewVCs }                       = require('../../utils/crewVCManager');
const sessionAuth                                = require('../../utils/sessionAuth');
const { cfAccessHeaders, isTunnelUrl }           = require('../../utils/hostConnect');
const { pushSessionConfig, forgetHost }          = require('../../utils/sessionConfig');
const { openOpsChannels, closeOpsChannels }      = require('../../utils/opsGate');
const { postOpsAnnouncement }                    = require('../../utils/opsAnnounce');
const { isOpsEvent }                             = require('../../utils/opsEvent');
const { sendLog }                                = require('../../logging/logHelper');
const loggingConfig                              = require('../../config/logging.json');
const { STAFF_COMMAND_PERMISSIONS,
    ADMIN_ROLE, HOST_ROLE, DISPATCH_QUAL_ROLE, DVMP_COMMAND_ROLE, MEMBER_ROLE, NEWCOMER_ROLE,
    DISPATCH_CHANNEL_ID, TRAIN_BOARD_CHANNEL_ID, OPS_CATEGORY_ID,
} = require('../../config');
const { requireCategory } = require('../../utils/commandChannel');

const FETCH_TIMEOUT_MS = 5000;

// Resolve the optional /session start event option to a scheduled ops event (by id or
// name), or null to let opsAnnounce auto-pick the active or next event. A button start
// has no options, so the read is optional-chained and falls through to auto-pick.
async function resolveEventOverride(interaction) {
    const input = interaction.options?.getString('event');
    if (!input) return null;
    const q = input.trim().toLowerCase();
    const events = [...(await interaction.guild.scheduledEvents.fetch()).values()].filter(e => isOpsEvent(e.name));
    return events.find(e => e.id === input)
        || events.find(e => e.name.toLowerCase() === q)
        || events.find(e => e.name.toLowerCase().includes(q))
        || null;
}

// handleStart and handleEnd are exported so the dispatch embed buttons
// (buttons/syncnames.js and buttons/endop.js) can call them directly.
module.exports = {
    data: new SlashCommandBuilder()
        .setName('session')
        .setDefaultMemberPermissions(STAFF_COMMAND_PERMISSIONS)
        .setDescription('Manage the ops session.')
        .addStringOption(opt => opt
            .setName('action')
            .setDescription('What to do')
            .setRequired(true)
            .addChoices(
                { name: 'Start: open an official ops session',        value: 'start' },
                { name: 'End: close session and save hours',          value: 'end'   },
                { name: 'Jobs: list active Derail Valley jobs',       value: 'jobs'  },
                { name: 'Board: force-refresh the Train Board',       value: 'board' },
                { name: 'Embed: post or restore the ops embed',       value: 'embed' },
            )
        )
        .addStringOption(opt => opt
            .setName('event')
            .setDescription('Ops event to announce at start (defaults to the active or next one)')
            .setRequired(false)
        ),

    async execute(interaction) {
        if (!await requireCategory(interaction, OPS_CATEGORY_ID)) return;

        const action = interaction.options.getString('action');
        if (action === 'start') return handleStart(interaction);
        if (action === 'end')   return handleEnd(interaction);
        if (action === 'jobs')  return handleJobs(interaction);
        if (action === 'board') return handleBoard(interaction);
        if (action === 'embed') return handleEmbed(interaction);
    },

    // Exposed for button handlers
    handleStart,
    handleEnd,
    canStartSession,
};

// HANDLERS

// Who can open an ops session: admins, hosts, and DVMP Command. Controller Qual
// (dispatch) does not. All sessions are official.
function canStartSession(member) {
    return hasAnyRole(member, [ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE]);
}


async function syncEmbedFromMod(guild) {
    // Mark ops active first, so the embed shows even if the game is offline.
    db.prepare(`
        INSERT OR IGNORE INTO dispatch_settings (id, server_name, server_password, remote_link, remote_password)
        VALUES (1, 'Not set', 'Not set', 'Not set', 'GRDN')
    `).run();
    db.prepare(`UPDATE dispatch_settings SET ops_active = 1 WHERE id = 1`).run();

    // Resolve the GRDNConnect URL: prefer the Remote Dispatch link, else the stored tunnel.
    const stored  = db.prepare(`SELECT remote_link FROM dispatch_settings WHERE id = 1`).get();
    const rdLink  = stored?.remote_link;
    const derived = (rdLink && rdLink !== 'Not set') ? deriveDvConnectUrl(rdLink) : null;
    const connectUrl = derived ?? storage.getDvBaseUrl();
    if (connectUrl) storage.setDvUrl(connectUrl);

    // Fetch server name/password from GRDNConnect; non-fatal, the session is already active.
    let serverName, password, gameStatus;
    let interchangeMode = false;

    if (!connectUrl) {
        gameStatus = 'no_url';
    } else try {
        const res = await fetch(`${connectUrl}/server-info`, { headers: cfAccessHeaders(), timeout: FETCH_TIMEOUT_MS });
        if (res.ok) {
            const data = await res.json();
            serverName      = data.serverName;
            password        = data.password;
            interchangeMode = !!data.interchangeMode;
            gameStatus      = 'ok';
        } else {
            gameStatus = `HTTP ${res.status}`;
        }
    } catch (err) {
        gameStatus = 'unreachable';
    }

    // Write whatever info was returned into the DB.
    if (serverName) {
        db.prepare(`UPDATE dispatch_settings SET server_name     = ? WHERE id = 1`).run(serverName);
    } else {
        // Game unreachable: clear stale server name so old session info doesn't show
        db.prepare(`UPDATE dispatch_settings SET server_name = 'Not set' WHERE id = 1`).run();
    }
    if (password) {
        db.prepare(`UPDATE dispatch_settings SET server_password = ? WHERE id = 1`).run(password);
    } else {
        // Same for password: don't carry over a stale value from a previous session
        db.prepare(`UPDATE dispatch_settings SET server_password = 'Not set' WHERE id = 1`).run();
    }
    if (rdLink && rdLink !== 'Not set')
        db.prepare(`UPDATE dispatch_settings SET remote_link = ? WHERE id = 1`).run(rdLink);

    // Push the updated embed to Discord.
    const embedRow = db.prepare(`SELECT message_id FROM dispatch_embed WHERE id = 1`).get();
    if (!embedRow) return { status: '✅ Session open: no embed posted yet (run `/operembed`).', interchangeMode };

    const channel = guild.channels.cache.get(DISPATCH_CHANNEL_ID);
    if (!channel)  return { status: '✅ Session open: dispatch channel not found.', interchangeMode };

    const msg = await channel.messages.fetch(embedRow.message_id).catch(() => null);
    if (!msg)  return { status: '✅ Session open: embed message not found (run `/operembed`).', interchangeMode };

    await msg.edit({ embeds: [buildDispatchEmbed()], components: msg.components });

    if (serverName) return { status: `✅ Embed updated: **${serverName}** | ${rdLink || connectUrl}`, interchangeMode };
    if (gameStatus === 'no_url')
        return { status: `✅ Session open, but no host tunnel URL could be resolved. Set Server Name and Password manually with \`/editembed\`.`, interchangeMode };
    if (gameStatus === 'unreachable')
        return { status: `✅ Session open: game not reachable yet. Use \`/editembed\` to set Server Name and Password manually.`, interchangeMode };
    return { status: `✅ Session open: GRDNConnect at \`${connectUrl}\` returned status: ${gameStatus}.`, interchangeMode };
}

async function handleStart(interaction) {
    const sessionType = 'official';

    if (!canStartSession(interaction.member)) {
        return interaction.reply({
            content: '❌ Only admins, hosts, and DVMP Command can start an ops session.',
            flags: 64,
        });
    }

    // Block a second op: starting one would orphan-close the live session and wipe the
    // embed info. End the current op first.
    if (storage.getActiveSession(interaction.guild.id)) {
        return interaction.reply({
            content: '❌ An operation is already running. End it first with **End Operation** before starting a new one.',
            flags: 64,
        });
    }

    // The clicker is the host: use their tunnel from host-tunnels.json
    // ({ discordUserId: tunnelName }). No tunnel means the bot can't reach their game,
    // so refuse rather than open a session that pushes this token to the previous host.
    let tunnelName;
    try {
        const tunnelsPath = path.join(__dirname, '../../host-tunnels.json');
        tunnelName = JSON.parse(fs.readFileSync(tunnelsPath, 'utf8'))[interaction.user.id];
    } catch (err) {
        return interaction.reply({ content: `❌ Could not read \`host-tunnels.json\`: ${err.message}`, flags: 64 });
    }
    if (!tunnelName) {
        console.log(`[Session] ${interaction.user.tag} → not in host-tunnels.json, start refused`);
        return interaction.reply({
            content: `❌ You don't have a host tunnel yet, so the bot can't reach your game. Ask <@&${DVMP_COMMAND_ROLE}> to set up your \`-connect\` tunnel, then start the op again.`,
            flags: 64,
            allowedMentions: { parse: [] },
        });
    }

    await interaction.deferReply({ flags: 64 });
    const now = Date.now();
    const sessionId = storage.openSession(interaction.guild.id, interaction.user.id, now, sessionType);

    const rdLink = `https://${tunnelName}.grdnnetwork.com`;
    db.prepare(`
        INSERT OR IGNORE INTO dispatch_settings
            (id, server_name, server_password, remote_link, remote_password)
        VALUES (1, 'Not set', 'Not set', 'Not set', 'GRDN')
    `).run();
    db.prepare(`UPDATE dispatch_settings SET remote_link = ? WHERE id = 1`).run(rdLink);
    const connectUrl = deriveDvConnectUrl(rdLink);
    console.log(`[Session] ${interaction.user.tag} → tunnel "${tunnelName}" → ${connectUrl}`);

    // Save the clicker's connect URL before the push so pushSessionConfig targets this
    // host, not whatever host was saved last. Only save and push a valid tunnel URL, so
    // a bad URL skips the push rather than hand this session's token to another host.
    const hostResolved = isTunnelUrl(connectUrl);
    if (hostResolved) storage.setDvUrl(connectUrl);

    // Push bot URL, a freshly minted token and the crew channels to GRDNConnect, alongside
    // the embed sync so the round-trips don't stack against deferReply. A failed push is
    // surfaced below (a silent failure leaves radio and voice dead while start looks fine).
    const [pushResult, { status: embedStatus }] = await Promise.all([
        hostResolved
            ? pushSessionConfig(interaction.guild, { mint: true, reason: 'session start' })
                .catch(err => ({ pushed: false, error: err.message }))
            : Promise.resolve({ pushed: false, skipped: 'host tunnel URL not resolved' }),
        syncEmbedFromMod(interaction.guild),
    ]);

    // Open the ops channels for the session and announce it. Await the open so the
    // channels are usable by the time the reply lands; the announcement is best effort.
    let opsOpen = null;
    try {
        opsOpen = await openOpsChannels(interaction.guild);
    } catch (err) {
        console.error('[Session] open ops channels failed:', err.message);
    }
    // Best effort and off the reply path. With no event nothing is posted, so the starter
    // gets one note, which also covers a typed name that matched nothing.
    const eventInput = interaction.options?.getString('event');
    const overrideEvent = await resolveEventOverride(interaction);
    postOpsAnnouncement(interaction.guild, overrideEvent)
        .catch(err => { console.error('[Session] ops announcement failed:', err.message); return false; })
        .then(announced => {
            let note;
            if (!announced)
                note = eventInput && !overrideEvent
                    ? `ℹ️ No ops event matched "${eventInput}" and none starts within the hour, so no announcement was posted.`
                    : 'ℹ️ No ops event starts within the hour, so no announcement was posted.';
            else if (eventInput && !overrideEvent)
                note = `ℹ️ No ops event matched "${eventInput}", so I announced the active or next one.`;
            if (note) interaction.followUp({ content: note, flags: 64 }).catch(() => {});
        });

    const sessionTypeLabel = 'Official';

    const logEmbed = new EmbedBuilder()
        .setTitle('🟢 Ops Session Opened')
        .setColor(0x57f287)
        .addFields(
            { name: 'Started by',    value: `<@${interaction.user.id}>`,                              inline: true },
            { name: 'Session Type',  value: sessionTypeLabel,                                         inline: true },
            { name: 'Dispatch',      value: embedStatus,                                               inline: false },
        )
        .setTimestamp()
        .setFooter({ text: 'GRDN Ops' });

    sendLog(interaction.client, loggingConfig.logChannel, logEmbed);

    updateTrainBoard(interaction.client, interaction.guild.id, TRAIN_BOARD_CHANNEL_ID)
        .catch(err => console.error('[TrainBoard] session start update failed:', err));

    const openLine = !opsOpen
        ? 'failed (see bot console)'
        : opsOpen.channels === 0
            ? 'already open'
            : opsOpen.failed
                ? `open, failed edits: ${opsOpen.failed} (see bot console)`
                : `open (${opsOpen.channels})`;

    // No response or a 5xx (Cloudflare 502/530) means the host's game or tunnel is down.
    const gameOffline = Boolean(pushResult.error) || pushResult.status >= 500;

    return interaction.editReply({
        content:
            `✅ ${sessionTypeLabel} ops session open.\n` +
            `• Crew: run **/setcrew** with your **train number** to join\n` +
            `• Ops channels: **${openLine}**\n` +
            (gameOffline
                ? '• Game: not reachable, which is expected if Derail Valley with GRDNConnect isn\'t running yet. Once it is, radio and voice switching connect within 10 minutes. Set Server Name and Password with `/editembed`.'
                : `• Dispatch embed: ${embedStatus}` + pushWarning(pushResult)),
    });
}

// A failed session-config push as a line for the /session start reply, so the opener
// sees a refused host or an unsent config. Returns '' on success. No token or URL, safe to show.
function pushWarning(result) {
    if (!result || result.pushed) return '';
    if (result.status === 403)
        return '\n\n⚠️ The host refused the config (403). Check the host\'s connect.cfg bot URL and the bot\'s BOT_PUBLIC_URL; if every host shows this, check the Cloudflare Access service token. Fix it; the bot retries every 10 minutes.';
    if (result.status)
        return `\n\n⚠️ The host rejected the config push (HTTP ${result.status}). Radio and voice switching will not work until it is resolved; the bot retries every 10 minutes.`;
    if (result.skipped === 'BOT_PUBLIC_URL unset')
        return '\n\n⚠️ The bot\'s public URL is not configured, so the host was not sent its config. Ask an admin to set BOT_PUBLIC_URL on the bot host.';
    if (result.skipped)
        return `\n\n⚠️ The host was not sent its config (${result.skipped}). Radio and voice switching may not work.`;
    return '';
}

async function handleEnd(interaction) {
    const guild = interaction.guild;
    const now   = Date.now();

    // Needed for both the permission check (the starter may end their own op) and cleanup.
    const activeSession = storage.getActiveSession(guild.id);

    // Who may end an op: staff and DVMP Command can end any op; the person who
    // started the current op can end their own. Nobody else, to stop trolling.
    const isStaff   = hasAnyRole(interaction.member, [ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE]);
    const isStarter = !!activeSession && activeSession.started_by === interaction.user.id;
    if (!isStaff && !isStarter) {
        return interaction.reply({
            content: '❌ Only staff, DVMP Command, or the person who started this op can end it.',
            flags: 64,
        });
    }

    await interaction.reply({ content: '🔄 Closing ops session and resetting nicknames…', flags: 64 });

    // Capture participants before closing: closeSession wipes session_crew.
    const participants  = activeSession ? storage.getSessionCrew(activeSession.id) : [];

    // Reset set: session_crew participants plus any crew with a train number, which
    // catches people who ran /setcrew before the op opened (never enrolled, but their
    // nickname still carries a train number to clear).
    const allCrew = storage.getAllCrew(guild.id);
    const toReset = new Map(); // userId → preferredName

    for (const userId of participants) {
        const crew = storage.getCrewRaw(userId);
        toReset.set(userId, crew?.preferred_name ?? null);
    }
    for (const c of allCrew) {
        if (!toReset.has(c.userId) && c.trainNumber && c.trainNumber.trim()) {
            toReset.set(c.userId, c.preferredName ?? null);
        }
    }

    // Close session: writes final minutes to ops_log, clears session_crew
    const sessionId = storage.closeSession(guild.id, interaction.user.id, now);
    sessionAuth.clear(); // revoke this session's auth token
    forgetHost();        // next session pushes config unconditionally

    let reset = 0, failed = 0;

    for (const [userId, preferredName] of toReset) {
        try {
            storage.clearTrainNumber(userId);

            // 10007 = Unknown Member (definitively left server)
            const member = await guild.members.fetch(userId)
                .catch(err => err.code === 10007 ? null : undefined);
            if (member === null) { storage.removeCrew(userId); continue; }
            if (member === undefined) { failed++; continue; }

            try {
                await member.setNickname(preferredName);
                reset++;
            } catch (err) {
                if (err?.code === 50013) { reset++; } // Missing Permissions (e.g. server owner)
                else { failed++; }
            }
        } catch { failed++; }
    }

    storage.clearAllAssignments(guild.id);
    await deleteAllCrewVCs(guild.client, guild.id);

    // After closeSession, which has written this op's minutes. 60 min of op time (an
    // hour) grants Member; 300 min (five hours) drops Newcomer. The hour set contains
    // the five-hour set, so iterate it once and fetch each candidate a single time.
    const promoted = [];
    const newcomerRemoved = [];
    if (sessionId) {
        const atFiveHours = new Set(storage.getUsersReachingMinutes(sessionId, 300));
        for (const userId of storage.getUsersReachingMinutes(sessionId, 60)) {
            const member = await guild.members.fetch(userId).catch(() => null);
            if (!member) continue;
            if (!member.roles.cache.has(MEMBER_ROLE)) {
                try {
                    await member.roles.add(MEMBER_ROLE);
                    promoted.push(userId);
                } catch (err) {
                    console.error('[session end] member grant failed:', userId, err.message);
                }
            }
            if (atFiveHours.has(userId) && member.roles.cache.has(NEWCOMER_ROLE)) {
                try {
                    await member.roles.remove(NEWCOMER_ROLE);
                    newcomerRemoved.push(userId);
                } catch (err) {
                    console.error('[session end] newcomer removal failed:', userId, err.message);
                }
            }
        }
    }

    // Close the ops channels now the op is over.
    let opsClose = null;
    try {
        opsClose = await closeOpsChannels(guild);
    } catch (err) {
        console.error('[session end] close ops channels failed:', err.message);
    }

    // Report the lock and notice state so a failed lock is visible, not only logged.
    // A null result means the close threw, so both read as failed.
    const lockLine = !opsClose
        ? 'failed (see bot console)'
        : opsClose.already
            ? 'already locked'
            : opsClose.failed
                ? `locked, failed edits: ${opsClose.failed} (see bot console)`
                : `locked (${opsClose.channels})`;
    const noticeLine = opsClose && opsClose.notice ? 'posted' : 'failed (see bot console)';

    // Mark op inactive and refresh the embed. The RD password stays visible when ops are
    // inactive, so reset it to default rather than leave the last session's on display.
    try {
        db.prepare(`UPDATE dispatch_settings SET ops_active = 0, remote_password = 'GRDN' WHERE id = 1`).run();
        const embedRow = db.prepare(`SELECT message_id FROM dispatch_embed WHERE id = 1`).get();
        if (embedRow) {
            const ch = guild.channels.cache.get(DISPATCH_CHANNEL_ID);
            if (ch) {
                const msg = await ch.messages.fetch(embedRow.message_id).catch(() => null);
                if (msg) await msg.edit({ embeds: [buildDispatchEmbed()], components: msg.components });
            }
        }
    } catch (err) {
        console.error('[session end] dispatch embed update failed:', err);
    }

    const logEmbed = new EmbedBuilder()
        .setTitle('🔴 Ops Session Closed')
        .setColor(0xed4245)
        .addFields(
            { name: 'Closed by',       value: `<@${interaction.user.id}>`,                 inline: true },
            { name: 'Nicknames reset', value: `${reset} reset, ${failed} failed`,          inline: true },
            { name: 'Hours',           value: sessionId ? 'Saved ✓' : 'No active session', inline: true },
            { name: 'Ops lock',        value: `Channels: ${lockLine} | Notice: ${noticeLine}`, inline: false },
        )
        .setTimestamp()
        .setFooter({ text: 'GRDN Ops' });

    if (promoted.length) {
        logEmbed.addFields({
            name: 'Member granted',
            value: promoted.map(id => `<@${id}>`).join(', '),
            inline: false,
        });
    }
    if (newcomerRemoved.length) {
        logEmbed.addFields({
            name: 'Newcomer removed',
            value: newcomerRemoved.map(id => `<@${id}>`).join(', '),
            inline: false,
        });
    }

    sendLog(interaction.client, loggingConfig.logChannel, logEmbed);

    updateTrainBoard(interaction.client, guild.id, TRAIN_BOARD_CHANNEL_ID)
        .catch(err => console.error('[TrainBoard] session end update failed:', err));

    return interaction.followUp({
        content:
            `✅ Reset complete.\n` +
            `• Nicknames reset: **${reset}** | Failed: **${failed}**\n` +
            `• Ops session: **${sessionId ? 'closed: hours saved' : 'no active session'}**\n` +
            `• Ops channels: **${lockLine}**\n` +
            `• Lock notice: **${noticeLine}**`,
        flags: 64,
    });
}

async function handleJobs(interaction) {
    const baseUrl = storage.getDvBaseUrl();
    if (!baseUrl)
        return interaction.reply({
            content: '❌ DV connection not configured. Ask a staff member to set it up.',
            flags: 64,
        });

    await interaction.deferReply();

    try {
        const response = await fetch(`${baseUrl}/jobs`, { headers: cfAccessHeaders(), timeout: FETCH_TIMEOUT_MS });
        if (!response.ok)
            return interaction.editReply('⚠️ The Derail Valley mod responded with an error.');

        const jobs = await response.json();
        if (!jobs.length)
            return interaction.editReply('📋 No active jobs found.');

        const embed = new EmbedBuilder()
            .setTitle('📋 Active Derail Valley Jobs')
            .setColor(0x2b2d31)
            .setTimestamp();

        for (const job of jobs.slice(0, 25)) {
            embed.addFields({
                name:  `${job.id}: ${job.type}`,
                value: `**State:** ${job.state}\n**From:** ${job.departure}\n**To:** ${job.destination}`,
                inline: true,
            });
        }
        if (jobs.length > 25) embed.setFooter({ text: `Showing 25 of ${jobs.length} jobs` });

        return interaction.editReply({ embeds: [embed] });
    } catch (err) {
        console.error('[GRDNConnect] jobs fetch error:', err);
        return interaction.editReply('⚠️ Could not reach the Derail Valley mod. Is the game running?');
    }
}

async function handleBoard(interaction) {
    await interaction.reply({ content: '📨 Sending new Train Board…', flags: 64 });

    storage.setTrainBoardMessageId(interaction.guild.id, null);

    await updateTrainBoard(interaction.client, interaction.guild.id, TRAIN_BOARD_CHANNEL_ID)
        .catch(err => console.error('[TrainBoard] board refresh failed:', err));

    return interaction.editReply('✅ New Train Board sent.');
}


async function handleEmbed(interaction) {
    if (!hasAnyRole(interaction.member, [ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE])) {
        return interaction.reply({ content: '❌ Only admins, hosts, and DVMP Command can post the embed.', flags: 64 });
    }

    // Defer first: the existing-embed lookup and the channel post can run past Discord's
    // 3-second reply window after a restart.
    await interaction.deferReply({ flags: 64 });

    const channel = interaction.guild.channels.cache.get(DISPATCH_CHANNEL_ID);
    if (!channel) {
        return interaction.editReply({ content: '❌ Dispatch channel not found.' });
    }

    // If a live embed already exists, don't post a duplicate
    const existing = db.prepare(`SELECT message_id FROM dispatch_embed WHERE id = 1`).get();
    if (existing?.message_id) {
        const existingMsg = await channel.messages.fetch(existing.message_id).catch(() => null);
        if (existingMsg) {
            return interaction.editReply({
                content: '❌ An Operations embed already exists. Delete the old one first, or use `/editembed` to update a field.',
            });
        }
    }

    const msg = await channel.send({
        embeds:     [buildDispatchEmbed()],
        components: buildDispatchComponents(),
    });

    db.prepare(`DELETE FROM dispatch_embed`).run();
    db.prepare(`INSERT INTO dispatch_embed (id, message_id) VALUES (1, ?)`).run(msg.id);

    return interaction.editReply({ content: '✅ Operations embed posted.' });
}
