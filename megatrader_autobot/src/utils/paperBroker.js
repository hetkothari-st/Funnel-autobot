// Paper trading broker. Every order fills at once, in full, at its limit price.
// Nothing is sent to an exchange or a broker; fills exist only in this browser.
// Same shape as the old megaTraderAPI (login / triggerOrder / getOrderStatus),
// which stays in megaTraderAPI.js, unused, for when live routing comes back.

let sequence = 0;

export const paperBroker = {
    isPaper: true,

    async login() {
        return true;
    },

    async triggerOrder(details) {
        if (!details?.tkn) return { Error: 'Missing token' };
        if (!(Number(details.executionQty) > 0)) return { Error: 'Quantity must be above 0' };
        if (!(Number(details.price) > 0)) return { Error: 'Price must be above 0' };
        sequence += 1;
        return { Error: null, IntOrdNo: `PAPER-${sequence}`, paper: true };
    },

    async getOrderStatus() {
        return 'Executed';
    },
};
