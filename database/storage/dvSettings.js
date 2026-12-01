// database/storage/dvSettings.js
const db = require('../db');
const { isTunnelUrl } = require('../../utils/hostConnect');

// DV SETTINGS

function getDvBaseUrl() {
    const row = db.prepare(`SELECT dv_url FROM dv_settings WHERE id = 1`).get();
    const url = row?.dv_url ? row.dv_url.replace(/\/$/, '') : null; // strip trailing slash
    return isTunnelUrl(url) ? url : null;
}

function setDvUrl(url) {
    if (!isTunnelUrl(url)) {
        console.warn('[DV] Refused to save a non-tunnel host URL');
        return;
    }
    db.prepare(`UPDATE dv_settings SET dv_url = ?, dv_host = NULL, dv_port = NULL WHERE id = 1`).run(url);
}

module.exports = {
    getDvBaseUrl,
    setDvUrl,
};
