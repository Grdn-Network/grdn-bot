// database/storage/stats.js
const db = require('../db');

// STATS FUNCTIONS

function getRegistrationByTrainNumber(trainNumber) {
    const row = db.prepare(`
        SELECT user_id, type, train_number, loco_type, preferred_name
        FROM registrations
        WHERE train_number = ? AND active = 1
        ORDER BY rowid DESC LIMIT 1
    `).get(trainNumber);
    if (!row) return null;
    return {
        userId: row.user_id,
        type: row.type,
        trainNumber: row.train_number,
        locoType: row.loco_type ?? null,
        preferredName: row.preferred_name,
    };
}

function getHubStations() {
    const row = db.prepare(`SELECT hub_stations FROM dispatch_settings WHERE id = 1`).get();
    try {
        const parsed = JSON.parse(row?.hub_stations ?? '["MF","HB"]');
        return Array.isArray(parsed) ? parsed.map(s => String(s).toUpperCase()) : ['MF', 'HB'];
    } catch {
        return ['MF', 'HB'];
    }
}

function setHubStations(hubArray) {
    db.prepare(`UPDATE dispatch_settings SET hub_stations = ? WHERE id = 1`).run(JSON.stringify(hubArray));
}

// dispatch_settings.interchange_mode is unused but kept: dropping a column rewrites the table.

function setSessionOpsMode(sessionId, mode) {
    db.prepare(`UPDATE ops_sessions SET ops_mode = ? WHERE id = ?`).run(mode, sessionId);
}

function getSessionOpsMode(sessionId) {
    const row = db.prepare(`SELECT ops_mode FROM ops_sessions WHERE id = ?`).get(sessionId);
    return row?.ops_mode ?? 'standard';
}

function getLastCompletedSession(guildId) {
    return db.prepare(`
        SELECT * FROM ops_sessions
        WHERE guild_id = ? AND ended_at IS NOT NULL
        ORDER BY ended_at DESC LIMIT 1
    `).get(guildId) || null;
}

function recordJobCompletion({ sessionId, userId, jobId, jobType, departure, destination, carCount, cargo, wage, legType }) {
    const now = Date.now();

    db.prepare(`
        INSERT INTO job_completions
            (session_id, user_id, job_id, job_type, departure, destination, car_count, cargo, wage, leg_type, completed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        sessionId, userId, jobId,
        jobType     || null,
        departure   || null,
        destination || null,
        carCount    || 0,
        cargo       || null,
        wage        || 0,
        legType     || null,
        now,
    );

    // Map leg_type to the matching counter column
    const legCol = {
        local:        'local_deliveries',
        hub_inbound:  'hub_inbound',
        hub_outbound: 'hub_outbound',
        interchange:  'interchange',
    }[legType] ?? 'local_deliveries';

    // Upsert session stats
    db.prepare(`
        INSERT INTO user_session_stats (session_id, user_id, jobs_completed, ${legCol})
        VALUES (?, ?, 1, 1)
        ON CONFLICT(session_id, user_id) DO UPDATE SET
            jobs_completed = jobs_completed + 1,
            ${legCol}      = ${legCol} + 1
    `).run(sessionId, userId);

    // Upsert lifetime stats
    db.prepare(`
        INSERT INTO user_lifetime_stats (user_id, jobs_completed, ${legCol}, updated_at)
        VALUES (?, 1, 1, ?)
        ON CONFLICT(user_id) DO UPDATE SET
            jobs_completed = jobs_completed + 1,
            ${legCol}      = ${legCol} + 1,
            updated_at     = excluded.updated_at
    `).run(userId, now);
}

function addCarMiles(sessionId, userId, carMiles) {
    const now = Date.now();

    db.prepare(`
        INSERT INTO user_session_stats (session_id, user_id, car_miles)
        VALUES (?, ?, ?)
        ON CONFLICT(session_id, user_id) DO UPDATE SET
            car_miles = car_miles + excluded.car_miles
    `).run(sessionId, userId, carMiles);

    db.prepare(`
        INSERT INTO user_lifetime_stats (user_id, car_miles, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
            car_miles  = car_miles + excluded.car_miles,
            updated_at = excluded.updated_at
    `).run(userId, carMiles, now);
}

function getSessionStats(sessionId) {
    return db.prepare(`
        SELECT user_id, car_miles, jobs_completed, local_deliveries, hub_inbound, hub_outbound, interchange
        FROM user_session_stats
        WHERE session_id = ?
    `).all(sessionId);
}

function getUserLifetimeStats(userId) {
    return db.prepare(`
        SELECT car_miles, jobs_completed, local_deliveries, hub_inbound, hub_outbound, interchange
        FROM user_lifetime_stats
        WHERE user_id = ?
    `).get(userId) || null;
}

function getAllLifetimeStats() {
    return db.prepare(`
        SELECT user_id, car_miles, jobs_completed, local_deliveries, hub_inbound, hub_outbound, interchange
        FROM user_lifetime_stats
        ORDER BY car_miles DESC
    `).all();
}

module.exports = {
    getRegistrationByTrainNumber,
    getHubStations,
    setHubStations,
    setSessionOpsMode,
    getSessionOpsMode,
    getLastCompletedSession,
    recordJobCompletion,
    addCarMiles,
    getSessionStats,
    getUserLifetimeStats,
    getAllLifetimeStats,
};
