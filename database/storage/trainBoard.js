// database/storage/trainBoard.js
const db = require('../db');

// TRAIN BOARD MESSAGE ID FUNCTIONS

function getTrainBoardMessageId(guildId) {
    const row = db.prepare(`
        SELECT message_id
        FROM train_board
        WHERE guild_id = ?
    `).get(guildId);

    return row ? row.message_id : null;
}

function setTrainBoardMessageId(guildId, messageId) {
    db.prepare(`
        INSERT INTO train_board (guild_id, message_id)
        VALUES (?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET message_id = excluded.message_id
    `).run(guildId, messageId);
}

module.exports = {
    getTrainBoardMessageId,
    setTrainBoardMessageId,
};
