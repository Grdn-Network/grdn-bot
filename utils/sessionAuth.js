// utils/sessionAuth.js
// Per-session host token for GRDNConnect -> bot requests. One token per session opens
// every endpoint; clients never call the bot directly, they relay through the host.
// In-memory by design: a restart drops it and the next config push mints a fresh one.
const crypto = require('crypto');

// Only one ops session runs at a time per server, so one token is enough.
// Map of token -> role.
let tokens = new Map();

// Mint a fresh host token, replacing any previous one.
function mintTokens() {
    const hostToken = crypto.randomBytes(24).toString('hex');
    tokens = new Map([[hostToken, 'host']]);
    return { hostToken };
}

// 'host', or null when the token is unknown or absent.
function roleOf(token) {
    if (typeof token !== 'string' || token.length === 0) return null;
    return tokens.get(token) ?? null;
}

// The live host token, or null with no session (or after a bot restart).
function currentTokens() {
    for (const [token, role] of tokens) {
        if (role === 'host') return { hostToken: token };
    }
    return { hostToken: null };
}

// Drop the token. Call on session end.
function clear() {
    tokens = new Map();
}

module.exports = { mintTokens, roleOf, currentTokens, clear };
