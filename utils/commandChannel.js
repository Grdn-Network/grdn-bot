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

// Join channel mentions into a sentence fragment: "a", "a or b", "a, b or c".
function orList(items) {
    if (items.length < 2) return items[0] || '';
    return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

async function requireCategory(interaction, categoryId) {
    if (interaction.channel?.parentId === categoryId) return true;
    // Name the text channels actually in the category: a bare category mention renders as
    // nothing the reader can click, so point them somewhere the command works.
    const mentions = [...interaction.guild.channels.cache.values()]
        .filter(ch => ch.parentId === categoryId && ch.type === ChannelType.GuildText)
        .sort((a, b) => a.rawPosition - b.rawPosition)
        .map(ch => `<#${ch.id}>`);
    const where = mentions.length ? orList(mentions) : 'one of the operations channels';
    await interaction.reply({
        content: `❌ Please use this command in ${where}.`,
        flags: 64,
    });
    return false;
}

module.exports = { requireChannel, requireCategory };
