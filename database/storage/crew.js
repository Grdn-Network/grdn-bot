// database/storage/crew.js
const db = require('../db');

// CREW FUNCTIONS

function getAllCrew(guildId) {
        // Single-guild bot: guildId reserved for future multi-guild support
    const rows = db.prepare(`
        SELECT user_id, type, train_number, loco_type, preferred_name
        FROM registrations
        WHERE active = 1
    `).all();

    return rows.map(r => ({
        userId: r.user_id,
        type: r.type,
        trainNumber: r.train_number,
        locoType: r.loco_type ?? null,
        preferredName: r.preferred_name
    }));
}

function getCrewByUserId(guildId, userId) {
    const row = db.prepare(`
        SELECT user_id, type, train_number, loco_type, preferred_name
        FROM registrations
        WHERE user_id = ? AND active = 1
    `).get(userId);

    if (!row) return null;

    return {
        userId: row.user_id,
        type: row.type,
        trainNumber: row.train_number,
        locoType: row.loco_type ?? null,
        preferredName: row.preferred_name
    };
}

// CREW WRITE FUNCTIONS

function getCrewRaw(userId) {
    return db.prepare(`
        SELECT user_id, type, train_number, loco_type, preferred_name
        FROM registrations WHERE user_id = ? AND active = 1
    `).get(userId) || null;
}

function upsertCrew(userId, type, trainNumber, preferredName, locoType = null) {
    db.prepare(`
        INSERT INTO registrations (user_id, type, train_number, loco_type, preferred_name, active)
        VALUES (?, ?, ?, ?, ?, 1)
        ON CONFLICT(user_id) DO UPDATE SET
            type = excluded.type,
            train_number = excluded.train_number,
            loco_type = excluded.loco_type,
            preferred_name = excluded.preferred_name,
            active = 1
    `).run(userId, type, trainNumber, locoType, preferredName);
}

function removeCrew(userId) {
    db.prepare(`UPDATE registrations SET active = 0 WHERE user_id = ?`).run(userId);
}

function clearAllTrainNumbers() {
    db.prepare(`UPDATE registrations SET train_number = ''`).run();
}

function clearTrainNumber(userId) {
    db.prepare(`UPDATE registrations SET train_number = '' WHERE user_id = ?`).run(userId);
}

module.exports = {
    getAllCrew,
    getCrewByUserId,
    getCrewRaw,
    upsertCrew,
    removeCrew,
    clearAllTrainNumbers,
    clearTrainNumber,
};
