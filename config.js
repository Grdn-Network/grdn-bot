// config.js
const { PermissionFlagsBits } = require('discord.js');

module.exports = {
    // Channel IDs
    SETUP_CHANNEL_ID: '1474625317359452415',
    TRAIN_BOARD_CHANNEL_ID: '1477811143019069543',
    DISPATCH_CHANNEL_ID: '1477811143019069543',
    YARD_CHANNEL_ID: '1474695726008369194',
    CRASH_LOG_CHANNEL_ID: '1503194667255074846', //dvmp-command
    ADMIN_CHANNEL_ID: '1474624720073920563',
    OPS_CHAT_CHANNEL_ID: '1498270262632910868', // #ops-chat; in-game commands must run here
    OPS_CATEGORY_ID: '1474550973878767660',     // ops category; /session allowed anywhere under it

    // Role IDs
    ADMIN_ROLE: '1474625834798022828',
    DISPATCH_QUAL_ROLE: '1474628588568580146',
    HOST_ROLE: '1482790161174761542',
    DVMP_COMMAND_ROLE: '1503297126585860187', // dvmp-command — pseudo-admin

    // Roles allowed to perform staff actions
    STAFF_ROLES: [
        '1474625834798022828', // Admin
        '1474628588568580146', // Dispatch Qual
        '1482790161174761542', // Host
        '1503297126585860187', // DVMP Command
    ],

    // XFER allowed roles
    XFER_ROLES: [
        '1474625834798022828', // Admin
        '1474628588568580146', // Dispatch Qual
        '1503297126585860187', // DVMP Command
    ],

    NEWCOMER_ROLE: '1474628430149718141',

    // Crew Voice Channels — set this to the category ID where Crew VCs should be created
    CREW_VC_CATEGORY_ID: '1474550973878767660',

    // ── Security / anti-scam ────────────────────────────────────────────
    // Default on/off for the scanner at first run. /moderation stores a live
    // override in the DB, so you can toggle it without a restart.
    SCAM_MODERATION_ENABLED: true,

    // @lfg role, locked in Discord so only the bot can ping it; members use /lfg
    LFG_ROLE: '1478630839381135404',
    // Channel where /lfg is allowed (and where it posts)
    LFG_CHANNEL_ID: '1477113793099337779',
    // Minimum wait between a user's /lfg pings
    LFG_COOLDOWN_MS: 20 * 60 * 1000,

    // Channels where newcomers may post media without being flagged
    MEDIA_CHANNELS: [
        '1479265847716348097', // #media (DVMP)
        '1476901402038239262', // #off-topic (anything goes except NSFW)
    ],

    // Where scam alerts are posted, and which role gets pinged to review
    SCAM_ALERT_CHANNEL: '1474624720073920563', // #admin (== ADMIN_CHANNEL_ID)
    SCAM_ALERT_ROLE: '1474625834798022828',    // @Admin (== ADMIN_ROLE)

    // Staff are skipped by the scanner for now. Flip to false to include the
    // burst / mass-mention check for compromised staff accounts.
    STAFF_EXEMPT: true,

    // Timeout durations applied on medium / high confidence
    SCAM_TIMEOUT_SHORT_MS: 15 * 60 * 1000,      // medium
    SCAM_TIMEOUT_LONG_MS: 24 * 60 * 60 * 1000,  // high

    // Burst detection: the same message from one user appearing in this many
    // DISTINCT channels within the window escalates to high and deletes all copies.
    SCAM_BURST_WINDOW_MS: 60 * 1000,
    SCAM_BURST_THRESHOLD: 2,

    // "Member" role, earned after a first op. Not currently used by any
    // permission gate (preset editing is staff-only, see #10). Kept as a known
    // role ID. Some old invite links wrongly grant it alongside NEWCOMER, and
    // MEMBER_AUTOSTRIP can strip it from newcomers (still off for now).
    MEMBER_ROLE: '1474628279213228204',
    MEMBER_AUTOSTRIP: false,

    // ── Mod auto-sync (BETA) ────────────────────────────────────────────────
    // When on, GRDNConnect can POST the host's scanned mod list to /mod-sync,
    // which fills the "Auto Sync" preset (categorized). Off unless MOD_SYNC_BETA=true
    // is set in .env, so the whole beta is a no-op until deliberately enabled and
    // toggling it needs no edit to this tracked file. Roll back = remove that .env
    // line (or set it to anything but true) and restart.
    MOD_SYNC_BETA: process.env.MOD_SYNC_BETA === 'true',
    // Name of the preset the scan writes into. Inspect it with /viewmods.
    SYNC_PRESET_NAME: 'Auto Sync',

    // ── Ops session gating ──────────────────────────────────────────────────
    // The ops channels (OPS_CHAT_CHANNEL_ID and the voice channels under
    // OPS_CATEGORY_ID) open on /session start and close when the op ends.
    // 'lock' keeps them visible but no send / no connect; 'hide' also denies view.
    OPS_CLOSED_MODE: 'lock',
    // Start-of-op announcement ids. Each has an env override so the owner can point it
    // at a test channel/role in .env, then delete the line to go live.
    OPS_ANNOUNCE_CHANNEL_ID: process.env.OPS_ANNOUNCE_CHANNEL_ID || '1474625152594612376', // #dvmp-announcements
    DV_NOTIFIED_ROLE_ID:     process.env.DV_NOTIFIED_ROLE_ID     || '1476416405715816489', // @dv notified (default ops)
    DV_SPECOPS_ROLE_ID:      process.env.DV_SPECOPS_ROLE_ID      || '1573060727969947800', // @DV SpecOps, for GRDN SPEC OPS events
    // Test mode: render the announcement exactly as it will live, @dv notified and all,
    // but notify nobody. Set OPS_ANNOUNCE_SILENT=true in .env to rehearse, delete to go live.
    OPS_ANNOUNCE_SILENT: process.env.OPS_ANNOUNCE_SILENT === 'true',
    // #hosting, where the bot asks a host to name a new event's ping role.
    HOSTING_CHANNEL_ID:      process.env.HOSTING_CHANNEL_ID      || '1482777841497280542',
    // Only scheduled events whose title starts with one of these (case-insensitive) are
    // ops events: they get a ping role, the #hosting prompt and the session-event link.
    // Anything else (command meetings, other servers' events) is ignored entirely.
    OPS_EVENT_PREFIXES: ['GRDN OPS', 'GRDN SPEC OPS'],

    // Staff-gated slash commands hide from regular members via this default member
    // permission; the in-code role check still guards execution. Staff see them by
    // holding it (Admin via Administrator, Host and Command via Manage Events).
    STAFF_COMMAND_PERMISSIONS: PermissionFlagsBits.ManageEvents,
};
