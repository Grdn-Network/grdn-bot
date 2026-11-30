// buttons/eventRolePrompt.js
// The two buttons on a #hosting event prompt. "Set up ping role" opens a modal for a
// code; "No role" records the event and its same-title siblings as deliberately unbound
// so they are never asked about again. Host, DVMP Command or Admin may answer, not only
// the event's creator.

const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const storage = require('../database/storage');
const { hasAnyRole } = require('../utils/permissions');
const { ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE } = require('../config');

module.exports = {
    matches: (id) => id.startsWith('eventrole:setup:') || id.startsWith('eventrole:norole:'),

    async execute(interaction) {
        if (!hasAnyRole(interaction.member, [ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE])) {
            return interaction.reply({
                content: '❌ Only Host, DVMP Command or Admin can answer this.',
                flags: 64,
            });
        }

        const [, action, eventId] = interaction.customId.split(':');

        if (action === 'setup') {
            const modal = new ModalBuilder()
                .setCustomId(`eventrole:name:${eventId}`)
                .setTitle('Event ping role')
                .addComponents(
                    new ActionRowBuilder().addComponents(
                        new TextInputBuilder()
                            .setCustomId('code')
                            .setLabel('Code (2 to 6 letters or numbers)')
                            .setPlaceholder('e.g. MM')
                            .setStyle(TextInputStyle.Short)
                            .setMinLength(2)
                            .setMaxLength(6)
                            .setRequired(true)
                    )
                );
            return interaction.showModal(modal);
        }

        // No role: record this event and its same-title siblings as deliberately unbound.
        const all = [...(await interaction.guild.scheduledEvents.fetch()).values()];
        const target = all.find(e => e.id === eventId);
        const title = target?.name ?? null;
        const events = title ? all.filter(e => e.name === title) : (target ? [target] : []);
        for (const ev of events) storage.bindEventRole(ev.id, null, null);
        if (title) storage.clearTitlePrompted(title);
        await interaction.update({ components: [] }).catch(() => {});
        return interaction.followUp({
            content: `✅ No ping role for **${title ?? 'this event'}**. I won't ask again.`,
            flags: 64,
        });
    },
};
