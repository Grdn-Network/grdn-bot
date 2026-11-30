// buttons/eventRolePrompt.js
// "Set up ping role" on a #hosting event prompt. Host, DVMP Command or Admin may
// answer, not only the event's creator. Opens a modal for the code.

const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const { hasAnyRole } = require('../utils/permissions');
const { ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE } = require('../config');

module.exports = {
    matches: (id) => id.startsWith('eventrole:setup:'),

    async execute(interaction) {
        if (!hasAnyRole(interaction.member, [ADMIN_ROLE, HOST_ROLE, DVMP_COMMAND_ROLE])) {
            return interaction.reply({
                content: '❌ Only Host, DVMP Command or Admin can set up the ping role.',
                flags: 64,
            });
        }
        const eventId = interaction.customId.split(':')[2];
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
        await interaction.showModal(modal);
    },
};
