// buttons/startop.js
// "Start Operation" button on the dispatch embed. Confirms opening an official
// ops session. Only the official session type exists.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { canStartSession } = require('../commands/ops/session');

module.exports = {
    customId: 'startop_btn',

    async execute(interaction) {
        if (!canStartSession(interaction.member)) {
            return interaction.reply({
                content: '❌ You do not have permission to start an operation.',
                flags: 64,
            });
        }

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('startop:official')
                .setLabel('Start Operation')
                .setStyle(ButtonStyle.Success),
        );

        return interaction.reply({
            content: '**Start an official ops session?**',
            components: [row],
            flags: 64,
        });
    },
};
