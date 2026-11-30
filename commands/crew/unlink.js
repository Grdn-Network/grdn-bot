// commands/crew/unlink.js
// /unlink: remove a Steam-to-Discord link.
//   /unlink                 unlink yourself, behind a Confirm/Cancel prompt
//   /unlink user:<member>   unlink another member (Admin or DVMP Command only)
//
// Deleting the steam_links row frees both the Steam ID and the Discord ID, so the
// normal in-game link prompt can link either again (see buttons/linkSteam.js).

const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const storage = require('../../database/storage');
const { hasAnyRole } = require('../../utils/permissions');
const { ADMIN_ROLE, DVMP_COMMAND_ROLE } = require('../../config');
const { sendLog } = require('../../logging/logHelper');
const loggingConfig = require('../../config/logging.json');

// Audit embed: actor removed target's link to steamId. Shared with buttons/unlink.js
// so the self-confirm path logs the same way.
function logUnlink(client, actor, target, steamId) {
    const embed = new EmbedBuilder()
        .setTitle('Steam link removed')
        .setColor(0xED4245)
        .addFields(
            { name: 'Member',     value: `<@${target.id}> (${target.tag})`, inline: false },
            { name: 'Steam ID',   value: String(steamId),                   inline: true },
            { name: 'Removed by', value: `<@${actor.id}> (${actor.tag})`,   inline: true },
        )
        .setTimestamp();
    sendLog(client, loggingConfig.logChannel, embed);
}

module.exports = {
    logUnlink,

    data: new SlashCommandBuilder()
        .setName('unlink')
        .setDescription('Remove your Steam link, or another member\'s (Admin / DVMP Command).')
        .addUserOption(opt =>
            opt.setName('user').setDescription('Member to unlink (Admin / DVMP Command only)')
        ),

    async execute(interaction) {
        const target = interaction.options.getUser('user');

        // Unlink another member: Admin or DVMP Command only.
        if (target) {
            if (!hasAnyRole(interaction.member, [ADMIN_ROLE, DVMP_COMMAND_ROLE])) {
                return interaction.reply({
                    content: '❌ Only Admin and DVMP Command can unlink another member.',
                    flags: 64,
                });
            }
            const removed = storage.unlinkSteamByDiscord(target.id);
            if (!removed) {
                return interaction.reply({
                    content: `ℹ️ ${target} has no Steam link to remove.`,
                    flags: 64,
                    allowedMentions: { parse: [] },
                });
            }
            logUnlink(interaction.client, interaction.user, target, removed.steamId);
            console.log(`[SteamLink] ${interaction.user.tag} unlinked Steam ${removed.steamId} from ${target.tag} (${target.id})`);
            return interaction.reply({
                content: `✅ Unlinked ${target} (Steam \`${removed.steamId}\`). They can link again next time they board in-game.`,
                flags: 64,
                allowedMentions: { parse: [] },
            });
        }

        // Unlink yourself: confirm first, nothing changes until Confirm.
        if (!storage.getSteamLinkByDiscord(interaction.user.id)) {
            return interaction.reply({ content: 'ℹ️ You have no Steam link to remove.', flags: 64 });
        }
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('unlink:self:confirm').setLabel('Unlink my account').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId('unlink:self:cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
        );
        return interaction.reply({
            content:
                'This removes the link between your Discord and your Steam account. ' +
                'Radio and crew voice won\'t follow you in-game until you link again. ' +
                'Nothing changes unless you confirm.',
            components: [row],
            flags: 64,
        });
    },
};
