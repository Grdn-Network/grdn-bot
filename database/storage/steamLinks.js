// database/storage/steamLinks.js
const db = require('../db');

// STEAM LINK FUNCTIONS

function getSteamLink(steamId) {
    const row = db.prepare(`SELECT discord_id FROM steam_links WHERE steam_id = ?`).get(String(steamId));
    return row ? { discordId: row.discord_id } : null;
}

function getSteamLinkByDiscord(discordId) {
    const row = db.prepare(`SELECT steam_id FROM steam_links WHERE discord_id = ?`).get(discordId);
    return row ? { steamId: row.steam_id } : null;
}

function setSteamLink(steamId, discordId) {
    db.prepare(`
        INSERT INTO steam_links (steam_id, discord_id, linked_at)
        VALUES (?, ?, ?)
        ON CONFLICT(steam_id) DO UPDATE SET
            discord_id = excluded.discord_id,
            linked_at  = excluded.linked_at
    `).run(String(steamId), discordId, Date.now());
}

function unlinkSteamByDiscord(discordId) {
    const row = db.prepare(`SELECT steam_id FROM steam_links WHERE discord_id = ?`).get(discordId);
    if (!row) return null;
    db.prepare(`DELETE FROM steam_links WHERE discord_id = ?`).run(discordId);
    return { steamId: row.steam_id };
}

module.exports = {
    getSteamLink,
    getSteamLinkByDiscord,
    setSteamLink,
    unlinkSteamByDiscord,
};
