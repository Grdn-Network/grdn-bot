// utils/opsAnnounce.js
// Posts the start-of-op announcement to #dvmp-announcements: pings the notify roles,
// links the current or next scheduled event if there is one, and points at #ops-info
// (the dispatch channel) where the server details and mod list live.
//
// Skips silently if OPS_ANNOUNCE_CHANNEL_ID is unset or the channel is gone.

const {
    OPS_ANNOUNCE_CHANNEL_ID, DV_NOTIFIED_ROLE_ID, DISPATCH_CHANNEL_ID,
} = require('../config');

// Roles the announcement pings. Just @dv notified for now; event-type roles
// (CR, FS, ...) will be appended here once that is specced, so it stays a plain list.
function pingRoleIds() {
    return [DV_NOTIFIED_ROLE_ID].filter(Boolean);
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

async function postOpsAnnouncement(guild) {
    if (!OPS_ANNOUNCE_CHANNEL_ID) return;
    const channel = guild.channels.cache.get(OPS_ANNOUNCE_CHANNEL_ID);
    if (!channel) return;

    const roleIds = pingRoleIds();
    const pings = roleIds.map(id => `<@&${id}>`).join(' ');
    const event = await findEvent(guild);
    const eventLine = event ? `\n${event.url}` : '';

    const content =
        `${pings ? pings + ' ' : ''}Ops are live. Everything you need is in <#${DISPATCH_CHANNEL_ID}>.${eventLine}`;

    await channel.send({
        content,
        allowedMentions: { roles: roleIds },
    }).catch(err => console.error('[opsAnnounce] send failed:', err.message));
}

module.exports = { postOpsAnnouncement };
