// utils/opsAnnounce.js
// Posts the start-of-op announcement to #dvmp-announcements: pings the right notify
// role, links the current or next scheduled event if there is one, and points at
// #ops-info (the dispatch channel) where the server details and mod list live.
//
// Base ping is by event family: a "GRDN SPEC OPS" event pings DV SpecOps, everything
// else pings @dv notified. The event's own role (CR, CBT, FS...) is added later by the
// event-role feature; extraRoleIds keeps that a one-line change. OPS_TEST_PING_ROLE_ID,
// when set, swaps every ping for one throwaway role so the owner can rehearse.
//
// Skips silently if OPS_ANNOUNCE_CHANNEL_ID is unset or the channel is gone.

const {
    OPS_ANNOUNCE_CHANNEL_ID, DV_NOTIFIED_ROLE_ID, DV_SPECOPS_ROLE_ID,
    OPS_TEST_PING_ROLE_ID, DISPATCH_CHANNEL_ID,
} = require('../config');

function resolvePingRoles(event, extraRoleIds) {
    if (OPS_TEST_PING_ROLE_ID) return [OPS_TEST_PING_ROLE_ID];
    const base = event && /^GRDN SPEC OPS/i.test(event.name) ? DV_SPECOPS_ROLE_ID : DV_NOTIFIED_ROLE_ID;
    return [base, ...extraRoleIds].filter(Boolean);
}

// The current (active) event, else the soonest upcoming one, or null.
async function findEvent(guild) {
    try {
        const events = [...(await guild.scheduledEvents.fetch()).values()];
        const ongoing = events.find(e => e.status === 2); // Active
        if (ongoing) return ongoing;
        return events
            .filter(e => e.status === 1 && e.scheduledStartTimestamp) // Scheduled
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
        allowedMentions: { roles: roleIds },
    }).catch(err => console.error('[opsAnnounce] send failed:', err.message));
}

module.exports = { postOpsAnnouncement };
