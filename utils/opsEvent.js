// utils/opsEvent.js
// Which event is this op for, and which events are ops events at all. Only titles
// starting with an OPS_EVENT_PREFIXES entry count; command meetings and other servers'
// events are ignored. The session event is the active one, else one starting within 1h.
// The announcement link and the ping role both use findSessionEvent, so they agree.

const { OPS_EVENT_PREFIXES } = require('../config');

const EVENT_LOOKAHEAD_MS = 60 * 60 * 1000; // 1 hour

// Case-insensitive match at the start of the title, tolerant of spacing around the
// colon: the prefixes carry no colon, so a non-alphanumeric boundary after the prefix
// is enough (so "GRDN OPS : X" and "GRDN OPS: X" match, "GRDN OPSEN" does not).
function isOpsEvent(name) {
    const t = (name || '').trim().toLowerCase();
    return OPS_EVENT_PREFIXES.some(p => {
        const pre = p.toLowerCase();
        if (!t.startsWith(pre)) return false;
        const after = t.charAt(pre.length);
        return after === '' || !/[a-z0-9]/.test(after);
    });
}

async function findSessionEvent(guild) {
    try {
        const events = [...(await guild.scheduledEvents.fetch()).values()].filter(e => isOpsEvent(e.name));
        const ongoing = events.find(e => e.status === 2); // Active
        if (ongoing) return ongoing;
        const cutoff = Date.now() + EVENT_LOOKAHEAD_MS;
        return events
            .filter(e => e.status === 1 && e.scheduledStartTimestamp && e.scheduledStartTimestamp <= cutoff)
            .sort((a, b) => a.scheduledStartTimestamp - b.scheduledStartTimestamp)[0] || null;
    } catch (err) {
        console.error('[opsEvent] lookup failed:', err.message);
        return null;
    }
}

module.exports = { findSessionEvent, isOpsEvent, EVENT_LOOKAHEAD_MS };
