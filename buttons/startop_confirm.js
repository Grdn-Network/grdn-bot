// buttons/startop_confirm.js
// Confirms the Start Operation button and opens an official ops session.
// Only the official session type exists.

const { handleStart, canStartSession } = require('../commands/ops/session');

module.exports = {
    matches: (id) => id.startsWith('startop:'),

    async execute(interaction) {
        if (!canStartSession(interaction.member)) {
            return interaction.reply({
                content: '❌ Only admins, hosts, and DVMP Command can start an ops session.',
                flags: 64,
            });
        }

        return handleStart(interaction);
    },
};
