"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const homey_1 = __importDefault(require("homey"));
const DishwasherErd_1 = require("../../lib/erd/DishwasherErd");
const parsers_1 = require("../../lib/erd/parsers");
const values_1 = require("../../lib/erd/values");
const RUNNING_STATES = new Set([
    'sensing',
    'prewash',
    'main_wash',
    'rinsing',
    'drying',
    'sanitizing',
]);
class DishwasherDevice extends homey_1.default.Device {
    constructor() {
        super(...arguments);
        this.lastCycleState = null;
        this.lastOperatingMode = null;
        this.lastCyclePhase = 'na';
    }
    async onInit() {
        const id = this.getData().id;
        this.log(`DishwasherDevice init: ${id}`);
        const app = this.homey.app;
        if (!app.hasCredentials()) {
            this.setUnavailable('SmartHQ account is not signed in. Re-pair this device.').catch(() => undefined);
            return;
        }
        let client;
        try {
            client = app.getSmartHQClient();
        }
        catch (err) {
            this.error('SmartHQ client unavailable:', err);
            this.setUnavailable('SmartHQ client not available.').catch(() => undefined);
            return;
        }
        // Subscribe to ERD events for this appliance
        this.erdListener = (event) => {
            if (event.applianceId !== id)
                return;
            this.handleErd(event).catch((err) => this.error('handleErd failed:', err));
        };
        client.on('erd', this.erdListener);
        // Seed initial values
        try {
            await this.seedFromRest(client, id);
            this.setAvailable().catch(() => undefined);
        }
        catch (err) {
            this.error('Initial REST seed failed:', err);
            // Don't mark unavailable — WS may still deliver state shortly
        }
    }
    async seedFromRest(client, applianceId) {
        const codes = [
            DishwasherErd_1.DishwasherErd.OperatingMode,
            DishwasherErd_1.DishwasherErd.CycleState,
            DishwasherErd_1.DishwasherErd.CycleName,
            DishwasherErd_1.DishwasherErd.DoorStatus,
            DishwasherErd_1.DishwasherErd.TimeRemaining,
            DishwasherErd_1.DishwasherErd.Error,
        ];
        for (const erd of codes) {
            try {
                const value = await client.getErd(applianceId, erd);
                await this.handleErd({ applianceId, erd: erd.toLowerCase(), value });
            }
            catch (err) {
                // Some ERDs are not exposed on every model — keep going.
                this.log(`seed: ERD ${erd} unavailable: ${err.message}`);
            }
        }
    }
    async handleErd(event) {
        const erd = event.erd.toLowerCase();
        try {
            switch (erd) {
                case DishwasherErd_1.DishwasherErd.OperatingMode:
                    this.lastOperatingMode = (0, parsers_1.parseUint8)(event.value);
                    await this.recomputeUiState();
                    break;
                case DishwasherErd_1.DishwasherErd.CycleState: {
                    const raw = (0, parsers_1.parseUint8)(event.value);
                    this.lastCyclePhase = (0, values_1.rawCycleStateToPhase)(raw);
                    await this.recomputeUiState();
                    break;
                }
                case DishwasherErd_1.DishwasherErd.CycleName: {
                    const name = decodeAsciiValue(event.value);
                    await this.setCapabilityIfChanged('dishwasher_cycle_name', name);
                    break;
                }
                case DishwasherErd_1.DishwasherErd.DoorStatus: {
                    const door = (0, parsers_1.parseUint8)(event.value);
                    await this.setCapabilityIfChanged('alarm_contact', door === values_1.DoorStatus.Open);
                    break;
                }
                case DishwasherErd_1.DishwasherErd.TimeRemaining: {
                    const minutes = (0, parsers_1.parseTimeRemainingMinutes)(event.value);
                    await this.setCapabilityIfChanged('dishwasher_time_remaining', minutes ?? 0);
                    break;
                }
                case DishwasherErd_1.DishwasherErd.Error: {
                    const error = (0, parsers_1.parseErrorState)(event.value);
                    await this.setCapabilityIfChanged('alarm_generic', error.active);
                    if (error.active) {
                        this.log(`Dishwasher reported error id=${error.errorId} (raw=${error.raw})`);
                    }
                    break;
                }
                default:
                    // Unknown ERD — ignore quietly
                    break;
            }
        }
        catch (err) {
            this.log(`Failed to parse ERD ${erd} (raw=${event.value}): ${err.message}`);
        }
    }
    async recomputeUiState() {
        let next = 'standby';
        if (this.lastOperatingMode !== null) {
            const fromMode = (0, values_1.operatingModeToUiState)(this.lastOperatingMode);
            if (fromMode) {
                next = fromMode;
            }
            else if (this.lastOperatingMode === values_1.OperatingMode.CycleActive) {
                // Use the cycle phase if available
                next = this.cyclePhaseToUiState(this.lastCyclePhase);
            }
        }
        else if (this.lastCyclePhase !== 'na') {
            next = this.cyclePhaseToUiState(this.lastCyclePhase);
        }
        const previous = this.lastCycleState;
        this.lastCycleState = next;
        await this.setCapabilityIfChanged('dishwasher_cycle_state', next);
        await this.setCapabilityIfChanged('onoff', RUNNING_STATES.has(next));
        // Detect running -> complete transition for the Flow trigger
        if (previous && RUNNING_STATES.has(previous) && next === 'complete') {
            const driver = this.driver;
            driver.triggerCycleFinished(this);
        }
    }
    cyclePhaseToUiState(phase) {
        switch (phase) {
            case 'sensing':
                return 'sensing';
            case 'prewash':
                return 'prewash';
            case 'main_wash':
                return 'main_wash';
            case 'rinsing':
                return 'rinsing';
            case 'drying':
                return 'drying';
            case 'sanitizing':
                return 'sanitizing';
            case 'paused':
                return 'paused';
            default:
                return 'standby';
        }
    }
    async setCapabilityIfChanged(capability, value) {
        if (!this.hasCapability(capability))
            return;
        if (this.getCapabilityValue(capability) === value)
            return;
        try {
            await this.setCapabilityValue(capability, value);
        }
        catch (err) {
            this.error(`Failed to set capability ${capability} = ${String(value)}:`, err);
        }
    }
    async onDeleted() {
        this.log('DishwasherDevice deleted');
        if (this.erdListener) {
            try {
                const app = this.homey.app;
                app.getSmartHQClient().off('erd', this.erdListener);
            }
            catch {
                // client may already be torn down
            }
            this.erdListener = undefined;
        }
    }
}
exports.default = DishwasherDevice;
/**
 * Some SmartHQ string-valued ERDs (e.g. CycleName) are returned as the raw
 * UTF-8 bytes encoded as hex. Decode to a printable string and trim padding.
 */
function decodeAsciiValue(hex) {
    const cleaned = hex.replace(/^0x/i, '');
    if (cleaned.length === 0)
        return '';
    // If it doesn't look like hex bytes, return as-is.
    if (!/^[0-9a-f]+$/i.test(cleaned) || cleaned.length % 2 !== 0)
        return hex;
    let out = '';
    for (let i = 0; i < cleaned.length; i += 2) {
        const byte = parseInt(cleaned.slice(i, i + 2), 16);
        if (byte === 0)
            break;
        if (byte < 0x20 || byte > 0x7e)
            return hex; // not printable ASCII
        out += String.fromCharCode(byte);
    }
    return out.trim();
}
module.exports = DishwasherDevice;
