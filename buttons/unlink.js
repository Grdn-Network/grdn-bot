// buttons/unlink.js
// Confirm/Cancel for self-service /unlink (see commands/crew/unlink.js). The prompt
// is ephemeral, so only the member who ran /unlink can click these, and Confirm
// unlinks that same member.

const storage = require('../database/storage');
const { logUnlink } = require('../commands/crew/unlink');

module.exports = {
    matches: (id) => id === 'unlink:self:confirm' || id === 'unlink:self:cancel',

    async execute(interaction) {
        if (interaction.customId === 'unlink:self:cancel') {
            return interaction.update({ content: 'Cancelled. Your Steam link is unchanged.', components: [] });
        }

        const removed = storage.unlinkSteamByDiscord(interaction.user.id);
        if (!removed) {
            return interaction.update({ content: 'ℹ️ You have no Steam link to remove.', components: [] });
        }
        logUnlink(interaction.client, interaction.user, interaction.user, removed.steamId);
        console.log(`[SteamLink] ${interaction.user.tag} unlinked their own Steam ${removed.steamId}`);
        return interaction.update({
            content: '✅ Your Steam account has been unlinked. You can link again next time you board in-game.',
            components: [],
        });
    },
};
