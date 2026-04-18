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
        // Triggers
        this.cycleFinishedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_cycle_finished');
        this.cycleStartedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_cycle_started');
        this.doorOpenedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_door_opened');
        this.doorClosedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_door_closed');
        this.errorTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_error');
        this.podsLowTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_pods_low');
        this.maintenanceReminderTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_maintenance_reminder');
        // Actions
        this.homey.flow
            .getActionCard('dishwasher_start')
            .registerRunListener(async (args) => {
            await args.device.startDishwasher();
        });
        this.homey.flow
            .getActionCard('dishwasher_cancel')
            .registerRunListener(async (args) => {
            await args.device.cancelDishwasher();
        });
        this.homey.flow
            .getActionCard('dishwasher_set_cycle')
            .registerRunListener(async (args) => {
            await args.device.setCycleSelection(args.cycle);
        });
        // Conditions
        this.homey.flow
            .getConditionCard('dishwasher_is_running')
            .registerRunListener(async (args) => {
            return args.device.isRunning();
        });
        this.homey.flow
            .getConditionCard('dishwasher_door_open')
            .registerRunListener(async (args) => {
            return args.device.isDoorOpen();
        });
    }
    // ─── Trigger helpers (called from Device) ─────────────────────────────
    triggerCycleFinished(device) {
        this.fireTrigger(this.cycleFinishedTrigger, device, 'dishwasher_cycle_finished');
    }
    triggerCycleStarted(device) {
        this.fireTrigger(this.cycleStartedTrigger, device, 'dishwasher_cycle_started');
    }
    triggerDoorOpened(device) {
        this.fireTrigger(this.doorOpenedTrigger, device, 'dishwasher_door_opened');
    }
    triggerDoorClosed(device) {
        this.fireTrigger(this.doorClosedTrigger, device, 'dishwasher_door_closed');
    }
    triggerError(device) {
        this.fireTrigger(this.errorTrigger, device, 'dishwasher_error');
    }
    triggerPodsLow(device, pods) {
        if (!this.podsLowTrigger)
            return;
        this.podsLowTrigger.trigger(device, { pods }).catch((err) => {
            this.error('Failed to trigger dishwasher_pods_low:', err);
        });
    }
    triggerMaintenanceReminder(device) {
        this.fireTrigger(this.maintenanceReminderTrigger, device, 'dishwasher_maintenance_reminder');
    }
    fireTrigger(card, device, name) {
        if (!card)
            return;
        card.trigger(device).catch((err) => {
            this.error(`Failed to trigger ${name}:`, err);
        });
    }
    // ─── Pairing ──────────────────────────────────────────────────────────
    async onPair(session) {
        const app = this.homey.app;
        session.setHandler('showView', async (view) => {
            if (view === 'login' && app.hasCredentials()) {
                await session.showView('list_devices');
            }
        });
        session.setHandler('login', async (data) => {
            try {
                await app.setCredentials(data.username, data.password);
                return true;
            }
            catch (err) {
                const msg = err instanceof auth_1.SmartHQAuthError
                    ? err.kind === 'mfa'
                        ? 'MFA enrollment required. Open the SmartHQ mobile app, clear any pending prompts, then try again.'
                        : err.message
                    : `SmartHQ login failed: ${err.message ?? err}`;
                throw new Error(msg);
            }
        });
        session.setHandler('list_devices', async () => {
            try {
                const dishwashers = await app.listDishwashers();
                if (dishwashers.length === 0) {
                    throw new Error('No dishwashers found on this SmartHQ account.');
                }
                return dishwashers.map((a) => this.applianceToPairDevice(a));
            }
            catch (err) {
                this.error('list_devices failed:', err);
                throw err;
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
