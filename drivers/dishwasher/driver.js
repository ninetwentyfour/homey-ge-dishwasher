"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const homey_1 = __importDefault(require("homey"));
const auth_1 = require("../../lib/auth");
class DishwasherDriver extends homey_1.default.Driver {
    async onInit() {
        this.log('DishwasherDriver init');
        this.cycleFinishedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_cycle_finished');
    }
    /**
     * Fired by Device when its cycle state transitions from running to complete.
     */
    triggerCycleFinished(device) {
        if (!this.cycleFinishedTrigger)
            return;
        this.cycleFinishedTrigger.trigger(device).catch((err) => {
            this.error('Failed to trigger dishwasher_cycle_finished:', err);
        });
    }
    /**
     * Pair flow:
     *   - login view collects credentials (skipped if creds already saved at app level)
     *   - list_devices view returns dishwashers
     */
    async onPair(session) {
        const app = this.homey.app;
        let pendingCredentials = null;
        session.setHandler('showView', async (view) => {
            if (view === 'login' && app.hasCredentials()) {
                // Already signed in — skip straight to device list
                await session.showView('list_devices');
            }
        });
        session.setHandler('login', async (data) => {
            try {
                await app.setCredentials(data.username, data.password);
                pendingCredentials = data;
                return true;
            }
            catch (err) {
                if (err instanceof auth_1.SmartHQAuthError) {
                    if (err.kind === 'mfa') {
                        throw new Error('MFA enrollment required. Open the SmartHQ mobile app, clear any pending prompts, then try again.');
                    }
                    throw new Error(err.message);
                }
                throw new Error(`SmartHQ login failed: ${err.message ?? err}`);
            }
        });
        session.setHandler('list_devices', async () => {
            try {
                const dishwashers = await app.listDishwashers();
                if (dishwashers.length === 0) {
                    throw new Error('No dishwashers found on this SmartHQ account.');
                }
                return dishwashers.map(this.applianceToPairDevice);
            }
            catch (err) {
                // If listing failed because creds were just set but the client isn't
                // ready yet, swallow once and surface a friendly error.
                this.error('list_devices failed:', err);
                throw err;
            }
            finally {
                pendingCredentials = null;
            }
        });
    }
    applianceToPairDevice(appliance) {
        const friendly = appliance.nickname?.trim() ||
            [appliance.brand, appliance.model].filter(Boolean).join(' ').trim() ||
            'GE Dishwasher';
        return {
            name: friendly,
            data: { id: appliance.applianceId },
        };
    }
}
exports.default = DishwasherDriver;
module.exports = DishwasherDriver;
