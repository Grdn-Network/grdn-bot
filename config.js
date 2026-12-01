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
    DVMP_COMMAND_ROLE: '1503297126585860187', // dvmp-command: pseudo-admin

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

    CREW_VC_CATEGORY_ID: '1474550973878767660', // category Crew VCs are created under

    // Scanner default at first run; /moderation stores a live override in the DB.
    SCAM_MODERATION_ENABLED: true,

    LFG_ROLE: '1478630839381135404',       // locked in Discord, pinged only via /lfg
    LFG_CHANNEL_ID: '1477113793099337779', // where /lfg is allowed and posts
    LFG_COOLDOWN_MS: 20 * 60 * 1000,

    // Channels where newcomers may post media without being flagged
    MEDIA_CHANNELS: [
        '1479265847716348097', // #media (DVMP)
        '1476901402038239262', // #off-topic (anything goes except NSFW)
    ],

    // Where scam alerts are posted, and which role gets pinged to review
    SCAM_ALERT_CHANNEL: '1474624720073920563', // #admin (== ADMIN_CHANNEL_ID)
    SCAM_ALERT_ROLE: '1474625834798022828',    // @Admin (== ADMIN_ROLE)

    // Scanner skips staff. Flip to false to include the burst check for compromised staff.
    STAFF_EXEMPT: true,

    SCAM_TIMEOUT_SHORT_MS: 15 * 60 * 1000,      // medium confidence
    SCAM_TIMEOUT_LONG_MS: 24 * 60 * 60 * 1000,  // high confidence

    // Same message in this many distinct channels within the window escalates to high.
    SCAM_BURST_WINDOW_MS: 60 * 1000,
    SCAM_BURST_THRESHOLD: 2,

    // Earned after a first op. Not gated on by anything; kept as a known role id.
    // MEMBER_AUTOSTRIP can strip it from newcomers (off for now).
    MEMBER_ROLE: '1474628279213228204',
    MEMBER_AUTOSTRIP: false,

    // Mod auto-sync beta: host POSTs scanned mods to /mod-sync, filling the Auto Sync
    // preset. Off unless MOD_SYNC_BETA=true in .env.
    MOD_SYNC_BETA: process.env.MOD_SYNC_BETA === 'true',
    SYNC_PRESET_NAME: 'Auto Sync',

    // Ops channels open on /session start and close on end. 'lock' = visible but no
    // send/connect; 'hide' also denies view.
    OPS_CLOSED_MODE: 'lock',
    // Announcement ids; each has an .env override to point at a test channel/role.
    OPS_ANNOUNCE_CHANNEL_ID: process.env.OPS_ANNOUNCE_CHANNEL_ID || '1474625152594612376', // #dvmp-announcements
    DV_NOTIFIED_ROLE_ID:     process.env.DV_NOTIFIED_ROLE_ID     || '1476416405715816489', // @dv notified (default ops)
    DV_SPECOPS_ROLE_ID:      process.env.DV_SPECOPS_ROLE_ID      || '1573060727969947800', // @DV SpecOps (GRDN SPEC OPS)
    // Render the announcement live but ping nobody. Set OPS_ANNOUNCE_SILENT=true to rehearse.
    OPS_ANNOUNCE_SILENT: process.env.OPS_ANNOUNCE_SILENT === 'true',
    HOSTING_CHANNEL_ID:      process.env.HOSTING_CHANNEL_ID      || '1482777841497280542', // #hosting
    // Only events whose title starts with one of these are ops events.
    OPS_EVENT_PREFIXES: ['GRDN OPS', 'GRDN SPEC OPS'],

    // Staff-gated slash commands hide from regular members via this default member
    // permission; the in-code role check still guards execution. Staff see them by
    // holding it (Admin via Administrator, Host and Command via Manage Events).
    STAFF_COMMAND_PERMISSIONS: PermissionFlagsBits.ManageEvents,
};
