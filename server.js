// server.js
// Express HTTP server for GRDNConnect host pushes, alongside the Discord bot. Every
// request carries x-secret, the per-session host token (utils/sessionAuth.js); clients
// never call the bot directly, they relay through the host.

const express = require('express');
const storage = require('./database/storage');
const db      = require('./database/db');
const { getCrewVCByChannel } = storage;
const { buildNickname, crewVcName } = require('./utils/nickname');
const { updateTrainBoard } = require('./utils/trainBoard');
const { ChannelType } = require('discord.js');
const { TRAIN_BOARD_CHANNEL_ID, CREW_VC_CATEGORY_ID, MOD_SYNC_BETA } = require('./config');
const { applyScan } = require('./utils/modSync');
const { refreshOpsEmbedForGuild } = require('./utils/modOps');

const sessionAuth = require('./utils/sessionAuth');

module.exports = function startServer(client) {
    const app    = express();
    const PORT   = process.env.HTTP_PORT   || 3000;
    const SECRET = process.env.HTTP_SECRET || '';

    // Dedup the "Is this you?" prompt per Steam id for 5 minutes, so boarding several
    // locos does not spam it.
    const pendingLinkPrompts = new Map(); // steamId -> timestamp (ms)
    const LINK_PROMPT_COOLDOWN = 5 * 60 * 1000;

    async function postLinkPrompt(guild, steamId, steamName, trainNumber, locoType) {
        const now = Date.now();
        if (pendingLinkPrompts.has(steamId) &&
            now - pendingLinkPrompts.get(steamId) < LINK_PROMPT_COOLDOWN) return;
        pendingLinkPrompts.set(steamId, now);

        const channelId = process.env.STEAM_LINK_CHANNEL_ID;
        if (!channelId) {
            console.log(`[SteamLink] Unlinked Steam ${steamId} (${steamName}): set STEAM_LINK_CHANNEL_ID in .env to enable auto-prompts`);
            return;
        }
        const channel = guild.channels.cache.get(channelId);
        if (!channel) { console.warn(`[SteamLink] Channel ${channelId} not found in guild`); return; }

        const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

        const embed = new EmbedBuilder()
            .setTitle('🔗 Unlinked player in-game')
            .setColor(0xF0A500)
            .setDescription(
                'A player just boarded their loco but hasn\'t linked their Discord account yet.\n\n' +
                '**If this is you, click the button below: you\'ll never need to again.**'
            )
            .addFields(
                { name: 'Steam Name', value: steamName || 'Unknown', inline: true },
                { name: 'Train',      value: trainNumber || '?',     inline: true },
                { name: 'Loco',       value: locoType    || '?',     inline: true },
            )
            .setTimestamp();

        // Encode train + loco in the button ID so the handler has it at click time.
        // Strip colons (the split delimiter): these fields should never contain one.
        const safeId    = steamId.replace(/:/g, '');
        const safeTrain = (trainNumber || '').replace(/:/g, '');
        const safeLoco  = (locoType    || '').replace(/:/g, '');

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`linksteam:${safeId}:${safeTrain}:${safeLoco}`)
                .setLabel('✅  Yes, that\'s me')
                .setStyle(ButtonStyle.Success)
        );

        await channel.send({ embeds: [embed], components: [row] });
        console.log(`[SteamLink] Posted link prompt for Steam ${steamId} (${steamName})`);
    }

    app.use(express.json());

    // Auth: x-secret is the per-session host token, or the legacy HTTP_SECRET during
    // migration. TODO(1.0): drop the HTTP_SECRET branch once every host runs a token build.
    app.use((req, res, next) => {
        const provided = req.headers['x-secret'];

        const role = sessionAuth.roleOf(provided)
            ?? ((SECRET && provided === SECRET) ? 'host' : null);

        if (!role) {
            console.warn(`[HTTP] Rejected unauthorised request from ${req.ip}`);
            return res.status(401).json({ error: 'Unauthorized' });
        }

        req.authRole = role;
        next();
    });

    // Host posts its scanned mod list { mods: [...] } to fill the Auto Sync preset.
    // Gated by MOD_SYNC_BETA.
    app.post('/mod-sync', (req, res) => {
        if (!MOD_SYNC_BETA) return res.status(503).json({ ok: false, status: 'beta_disabled' });
        try {
            const mods = req.body?.mods;
            if (!Array.isArray(mods)) return res.status(400).json({ ok: false, status: 'bad_request' });
            const summary = applyScan(mods);
            console.log(`[ModSync] Applied scan: ${summary.total} mod(s) ${JSON.stringify(summary.counts)}${summary.skipped ? `, ${summary.skipped} skipped` : ''}`);
            // Auto Sync mirrored the scan to the live list: re-render the ops embed now,
            // or Required Mods would lag until the next preset toggle.
            if (summary.mirrored) {
                for (const [, guild] of client.guilds.cache) refreshOpsEmbedForGuild(guild).catch(() => {});
            }
            return res.json({ ok: true, ...summary });
        } catch (err) {
            console.error('[ModSync] apply failed:', err.message);
            return res.status(500).json({ ok: false, status: 'error' });
        }
    });

    // Move a crew member's VC. Resolve by linked steamId first (works even out of a loco),
    // else by trainNumber. Body: { vcId, steamId?, trainNumber? }.
    app.post('/radio-change', async (req, res) => {
        const { vcId, steamId, trainNumber } = req.body ?? {};
        if (!vcId || (!steamId && !trainNumber)) {
            return res.status(400).json({ ok: false, status: 'bad_request' });
        }

        // Track one outcome so the radio can show why a switch did or didn't happen.
        // Higher rank wins.
        let status = 'no_match';
        const rank = { no_match: 0, no_member: 1, not_linked: 2, not_in_voice: 3, already_there: 4, moved: 5 };
        const note = s => { if (rank[s] > rank[status]) status = s; };

        try {
            for (const [, guild] of client.guilds.cache) {

                if (steamId) {
                    const link = storage.getSteamLink(String(steamId));
                    if (link) {
                        const member = await guild.members.fetch(link.discordId).catch(() => null);
                        if (!member) {
                            console.log(`[Radio] Steam ${steamId}: member not found in guild`);
                            note('no_member');
                        } else if (!member.voice?.channel) {
                            console.log(`[Radio] ${member.displayName}: not in a voice channel: skipped`);
                            note('not_in_voice');
                        } else if (member.voice.channel.id === vcId) {
                            console.log(`[Radio] ${member.displayName}: already in target channel: skipped`);
                            note('already_there');
                        } else {
                            await member.voice.setChannel(vcId).catch(err =>
                                console.error(`[Radio] Failed to move ${link.discordId}:`, err.message)
                            );
                            console.log(`[Radio] Moved ${member.displayName} (steam ${steamId}) → ${vcId}`);
                            note('moved');
                        }
                        continue; // steam link found: don't fall through to train number
                    }
                    console.log(`[Radio] Steam ${steamId}: not linked yet: falling back to train number`);
                    note('not_linked');
                }

                if (!trainNumber) continue;

                const allCrew = storage.getAllCrew(guild.id);
                const crew    = allCrew.filter(c => String(c.trainNumber) === String(trainNumber));

                console.log(`[Radio] Train ${trainNumber} → vcId=${vcId} | ${crew.length}/${allCrew.length} crew matched`);

                for (const c of crew) {
                    const member = await guild.members.fetch(c.userId).catch(() => null);
                    if (!member) {
                        console.log(`[Radio] ${c.preferredName} (${c.userId}): not found in guild`);
                        note('no_member');
                        continue;
                    }
                    if (!member.voice?.channel) {
                        console.log(`[Radio] ${c.preferredName}: not in a voice channel: skipped`);
                        note('not_in_voice');
                        continue;
                    }
                    if (member.voice.channel.id === vcId) {
                        console.log(`[Radio] ${c.preferredName}: already in target channel: skipped`);
                        note('already_there');
                        continue;
                    }
                    await member.voice.setChannel(vcId).catch(err =>
                        console.error(`[Radio] Failed to move ${c.userId}:`, err.message)
                    );
                    console.log(`[Radio] Moved ${c.preferredName} (train ${trainNumber}) → ${vcId}`);
                    note('moved');
                }
            }
        } catch (err) {
            console.error('[Radio] Error:', err.message);
            return res.json({ ok: false, status: 'error' });
        }

        const ok = status === 'moved' || status === 'already_there';
        console.log(`[Radio] vcId=${vcId} → status=${status}`);
        res.json({ ok, status });
    });

    // Crew voice channels, polled by GRDNConnect every 60s so late-joining clients
    // self-populate without a host relay.
    app.get('/radio-channels', async (req, res) => {
        try {
            for (const [, guild] of client.guilds.cache) {
                const channels = [...guild.channels.cache.values()]
                    .filter(ch =>
                        ch.parentId === CREW_VC_CATEGORY_ID &&
                        ch.type === ChannelType.GuildVoice)
                    .sort((a, b) => a.rawPosition - b.rawPosition)
                    .map(ch => ({ name: ch.name, vcId: ch.id }));
                return res.json({ ok: true, channels });
            }
            res.json({ ok: true, channels: [] });
        } catch (err) {
            console.error('[RadioChannels] Error:', err.message);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Defect detection is shelved. Ack and drop any stray or forged POST.
    app.post('/defect-alert', (req, res) => res.json({ ok: true, shelved: true }));

    // Player boarded a loco (in-game radio). Resolve by linked steamId: update an existing
    // record, auto-register if in a crew VC, or prompt "Is this you?" if unlinked; else fall
    // back to fromTrainNumber. Body: { fromTrainNumber?, toTrainNumber, locoType?, steamId?, steamName? }.
    app.post('/update-crew', async (req, res) => {
        const { fromTrainNumber, toTrainNumber, locoType, steamId, steamName } = req.body ?? {};
        if (!toTrainNumber) {
            return res.status(400).json({ error: 'Missing toTrainNumber' });
        }

        let updatedRow;
        let resolvedByLink  = false;
        let autoRegistered  = false;  // true only when a brand-new crew record was created
        let autoMember      = null;   // resolved Discord member, used for DM after res.json

        if (steamId) {
            const link = storage.getSteamLink(String(steamId));

            if (link) {
                try {
                    // Check for existing active registration first
                    const existing = db.prepare(`
                        SELECT user_id, type, train_number, loco_type, preferred_name
                        FROM registrations WHERE user_id = ? AND active = 1
                    `).get(link.discordId);

                    if (existing) {
                        // If they were a Controller but are now boarding a loco, flip them
                        // to Road Crew automatically so hours track correctly.
                        db.prepare(`
                            UPDATE registrations
                            SET train_number = ?,
                                loco_type    = CASE WHEN ? IS NOT NULL THEN ? ELSE loco_type END,
                                type         = CASE WHEN type = 'Controller' THEN 'Road Crew' ELSE type END
                            WHERE user_id = ? AND active = 1
                        `).run(toTrainNumber, locoType ?? null, locoType ?? null, link.discordId);

                        resolvedByLink = true;
                        updatedRow = db.prepare(`
                            SELECT user_id, type, train_number, loco_type, preferred_name
                            FROM registrations WHERE user_id = ? AND active = 1
                        `).get(link.discordId);

                        const locoTag = locoType ? ` [${locoType}]` : '';
                        console.log(`[CrewUpdate] Steam-linked update: ${existing.train_number || '?'} → ${toTrainNumber}${locoTag} (${link.discordId})`);

                    } else {
                        // No record yet: auto-register if in a crew VC
                        for (const [, guild] of client.guilds.cache) {
                            const member = await guild.members.fetch(link.discordId).catch(() => null);
                            if (!member) continue;

                            if (member.voice?.channel?.parentId !== CREW_VC_CATEGORY_ID) {
                                console.log(`[CrewUpdate] ${member.displayName}: not in crew VC: skipping auto-register`);
                                continue;
                            }

                            storage.upsertCrew(link.discordId, 'Crew', toTrainNumber, member.displayName, locoType ?? null);
                            resolvedByLink = true;
                            autoRegistered = true;
                            autoMember     = member;

                            updatedRow = db.prepare(`
                                SELECT user_id, type, train_number, loco_type, preferred_name
                                FROM registrations WHERE user_id = ? AND active = 1
                            `).get(link.discordId);

                            const locoTag = locoType ? ` [${locoType}]` : '';
                            console.log(`[CrewUpdate] Auto-registered: ${member.displayName} → Train ${toTrainNumber}${locoTag}`);
                            break; // one guild is enough
                        }

                        if (!resolvedByLink)
                            console.log(`[CrewUpdate] Steam ${steamId}: linked but not in crew VC: skipped auto-register`);
                    }
                } catch (err) {
                    console.error('[CrewUpdate] Steam-link resolution error:', err.message);
                }

            } else {
                // Not linked: fire the "Is this you?" prompt in all guilds
                for (const [, guild] of client.guilds.cache) {
                    postLinkPrompt(guild, String(steamId), steamName || 'Unknown', toTrainNumber, locoType)
                        .catch(err => console.error('[SteamLink] postLinkPrompt error:', err.message));
                }
            }
        }

        // Fallback: fromTrainNumber lookup
        if (!resolvedByLink) {
            if (!fromTrainNumber) {
                // steamId was provided but didn't resolve (unlinked / not in VC): that's ok
                if (steamId) return res.json({ ok: true, updated: 0, note: 'Steam ID not linked yet' });
                return res.status(400).json({ error: 'Missing fromTrainNumber' });
            }

            try {
                // Multi-crew train: move only the most recently registered person on
                // fromTrainNumber, so updatedRow is the player who actually moved.
                const target = db.prepare(`
                    SELECT user_id FROM registrations
                    WHERE train_number = ? AND active = 1
                    ORDER BY rowid DESC
                    LIMIT 1
                `).get(fromTrainNumber);

                if (!target) {
                    if (steamId) {
                        return res.json({ ok: true, updated: 0, note: 'Steam ID not linked yet' });
                    }
                    console.log(`[CrewUpdate] No crew found for train ${fromTrainNumber}`);
                    return res.status(404).json({ ok: false, error: 'No crew found for fromTrainNumber' });
                }

                db.prepare(`
                    UPDATE registrations
                    SET train_number = ?,
                        loco_type    = CASE WHEN ? IS NOT NULL THEN ? ELSE loco_type END
                    WHERE user_id = ? AND active = 1
                `).run(toTrainNumber, locoType ?? null, locoType ?? null, target.user_id);

                updatedRow = db.prepare(`
                    SELECT user_id, type, train_number, loco_type, preferred_name
                    FROM registrations WHERE user_id = ? AND active = 1
                `).get(target.user_id);

            } catch (err) {
                console.error('[CrewUpdate] Error:', err.message);
                return res.status(500).json({ ok: false, error: 'Internal error' });
            }
        }

        const locoTag = locoType ? ` [${locoType}]` : '';
        console.log(`[CrewUpdate] ${fromTrainNumber || '?'} → ${toTrainNumber}${locoTag}`);
        res.json({ ok: true });

        // First-time auto-register only: confirm in STEAM_LINK_CHANNEL_ID, so the player
        // sees it without open DMs.
        if (autoRegistered && autoMember) {
            try {
                const channelId = process.env.STEAM_LINK_CHANNEL_ID;
                const channel   = channelId
                    ? autoMember.guild.channels.cache.get(channelId)
                    : null;
                if (channel) {
                    const locoLabel = locoType ? ` (${locoType})` : '';
                    await channel.send(
                        `✅ ${autoMember} auto-assigned → Train **${toTrainNumber}**${locoLabel}`
                    );
                }
            } catch (err) {
                console.error('[CrewUpdate] Auto-register channel message error:', err.message);
            }
        }

        // After the response (failures non-fatal): visit every crew member on toTrainNumber
        // so their VC name updates, but rename and enroll only the one whose row changed.
        try {
            for (const [, guild] of client.guilds.cache) {
                const crew = storage.getAllCrew(guild.id)
                    .filter(c => String(c.trainNumber) === String(toTrainNumber));

                for (const c of crew) {
                    const member = await guild.members.fetch(c.userId).catch(() => null);
                    if (!member) continue;

                    const isChanger = !!updatedRow && c.userId === updatedRow.user_id;

                    if (isChanger) {
                        const nick = buildNickname(
                            updatedRow.type,
                            updatedRow.train_number,
                            updatedRow.preferred_name
                        );
                        await member.setNickname(nick).catch(() => {});
                    }

                    if (member.voice?.channel) {
                        const vc = getCrewVCByChannel(member.voice.channel.id);
                        if (vc) {
                            await member.voice.channel
                                .setName(crewVcName(toTrainNumber, vc.crew_number))
                                .catch(() => {});
                        }
                    }

                    // Enroll the changer in hour tracking (mirrors setcrew.js), so radio-registered
                    // players get a session_crew row and hours clock. Changer only.
                    const activeSession = storage.getActiveSession(guild.id);
                    if (activeSession && isChanger) {
                        const category = storage.classifyCategory(c.type, c.trainNumber);
                        if (category) {
                            storage.addToSessionCrew(activeSession.id, c.userId);
                            // Only official ops and stress tests accrue hours.
                            if (member.voice?.channel && storage.sessionTracksHours(activeSession)) {
                                storage.openOpsEntry(c.userId, guild.id, activeSession.id, category, Date.now());
                            }
                        }
                    }
                }
            }
        } catch (err) {
            console.error('[CrewUpdate] Post-sync error:', err.message);
        }

        // Refresh train board if a session is active
        try {
            for (const [, guild] of client.guilds.cache) {
                if (!storage.getActiveSession(guild.id)) continue;
                await updateTrainBoard(client, guild.id, TRAIN_BOARD_CHANNEL_ID);
            }
        } catch (err) {
            console.error('[CrewUpdate] TrainBoard refresh failed:', err.message);
        }

    });

    // Host pushes car-miles per active train every 60s: { entries: [{ trainNumber, carMiles }] }.
    // Resolves train to a Discord user, then upserts session and lifetime stats.
    app.post('/stats-push', async (req, res) => {
        const { entries } = req.body ?? {};
        if (!Array.isArray(entries) || entries.length === 0)
            return res.json({ ok: true, recorded: 0 });

        let recorded = 0;
        for (const [, guild] of client.guilds.cache) {
            const session = storage.getActiveSession(guild.id);
            if (!session) continue;

            for (const { trainNumber, carMiles } of entries) {
                if (!trainNumber || !carMiles || carMiles <= 0) continue;
                const reg = storage.getRegistrationByTrainNumber(String(trainNumber));
                if (!reg) {
                    console.log(`[StatsPush] No registration for train ${trainNumber}: skipped`);
                    continue;
                }
                storage.addCarMiles(session.id, reg.userId, carMiles);
                recorded++;
            }
        }

        console.log(`[StatsPush] Recorded ${recorded} car-mile update(s) from ${entries.length} train(s)`);
        res.json({ ok: true, recorded });
    });

    app.get('/ping', (req, res) => res.json({ ok: true }));

    // Bind to loopback only. cloudflared runs on this machine and reaches the
    // server at http://localhost:3000, so nothing legitimate needs an external
    // interface. Without the explicit host, Node binds 0.0.0.0 and the VPS's
    // public IP answers on this port directly, which skips Cloudflare entirely:
    // no WAF, no rate limiting, no Access. Set HTTP_BIND to override.
    const BIND = process.env.HTTP_BIND || '127.0.0.1';
    app.listen(PORT, BIND, () => {
        console.log(`[HTTP] Bot server listening on ${BIND}:${PORT}`);
    });
};
