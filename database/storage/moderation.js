// database/storage/moderation.js
const db = require('../db');

function addHeldMessage({ guildId, userId, channelId, content, attachments, tier, reason }) {
    const info = db.prepare(`
        INSERT INTO held_messages (guild_id, user_id, channel_id, content, attachments, tier, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(guildId, userId, channelId, content ?? '', JSON.stringify(attachments ?? []), tier, reason ?? '', Date.now());
    return info.lastInsertRowid;
}

function getHeldMessage(id) {
    const row = db.prepare(`SELECT * FROM held_messages WHERE id = ?`).get(id);
    if (!row) return null;
    return { ...row, attachments: JSON.parse(row.attachments || '[]') };
}

function deleteHeldMessage(id) {
    db.prepare(`DELETE FROM held_messages WHERE id = ?`).run(id);
}

function getSetting(key, fallback = null) {
    const row = db.prepare(`SELECT value FROM bot_settings WHERE key = ?`).get(key);
    return row ? row.value : fallback;
}

function setSetting(key, value) {
    db.prepare(`
        INSERT INTO bot_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, String(value));
}

// Returns true/false if the toggle has been set, or null if never set
// (so callers can fall back to the config default).
function isModerationEnabled() {
    const v = getSetting('moderation_enabled', null);
    return v === null ? null : v === '1';
}

function setModerationEnabled(on) {
    setSetting('moderation_enabled', on ? '1' : '0');
}

function createPurge({ guildId, targetId, targetTag, moderatorId, moderatorTag, reason }) {
    const info = db.prepare(`
        INSERT INTO purges (guild_id, target_id, target_tag, moderator_id, moderator_tag, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(guildId ?? null, targetId, targetTag ?? null, moderatorId ?? null, moderatorTag ?? null, reason ?? null, Date.now());
    return info.lastInsertRowid;
}

function recordPurgedMessage(purgeId, { channelId, channelName, content, attachments, msgCreatedAt }) {
    db.prepare(`
        INSERT INTO purged_messages (purge_id, channel_id, channel_name, content, attachments, msg_created_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(purgeId, channelId ?? null, channelName ?? null, content ?? '', JSON.stringify(attachments ?? []), msgCreatedAt ?? null);
}

function finalizePurge(purgeId, { deletedCount, channelsAffected }) {
    db.prepare(`UPDATE purges SET deleted_count = ?, channels_affected = ? WHERE id = ?`)
      .run(deletedCount ?? 0, channelsAffected ?? 0, purgeId);
}

function getPurgeById(id) {
    return db.prepare(`SELECT * FROM purges WHERE id = ?`).get(id) || null;
}

function getLatestPurgeForUser(targetId) {
    return db.prepare(`SELECT * FROM purges WHERE target_id = ? ORDER BY created_at DESC LIMIT 1`).get(targetId) || null;
}

function getPurgeMessages(purgeId) {
    return db.prepare(`SELECT * FROM purged_messages WHERE purge_id = ? ORDER BY id ASC`).all(purgeId)
        .map(r => ({ ...r, attachments: JSON.parse(r.attachments || '[]') }));
}

function listRecentPurges(limit = 10) {
    return db.prepare(`SELECT * FROM purges ORDER BY created_at DESC LIMIT ?`).all(limit);
}

function getPurgesOlderThan(days) {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    return db.prepare(`SELECT id FROM purges WHERE created_at < ?`).all(cutoff).map(r => r.id);
}

function deletePurge(id) {
    db.prepare(`DELETE FROM purged_messages WHERE purge_id = ?`).run(id);
    db.prepare(`DELETE FROM purges WHERE id = ?`).run(id);
}

module.exports = {
    addHeldMessage,
    getHeldMessage,
    deleteHeldMessage,
    getSetting,
    setSetting,
    isModerationEnabled,
    setModerationEnabled,
    createPurge,
    recordPurgedMessage,
    finalizePurge,
    getPurgeById,
    getLatestPurgeForUser,
    getPurgeMessages,
    listRecentPurges,
    getPurgesOlderThan,
    deletePurge,
};
