// database/storage/opsGate.js
const db = require('../db');

// OPS CHANNEL GATE SNAPSHOT

function getOpsGateSnapshot(guildId) {
    const row = db.prepare(`SELECT data FROM ops_gate_snapshot WHERE guild_id = ?`).get(guildId);
    return row ? JSON.parse(row.data) : null;
}

function setOpsGateSnapshot(guildId, data) {
    db.prepare(`
        INSERT INTO ops_gate_snapshot (guild_id, data, created_at)
        VALUES (?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET data = excluded.data, created_at = excluded.created_at
    `).run(guildId, JSON.stringify(data), Date.now());
}

function clearOpsGateSnapshot(guildId) {
    db.prepare(`DELETE FROM ops_gate_snapshot WHERE guild_id = ?`).run(guildId);
}

function getOpsLockNoticeId(guildId) {
    const row = db.prepare(`SELECT message_id FROM ops_lock_notice WHERE guild_id = ?`).get(guildId);
    return row ? row.message_id : null;
}

function setOpsLockNoticeId(guildId, messageId) {
    db.prepare(`
        INSERT INTO ops_lock_notice (guild_id, message_id, created_at)
        VALUES (?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET message_id = excluded.message_id, created_at = excluded.created_at
    `).run(guildId, messageId, Date.now());
}

function clearOpsLockNotice(guildId) {
    db.prepare(`DELETE FROM ops_lock_notice WHERE guild_id = ?`).run(guildId);
}

module.exports = {
    getOpsGateSnapshot,
    setOpsGateSnapshot,
    clearOpsGateSnapshot,
    getOpsLockNoticeId,
    setOpsLockNoticeId,
    clearOpsLockNotice,
};
