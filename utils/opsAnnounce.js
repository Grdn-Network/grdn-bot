// utils/opsAnnounce.js
// Posts the start-of-op announcement to #dvmp-announcements: pings the right notify
// role plus the event's own ping role, links the event, and points at #ops-info (the
// dispatch channel) where the server details and mod list live.
//
// The event is the active one, else one starting within 1 hour, resolved by the shared
// findSessionEvent so the link and the ping always match; /session start can pass an
// override. Base ping is by family: a "GRDN SPEC OPS" event pings DV SpecOps, every
// other ops event pings @dv notified. OPS_ANNOUNCE_SILENT renders it live but notifies
// nobody, for a rehearsal.
//
// Returns true when it posts. With no event to announce, or no announce channel, it
// posts nothing and returns false so the caller can tell the op starter.

const {
    OPS_ANNOUNCE_CHANNEL_ID, DV_NOTIFIED_ROLE_ID, DV_SPECOPS_ROLE_ID,
    OPS_ANNOUNCE_SILENT, DISPATCH_CHANNEL_ID,
} = require('../config');
const storage = require('../database/storage');
const { findSessionEvent } = require('./opsEvent');

// Base notify role by family, plus the event's own bound role when it has one.
function resolvePingRoles(event) {
    const base = event && /^GRDN SPEC OPS/i.test(event.name) ? DV_SPECOPS_ROLE_ID : DV_NOTIFIED_ROLE_ID;
    const bound = event ? storage.getEventRole(event.id)?.roleId : null;
    return [base, bound].filter(Boolean);
}

async function postOpsAnnouncement(guild, overrideEvent = null) {
    if (!OPS_ANNOUNCE_CHANNEL_ID) return false;
    const channel = guild.channels.cache.get(OPS_ANNOUNCE_CHANNEL_ID);
    if (!channel) return false;

    const event = overrideEvent || await findSessionEvent(guild);
    if (!event) return false;

    const roleIds = resolvePingRoles(event);
    const pings = roleIds.map(id => `<@&${id}>`).join(' ');

    const content =
        `${pings ? pings + ' ' : ''}Ops are live. Everything you need is in <#${DISPATCH_CHANNEL_ID}>.\n${event.url}`;

    await channel.send({
        content,
        // Silent mode renders the mentions but notifies nobody, for a live-looking rehearsal.
        allowedMentions: OPS_ANNOUNCE_SILENT ? { parse: [], roles: [], users: [] } : { roles: roleIds },
    }).catch(err => console.error('[opsAnnounce] send failed:', err.message));
    return true;
}

module.exports = { postOpsAnnouncement };
