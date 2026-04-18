"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
module.exports = {
    async signOut({ homey }) {
        await homey.app.signOut();
        return { ok: true };
    },
    async simulateCycle({ homey }) {
        const app = homey.app;
        app.simulateCycle();
        return { ok: true, message: 'Simulated 10-minute Normal cycle started. Watch logs.' };
    },
    async getStatus({ homey }) {
        return homey.app.getStatus();
    },
    async resetEnergy({ homey }) {
        await homey.app.resetEnergy();
        return { ok: true };
    },
};
