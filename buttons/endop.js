// buttons/endop.js
// "End Official Operation" button on the dispatch embed.
// Delegates to the same handler as /session action:end.

const { handleEnd } = require('../commands/ops/session');

module.exports = {
    customId: 'endop_btn',

    async execute(interaction) {
        // handleEnd enforces who may end an op (staff, DVMP Command, or the op's starter),
        // so the button carries no role check of its own and can't drift from it.
        return handleEnd(interaction);
    },
};
