// utils/commandChannel.js
// Small guards that keep certain commands in their proper place. Each returns
// true if allowed; otherwise it sends an ephemeral nudge and returns false, so
// the caller can `if (!await requireChannel(...)) return;` at the top of execute.

const { ChannelType } = require('discord.js');

async function requireChannel(interaction, channelId) {
    if (interaction.channelId === channelId) return true;
    await interaction.reply({
        content: `❌ Please use this command in <#${channelId}>.`,
        flags: 64,
    });
    return false;
}

async function requireCategory(interaction, categoryId) {
    if (interaction.channel?.parentId === categoryId) return true;
    // Name the category's text channels: a bare category mention renders as nothing clickable.
    const mentions = [...interaction.guild.channels.cache.values()]
        .filter(ch => ch.parentId === categoryId && ch.type === ChannelType.GuildText)
        .map(ch => `<#${ch.id}>`);
    const where = mentions.join(' or ') || 'one of the operations channels';
    await interaction.reply({
        content: `❌ Please use this command in ${where}.`,
        flags: 64,
    });
    return false;
}

module.exports = { requireChannel, requireCategory };
