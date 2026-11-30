// utils/opsEvent.js
// One place that answers "which event is this op for": the active scheduled event,
// else one starting within the next 2 hours, else none. The start-of-op announcement
// link and the event ping role both use this, so they always point at the same event.

const EVENT_LOOKAHEAD_MS = 2 * 60 * 60 * 1000;

async function findSessionEvent(guild) {
    try {
        const events = [...(await guild.scheduledEvents.fetch()).values()];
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

module.exports = { findSessionEvent, EVENT_LOOKAHEAD_MS };
