// modals/eventRoleName.js
// Submit of the #hosting "Event ping role" modal. Creates or reuses a role named by
// the code, binds every event sharing this event's title, backfills Interested
// subscribers, appends " [CODE]" to each title, and audit-logs the renames.

const storage = require('../database/storage');
const {
    isValidCode, resolveOrCreateRole, backfillRole, renameEventWithCode, logRename,
} = require('../utils/eventRoles');

module.exports = {
    matches: (id) => id.startsWith('eventrole:name:'),

    async execute(interaction) {
        const code = (interaction.fields.getTextInputValue('code') || '').trim().toUpperCase();
        if (!isValidCode(code)) {
            return interaction.reply({ content: '❌ The code must be 2 to 6 letters or numbers.', flags: 64 });
        }

        const eventId = interaction.customId.split(':')[2];
        await interaction.deferReply({ flags: 64 });

        const guild = interaction.guild;
        const all = [...(await guild.scheduledEvents.fetch()).values()];
        const target = all.find(e => e.id === eventId);
        if (!target) return interaction.editReply({ content: '❌ That event no longer exists.' });

        const title = target.name;
        const events = all.filter(e => e.name === title);
        const role = await resolveOrCreateRole(guild, code);

        let added = 0, failed = 0, renamed = 0, tooLong = 0;
        for (const event of events) {
            storage.bindEventRole(event.id, role.id, role.name);
            const b = await backfillRole(guild, event, role);
            added += b.added; failed += b.failed;
            const r = await renameEventWithCode(event, code);
            if (r.renamed) { renamed++; logRename(interaction.client, interaction.user, r.oldName, r.newName); }
            else if (r.reason === 'name too long') tooLong++;
        }

        let msg = `✅ Bound ${events.length} event${events.length === 1 ? '' : 's'} to **${role.name}**. ` +
            `Added ${added} member${added === 1 ? '' : 's'}`;
        if (failed) msg += `, ${failed} failed`;
        msg += '.';
        if (renamed) msg += ` Renamed ${renamed} title${renamed === 1 ? '' : 's'} to end with [${code}].`;
        if (tooLong) msg += ` ${tooLong === 1 ? 'One title was' : `${tooLong} titles were`} left unrenamed (would exceed Discord's 100-character limit).`;
        await interaction.editReply({ content: msg });
    },
};
