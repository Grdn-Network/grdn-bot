// utils/opsAnnounce.js
// Posts the start-of-op announcement to #dvmp-announcements: pings the right notify
// role, links the current or next scheduled event if there is one, and points at
// #ops-info (the dispatch channel) where the server details and mod list live.
//
// Base ping is by event family: a "GRDN SPEC OPS" event pings DV SpecOps, everything
// else pings @dv notified. The event's own role (CR, CBT, FS...) is added later by the
// event-role feature; extraRoleIds keeps that a one-line change. OPS_ANNOUNCE_SILENT
// renders the announcement live but notifies nobody, for a rehearsal.
//
// Skips silently if OPS_ANNOUNCE_CHANNEL_ID is unset or the channel is gone.

const {
    OPS_ANNOUNCE_CHANNEL_ID, DV_NOTIFIED_ROLE_ID, DV_SPECOPS_ROLE_ID,
    OPS_ANNOUNCE_SILENT, DISPATCH_CHANNEL_ID,
} = require('../config');

function resolvePingRoles(event, extraRoleIds) {
    const base = event && /^GRDN SPEC OPS/i.test(event.name) ? DV_SPECOPS_ROLE_ID : DV_NOTIFIED_ROLE_ID;
    return [base, ...extraRoleIds].filter(Boolean);
}

const EVENT_LOOKAHEAD_MS = 2 * 60 * 60 * 1000;

// The active event, else a scheduled one starting within the next 2 hours, else null.
// Without the window, an op on a quiet day would link a days-away event.
async function findEvent(guild) {
    try {
        const events = [...(await guild.scheduledEvents.fetch()).values()];
        const ongoing = events.find(e => e.status === 2); // Active
        if (ongoing) return ongoing;
        const cutoff = Date.now() + EVENT_LOOKAHEAD_MS;
        return events
            .filter(e => e.status === 1 && e.scheduledStartTimestamp && e.scheduledStartTimestamp <= cutoff)
            .sort((a, b) => a.scheduledStartTimestamp - b.scheduledStartTimestamp)[0] || null;
    } catch (err) {
        console.error('[opsAnnounce] event lookup failed:', err.message);
        return null;
    }
}

async function postOpsAnnouncement(guild, extraRoleIds = []) {
    if (!OPS_ANNOUNCE_CHANNEL_ID) return;
    const channel = guild.channels.cache.get(OPS_ANNOUNCE_CHANNEL_ID);
    if (!channel) return;

    const event = await findEvent(guild);
    const roleIds = resolvePingRoles(event, extraRoleIds);
    const pings = roleIds.map(id => `<@&${id}>`).join(' ');
    const eventLine = event ? `\n${event.url}` : '';

    const content =
        `${pings ? pings + ' ' : ''}Ops are live. Everything you need is in <#${DISPATCH_CHANNEL_ID}>.${eventLine}`;

    await channel.send({
        content,
        // Silent mode renders the mentions but notifies nobody, for a live-looking rehearsal.
        allowedMentions: OPS_ANNOUNCE_SILENT ? { parse: [], roles: [], users: [] } : { roles: roleIds },
    }).catch(err => console.error('[opsAnnounce] send failed:', err.message));
}

module.exports = { postOpsAnnouncement };
