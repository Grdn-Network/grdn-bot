// modals/eventRoleName.js
// Submit of the #hosting "Event ping role" modal. Re-checks the caller, creates or
// reuses a role named by the code (refusing a code that collides with a non-event
// role), binds every event sharing this event's title, backfills Interested
// subscribers, appends " [CODE]" to each title (audit-logged), and clears the prompt.

const storage = require('../database/storage');
const { hasAnyRole } = require('../utils/permissions');
const { ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE } = require('../config');
const {
    isValidCode, resolveOrCreateRole, backfillRole, renameEventWithCode, logRename,
} = require('../utils/eventRoles');

module.exports = {
    matches: (id) => id.startsWith('eventrole:name:'),

    async execute(interaction) {
        // The button checked this too; re-check on submit so the handler never trusts
        // its own customId alone.
        if (!hasAnyRole(interaction.member, [ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE])) {
            return interaction.reply({ content: '❌ Only Host, DVMP Command or Admin can set this.', flags: 64 });
        }

        const code = (interaction.fields.getTextInputValue('code') || '').trim().toUpperCase();
        if (!isValidCode(code)) {
            return interaction.reply({ content: '❌ The code must be 2 to 6 letters or numbers, and not HERE or EVERYONE.', flags: 64 });
        }

        const eventId = interaction.customId.split(':')[2];
        await interaction.deferReply({ flags: 64 });

        const guild = interaction.guild;
        const all = [...(await guild.scheduledEvents.fetch()).values()];
        const target = all.find(e => e.id === eventId);
        if (!target) return interaction.editReply({ content: '❌ That event no longer exists.' });

        const role = await resolveOrCreateRole(guild, code);
        if (!role) {
            return interaction.editReply({
                content: `❌ **${code}** matches an existing role that isn't an event role. Pick another code.`,
            });
        }

        const title = target.name;
        const events = all.filter(e => e.name === title);
        let added = 0, failed = 0, renamed = 0, tooLong = 0;
        for (const event of events) {
            storage.bindEventRole(event.id, role.id, role.name);
            const b = await backfillRole(guild, event, role);
            added += b.added; failed += b.failed;
            const r = await renameEventWithCode(event, code);
            if (r.renamed) { renamed++; logRename(interaction.client, interaction.user, r.oldName, r.newName); }
            else if (r.reason === 'name too long') tooLong++;
        }
        storage.clearTitlePrompted(title);
        // Clear the prompt's buttons so a second click can't re-bind or overwrite.
        await interaction.message?.edit({ components: [] }).catch(() => {});

        let msg = `✅ Bound ${events.length} event${events.length === 1 ? '' : 's'} to **${role.name}**. ` +
            `Added ${added} member${added === 1 ? '' : 's'}`;
        if (failed) msg += `, ${failed} failed`;
        msg += '.';
        if (renamed) msg += ` Renamed ${renamed} title${renamed === 1 ? '' : 's'} to end with [${code}].`;
        if (tooLong) msg += ` ${tooLong === 1 ? 'One title was' : `${tooLong} titles were`} left unrenamed (would exceed Discord's 100-character limit).`;
        await interaction.editReply({ content: msg });
    },
};
