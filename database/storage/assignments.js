// database/storage/assignments.js
const db = require('../db');

// ASSIGNMENT FUNCTIONS

function getAssignmentByTrain(guildId, trainNumber) {
    return db.prepare(`
        SELECT dep, des, trk, job, rmk, timestamp
        FROM assignments
        WHERE guild_id = ? AND train_number = ?
    `).get(guildId, trainNumber) || null;
}

function setAssignment(guildId, trainNumber, data) {
    db.prepare(`
        INSERT INTO assignments (guild_id, train_number, dep, des, trk, job, rmk, timestamp)
        VALUES (@guild_id, @train_number, @dep, @des, @trk, @job, @rmk, @timestamp)
        ON CONFLICT(guild_id, train_number) DO UPDATE SET
            dep = excluded.dep,
            des = excluded.des,
            trk = excluded.trk,
            job = excluded.job,
            rmk = excluded.rmk,
            timestamp = excluded.timestamp
    `).run({
        guild_id: guildId,
        train_number: trainNumber,
        dep: data.dep,
        des: data.des,
        trk: data.trk,
        job: data.job,
        rmk: data.rmk,
        timestamp: data.timestamp
    });
}

// ASSIGNMENT DELETE

function deleteAssignment(guildId, trainNumber) {
    db.prepare(`
        DELETE FROM assignments WHERE guild_id = ? AND train_number = ?
    `).run(guildId, trainNumber);
}

function clearAllAssignments(guildId) {
    db.prepare(`DELETE FROM assignments WHERE guild_id = ?`).run(guildId);
}

module.exports = {
    getAssignmentByTrain,
    setAssignment,
    deleteAssignment,
    clearAllAssignments,
};
