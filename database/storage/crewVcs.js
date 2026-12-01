// database/storage/crewVcs.js
const db = require('../db');

// CREW VOICE CHANNELS

function addCrewVC(guildId, channelId, crewNumber) {
    db.prepare(`
        INSERT INTO crew_vcs (channel_id, guild_id, crew_number, created_at)
        VALUES (?, ?, ?, ?)
    `).run(channelId, guildId, crewNumber, Date.now());
}

function removeCrewVC(channelId) {
    db.prepare(`DELETE FROM crew_vcs WHERE channel_id = ?`).run(channelId);
}

function getCrewVCs(guildId) {
    return db.prepare(`
        SELECT channel_id, crew_number FROM crew_vcs
        WHERE guild_id = ? ORDER BY crew_number
    `).all(guildId);
}

function getCrewVCByChannel(channelId) {
    return db.prepare(`
        SELECT channel_id, guild_id, crew_number FROM crew_vcs WHERE channel_id = ?
    `).get(channelId) || null;
}

function clearAllCrewVCs(guildId) {
    db.prepare(`DELETE FROM crew_vcs WHERE guild_id = ?`).run(guildId);
}

module.exports = {
    addCrewVC,
    removeCrewVC,
    getCrewVCs,
    getCrewVCByChannel,
    clearAllCrewVCs,
};
