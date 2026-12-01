// database/storage/eventRoles.js
const db = require('../db');

// EVENT PING ROLES

function getEventRole(eventId) {
    const row = db.prepare(`SELECT role_id, role_name FROM event_roles WHERE event_id = ?`).get(eventId);
    return row ? { roleId: row.role_id, roleName: row.role_name } : null;
}

// First binding whose role name matches (case-insensitive), so a name can be reused.
function getEventRoleByName(name) {
    const row = db.prepare(`SELECT role_id, role_name FROM event_roles WHERE role_name = ? COLLATE NOCASE LIMIT 1`).get(name);
    return row ? { roleId: row.role_id, roleName: row.role_name } : null;
}

function bindEventRole(eventId, roleId, roleName) {
    db.prepare(`
        INSERT INTO event_roles (event_id, role_id, role_name, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(event_id) DO UPDATE SET
            role_id    = excluded.role_id,
            role_name  = excluded.role_name,
            created_at = excluded.created_at
    `).run(eventId, roleId, roleName, Date.now());
}

function allEventRoleBindings() {
    return db.prepare(`SELECT event_id, role_id, role_name FROM event_roles`).all();
}

// Remove a single event's binding row (event ended, was deleted, or no longer exists).
function deleteEventRole(eventId) {
    db.prepare(`DELETE FROM event_roles WHERE event_id = ?`).run(eventId);
}

function isTitlePrompted(title) {
    return !!db.prepare(`SELECT 1 FROM event_prompts WHERE title = ?`).get(title);
}

function markTitlePrompted(title) {
    db.prepare(`INSERT OR IGNORE INTO event_prompts (title, created_at) VALUES (?, ?)`).run(title, Date.now());
}

function clearTitlePrompted(title) {
    db.prepare(`DELETE FROM event_prompts WHERE title = ?`).run(title);
}

module.exports = {
    getEventRole,
    getEventRoleByName,
    bindEventRole,
    allEventRoleBindings,
    deleteEventRole,
    isTitlePrompted,
    markTitlePrompted,
    clearTitlePrompted,
};
