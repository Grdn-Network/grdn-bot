// database/storage/ops.js
const db = require('../db');

// Session types that accrue hours. Unofficial ops are casual and deliberately
// do not touch the hours system; only official ops and stress tests count.
const HOURS_TRACKED_SESSION_TYPES = ['official', 'stress_test'];

// OPS / HOURS TRACKING

// Controller and Yard Crew map to 'dispatch'/'shunting': legacy hours keys kept for continuity.
function classifyCategory(type, trainNumber) {
    if (!type || !trainNumber || trainNumber.trim() === '') return null;
    if (type === 'Controller') return 'dispatch';
    if (type === 'Road Crew')  return 'road_crew';
    if (type === 'Yard Crew')  return 'shunting';
    return null;
}

function getActiveSession(guildId) {
    return db.prepare(`
        SELECT * FROM ops_sessions
        WHERE guild_id = ? AND ended_at IS NULL
        ORDER BY started_at DESC LIMIT 1
    `).get(guildId) || null;
}

function sessionTracksHours(session) {
    return !!session && HOURS_TRACKED_SESSION_TYPES.includes(session.session_type);
}

function getStaleSessions(maxAgeMs, now = Date.now()) {
    return db.prepare(`
        SELECT * FROM ops_sessions
        WHERE ended_at IS NULL AND started_at < ?
    `).all(now - maxAgeMs);
}

function openSession(guildId, startedBy, startedAt, sessionType = 'official') {
    // Safety: close any leftover open session
    const orphan = getActiveSession(guildId);
    if (orphan) {
        db.prepare(`UPDATE ops_sessions SET ended_at = ? WHERE id = ?`).run(startedAt, orphan.id);
        db.prepare(`
            UPDATE ops_log SET end_at = ?, minutes = MAX(1, ROUND((? - start_at) / 60000.0))
            WHERE guild_id = ? AND session_id = ? AND end_at IS NULL
        `).run(startedAt, startedAt, guildId, orphan.id);
        db.prepare(`DELETE FROM session_crew WHERE session_id = ?`).run(orphan.id);
    }
    const result = db.prepare(`
        INSERT INTO ops_sessions (guild_id, started_by, started_at, session_type) VALUES (?, ?, ?, ?)
    `).run(guildId, startedBy, startedAt, sessionType);
    return result.lastInsertRowid;
}

function openOpsEntry(userId, guildId, sessionId, category, startAt) {
    const exists = db.prepare(`
        SELECT id FROM ops_log WHERE user_id = ? AND guild_id = ? AND end_at IS NULL LIMIT 1
    `).get(userId, guildId);
    if (exists) return;
    db.prepare(`
        INSERT INTO ops_log (user_id, guild_id, session_id, category, start_at)
        VALUES (?, ?, ?, ?, ?)
    `).run(userId, guildId, sessionId, category, startAt);
}

function closeOpsEntry(userId, guildId, endAt) {
    db.prepare(`
        UPDATE ops_log
        SET end_at = ?, minutes = MAX(1, ROUND((? - start_at) / 60000.0))
        WHERE user_id = ? AND guild_id = ? AND end_at IS NULL
    `).run(endAt, endAt, userId, guildId);
}

function closeSession(guildId, endedBy, endedAt) {
    const session = getActiveSession(guildId);
    if (!session) return null;
    db.prepare(`
        UPDATE ops_log
        SET end_at = ?, minutes = MAX(1, ROUND((? - start_at) / 60000.0))
        WHERE guild_id = ? AND session_id = ? AND end_at IS NULL
    `).run(endedAt, endedAt, guildId, session.id);
    db.prepare(`
        UPDATE ops_sessions SET ended_by = ?, ended_at = ? WHERE id = ?
    `).run(endedBy, endedAt, session.id);
    // Clean up session_crew for this session
    db.prepare(`DELETE FROM session_crew WHERE session_id = ?`).run(session.id);
    return session.id;
}

function getOpsAttended(userId) {
    const row = db.prepare(`
        SELECT COUNT(DISTINCT session_id) AS count
        FROM ops_log
        WHERE user_id = ? AND session_id IS NOT NULL
    `).get(userId);
    return row?.count ?? 0;
}

function getUserHours(userId) {
    const rows = db.prepare(`
        SELECT category, SUM(minutes) as total
        FROM ops_log
        WHERE user_id = ? AND end_at IS NOT NULL
        GROUP BY category
    `).all(userId);

    const open = db.prepare(`
        SELECT category, start_at FROM ops_log
        WHERE user_id = ? AND end_at IS NULL LIMIT 1
    `).get(userId);

    const totals = { road_crew: 0, dispatch: 0, shunting: 0, yardmaster: 0, trainmaster: 0, bonus: 0 };
    for (const row of rows) {
        if (Object.prototype.hasOwnProperty.call(totals, row.category)) {
            totals[row.category] += row.total ?? 0;
        }
    }
    if (open && Object.prototype.hasOwnProperty.call(totals, open.category)) {
        totals[open.category] += Math.round((Date.now() - open.start_at) / 60000);
    }
    return totals;
}

// Users from the closing session who have reached an hour of counted op time since the
// eligibility cutoff. Only closed entries at or after the cutoff count, so ops logged
// before the role gate shipped never qualify anyone. 60 minutes is the hour.
function getMembersReachingHour(sessionId) {
    const row = db.prepare(`SELECT value FROM ops_meta WHERE key = 'member_eligibility_start'`).get();
    const cutoff = row ? Number(row.value) : Date.now();
    return db.prepare(`
        SELECT user_id FROM ops_log
        WHERE end_at IS NOT NULL AND start_at >= ?
          AND user_id IN (SELECT DISTINCT user_id FROM ops_log WHERE session_id = ?)
        GROUP BY user_id
        HAVING SUM(minutes) >= 60
    `).all(cutoff, sessionId).map(r => r.user_id);
}

// SESSION CREW

function addToSessionCrew(sessionId, userId) {
    db.prepare(`
        INSERT OR IGNORE INTO session_crew (session_id, user_id) VALUES (?, ?)
    `).run(sessionId, userId);
}

function isInSessionCrew(sessionId, userId) {
    return !!db.prepare(`
        SELECT 1 FROM session_crew WHERE session_id = ? AND user_id = ?
    `).get(sessionId, userId);
}

function getSessionCrew(sessionId) {
    return db.prepare(`
        SELECT user_id FROM session_crew WHERE session_id = ?
    `).all(sessionId).map(r => r.user_id);
}

module.exports = {
    classifyCategory,
    getActiveSession,
    sessionTracksHours,
    getStaleSessions,
    openSession,
    openOpsEntry,
    closeOpsEntry,
    closeSession,
    getOpsAttended,
    getUserHours,
    getMembersReachingHour,
    addToSessionCrew,
    isInSessionCrew,
    getSessionCrew,
};
