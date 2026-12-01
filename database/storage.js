// database/storage.js
// Creates this layer's tables, then re-exports the area modules under
// database/storage/ so callers keep requiring ./database/storage unchanged.
const db = require('./db');

 = require('../utils/hostConnect');

// Ensure required tables exist

// Held messages: scam-scanner captures removed content here so an admin can
// reinstate it (undo delete + timeout) with one click.
db.prepare(`
    CREATE TABLE IF NOT EXISTS held_messages (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id    TEXT NOT NULL,
        user_id     TEXT NOT NULL,
        channel_id  TEXT NOT NULL,
        content     TEXT,
        attachments TEXT,
        tier        TEXT NOT NULL,
        reason      TEXT,
        created_at  INTEGER NOT NULL
    )
`).run();

// Generic key/value settings, used for the live moderation toggle, etc.
db.prepare(`
    CREATE TABLE IF NOT EXISTS bot_settings (
        key   TEXT PRIMARY KEY,
        value TEXT
    )
`).run();

// Purge forensics: record what a purge/ban removed so an admin can review it later.
db.prepare(`
    CREATE TABLE IF NOT EXISTS purges (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id          TEXT,
        target_id         TEXT NOT NULL,
        target_tag        TEXT,
        moderator_id      TEXT,
        moderator_tag     TEXT,
        deleted_count     INTEGER NOT NULL DEFAULT 0,
        channels_affected INTEGER NOT NULL DEFAULT 0,
        reason            TEXT,
        created_at        INTEGER NOT NULL
    )
`).run();

db.prepare(`
    CREATE TABLE IF NOT EXISTS purged_messages (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        purge_id       INTEGER NOT NULL,
        channel_id     TEXT,
        channel_name   TEXT,
        content        TEXT,
        attachments    TEXT,
        msg_created_at INTEGER
    )
`).run();

// Steam link table: maps Steam ID64 → Discord user ID (one-time link, permanent)
db.prepare(`
    CREATE TABLE IF NOT EXISTS steam_links (
        steam_id   TEXT PRIMARY KEY,
        discord_id TEXT NOT NULL,
        linked_at  INTEGER NOT NULL
    )
`).run();

// One Steam link per Discord account. If old duplicates exist, log them and skip
// the index so a bad row can't stop the bot from starting. Clean them up by hand
// and restart to enforce it.
const dupSteamLinks = db.prepare(`
    SELECT discord_id, GROUP_CONCAT(steam_id, ', ') AS steam_ids
    FROM steam_links GROUP BY discord_id HAVING COUNT(*) > 1
`).all();

if (dupSteamLinks.length) {
    for (const d of dupSteamLinks)
        console.warn(`[SteamLink] Discord ${d.discord_id} has more than one Steam link: ${d.steam_ids}`);
    console.warn('[SteamLink] One-link-per-account index NOT applied until these are fixed.');
}

 else {
    db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_steam_links_discord ON steam_links (discord_id)`).run();
}

// Ops channel gate: the pre-close permission snapshot per guild, so opening the ops
// channels restores them exactly. A row here means the channels are currently closed.
db.prepare(`
    CREATE TABLE IF NOT EXISTS ops_gate_snapshot (
        guild_id   TEXT PRIMARY KEY,
        data       TEXT NOT NULL,
        created_at INTEGER NOT NULL
    )
`).run();

// The #ops-chat lock notice: the id of the "comms offline" message posted when the
// gate closes, so opening can delete it and a repeat close can tell it is already up.
db.prepare(`
    CREATE TABLE IF NOT EXISTS ops_lock_notice (
        guild_id   TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
    )
`).run();

// Event ping roles: maps a scheduled-event id to the role pinged for that event.
// Several events (a recurring one, or same-title one-offs) can map to one role.
db.prepare(`
    CREATE TABLE IF NOT EXISTS event_roles (
        event_id   TEXT PRIMARY KEY,
        role_id    TEXT,
        role_name  TEXT,
        created_at INTEGER NOT NULL
    )
`).run();

// Titles already asked about in #hosting but not yet answered, so a restart does not
// re-prompt an ignored event. Cleared when the title is answered.
db.prepare(`
    CREATE TABLE IF NOT EXISTS event_prompts (
        title      TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
    )
`).run();

// Assignments table (train → assignment info)
db.prepare(`
    CREATE TABLE IF NOT EXISTS assignments (
        guild_id TEXT,
        train_number TEXT,
        dep TEXT,
        des TEXT,
        trk TEXT,
        job TEXT,
        rmk TEXT,
        timestamp INTEGER,
        PRIMARY KEY (guild_id, train_number)
    )
`).run();

// Train Board message ID table
db.prepare(`
    CREATE TABLE IF NOT EXISTS train_board (
        guild_id TEXT PRIMARY KEY,
        message_id TEXT
    )
`).run();

const moderation = require('./storage/moderation');
const crew = require('./storage/crew');
const assignments = require('./storage/assignments');
const trainBoard = require('./storage/trainBoard');
const steamLinks = require('./storage/steamLinks');
const opsGate = require('./storage/opsGate');
const eventRoles = require('./storage/eventRoles');
const dvSettings = require('./storage/dvSettings');
const ops = require('./storage/ops');
const crewVcs = require('./storage/crewVcs');
const stats = require('./storage/stats');

module.exports = {
    ...moderation,
    ...crew,
    ...assignments,
    ...trainBoard,
    ...steamLinks,
    ...opsGate,
    ...eventRoles,
    ...dvSettings,
    ...ops,
    ...crewVcs,
    ...stats,
};
