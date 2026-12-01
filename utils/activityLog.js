// utils/activityLog.js
// Central activity log. Every command, button, and modal that runs through
// interactionHandler is recorded here with the person who ran it and the
// arguments they passed, so any action can be traced back to a user.
//
// Recording is silent and must never interrupt the interaction it is logging,
// so every function here swallows its own errors.
//
// Read side: /activity (admin only).

const db = require('../database/db');
const loggingConfig = require('../config/logging.json');

const DETAIL_MAX = 500;
const ERROR_MAX  = 500;

// Live feed settings. Lines are batched into one message every FLUSH_MS so a
// busy op cannot outrun Discord's per-channel rate limit (roughly 5 messages
// per 5 seconds). Nothing is dropped, it just arrives grouped.
const FLUSH_MS    = 3000;
const MESSAGE_MAX = 1900;

let queue        = [];
let flushTimer   = null;
let mirrorClient = null;

// Feed target. Set activityChannel in config/logging.json to split the feed out
// of the main log channel; otherwise it rides along with the other logs.
function feedChannelId() {
    return loggingConfig.activityChannel || loggingConfig.logChannel || null;
}

function record(entry) {
    try {
        db.prepare(`
            INSERT INTO activity_log
                (ts, guild_id, user_id, user_tag, kind, name, detail, channel_id, status, error)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            Date.now(),
            entry.guildId ?? null,
            entry.userId,
            entry.userTag ?? null,
            entry.kind,
            entry.name,
            entry.detail ? String(entry.detail).slice(0, DETAIL_MAX) : null,
            entry.channelId ?? null,
            entry.status,
            entry.error ? String(entry.error).slice(0, ERROR_MAX) : null,
        );
    } catch (err) {
        console.error('[activityLog] record failed:', err.message);
    }
}

function formatLine(entry) {
    const when = `<t:${Math.floor(Date.now() / 1000)}:T>`;
    const what = entry.kind === 'command' ? `\`/${entry.name}\`` : `\`${entry.name}\``;
    let line = `${when} <@${entry.userId}> ${what}`;
    if (entry.detail)     line += ` \`${String(entry.detail).slice(0, 200)}\``;
    if (entry.channelId)  line += ` in <#${entry.channelId}>`;
    if (entry.status !== 'ok') line += ` ⚠️ ${String(entry.error ?? entry.status).slice(0, 120)}`;
    return line;
}

function mirror(client, entry) {
    try {
        if (!feedChannelId()) return;
        mirrorClient = client;
        queue.push(formatLine(entry));
        if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
    } catch (err) {
        console.error('[activityLog] mirror failed:', err.message);
    }
}

function flush() {
    flushTimer = null;
    try {
        const id      = feedChannelId();
        const channel = mirrorClient?.channels?.cache?.get(id);
        if (!channel || queue.length === 0) { queue = []; return; }

        const batches = [];
        let current = '';
        for (const line of queue) {
            const piece = current === '' ? line : `\n${line}`;
            if (current.length + piece.length > MESSAGE_MAX) {
                batches.push(current);
                current = line;
            } else {
                current += piece;
            }
        }
        if (current) batches.push(current);
        queue = [];

        for (const content of batches) {
            // parse: [] renders the mentions as names without pinging anyone.
            channel.send({ content, allowedMentions: { parse: [] } })
                .catch(err => console.error('[activityLog] feed send failed:', err.message));
        }
    } catch (err) {
        queue = [];
        console.error('[activityLog] flush failed:', err.message);
    }
}

function capture(client, entry) {
    record(entry);
    mirror(client, entry);
}

// Common Discord API and interaction error codes in plain text, so the feed line reads
// in English instead of a raw gateway message.
const DISCORD_ERROR_TEXT = {
    10062: "replied after Discord's 3-second limit; the command may still have run",
    40060: 'interaction was already answered',
    10008: 'the target message no longer exists',
    10003: 'the target channel no longer exists',
    50001: 'the bot lacks access to that channel',
    50013: 'the bot is missing a permission for this action',
    50035: 'Discord rejected the message (invalid or too long)',
};

// Plain-text description of an error for the feed line; falls back to the raw message.
function explainError(err) {
    try {
        const code = err?.code;
        if (code !== undefined && DISCORD_ERROR_TEXT[code]) return `${code}: ${DISCORD_ERROR_TEXT[code]}`;
        return err?.message ?? String(err);
    } catch {
        return String(err);
    }
}

function describeOptions(interaction) {
    try {
        const parts = [];
        const walk = (opts) => {
            for (const o of opts ?? []) {
                if (o.options?.length) {
                    parts.push(o.name);
                    walk(o.options);
                } else if (o.value !== undefined && o.value !== null) {
                    parts.push(`${o.name}:${o.value}`);
                } else {
                    parts.push(o.name);
                }
            }
        };
        walk(interaction.options?.data);
        return parts.join(' ') || null;
    } catch {
        return null;
    }
}

function describeModalFields(interaction) {
    try {
        const parts = [];
        for (const row of interaction.fields?.fields?.values?.() ?? []) {
            parts.push(`${row.customId}:${row.value}`);
        }
        return parts.join(' ') || null;
    } catch {
        return null;
    }
}

function query({ userId, name, limit = 15 } = {}) {
    try {
        const where = [];
        const args  = [];
        if (userId) { where.push('user_id = ?'); args.push(userId); }
        if (name)   { where.push('name LIKE ?'); args.push(`%${name}%`); }
        const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
        args.push(Math.max(1, Math.min(limit, 25)));
        return db.prepare(`
            SELECT * FROM activity_log ${clause} ORDER BY ts DESC LIMIT ?
        `).all(...args);
    } catch (err) {
        console.error('[activityLog] query failed:', err.message);
        return [];
    }
}

module.exports = { capture, record, describeOptions, describeModalFields, query, explainError };
