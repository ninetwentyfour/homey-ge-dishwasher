"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const homey_1 = __importDefault(require("homey"));
const devflags_1 = require("../../lib/devflags");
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
const STORE_KEY_CUMULATIVE_KWH = 'cumulativeKwh';
class DishwasherDevice extends homey_1.default.Device {
    constructor() {
        super(...arguments);
        this.lastCycleState = null;
        this.lastOperatingMode = null;
        this.lastCyclePhase = 'na';
        // Energy estimation state
        this.cycleSelection = 0x02; // default: Normal
        this.cycleTotalMinutes = null; // initial time_remaining when cycle starts
        this.cycleStartKwh = 0; // cumulative kWh at cycle start
        this.cycleRunning = false;
    }
    async onInit() {
        const id = this.getData().id;
        this.log(`DishwasherDevice init: ${id}`);
        // Add capabilities introduced after initial pairing
        for (const cap of ['meter_power', 'measure_power']) {
            if (!this.hasCapability(cap)) {
                await this.addCapability(cap);
                this.log(`Added missing capability: ${cap}`);
            }
        }
        // Restore cumulative energy from store
        const stored = this.getStoreValue(STORE_KEY_CUMULATIVE_KWH);
        if (stored !== null && stored > 0) {
            await this.setCapabilityIfChanged('meter_power', stored);
        }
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
            if (devflags_1.LOG_WS_EVENTS)
                this.log(`[ws] ERD ${event.erd} = ${event.value}`);
            this.handleErd(event).catch((err) => this.error('handleErd failed:', err));
        };
        client.on('erd', this.erdListener);
        // Seed initial values via bulk ERD listing
        try {
            await this.seedFromRest(client, id);
            this.setAvailable().catch(() => undefined);
        }
        catch (err) {
            this.error('Initial REST seed failed:', err);
        }
    }
    async seedFromRest(client, applianceId) {
        const allErds = await client.listAllErds(applianceId);
        for (const { erd, value } of allErds) {
            await this.handleErd({ applianceId, erd, value });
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
                    if (minutes !== null) {
                        await this.updateEnergyEstimate(minutes);
                    }
                    break;
                }
                case DishwasherErd_1.DishwasherErd.CycleSelection: {
                    this.cycleSelection = (0, parsers_1.parseUint8)(event.value);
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
                    break;
            }
        }
        catch (err) {
            this.log(`Failed to parse ERD ${erd} (raw=${event.value}): ${err.message}`);
        }
    }
    // ─── Energy estimation ───────────────────────────────────────────────────
    async updateEnergyEstimate(currentMinutesRemaining) {
        const isRunning = this.cycleRunning;
        if (!isRunning)
            return;
        if (this.cycleTotalMinutes === null || this.cycleTotalMinutes <= 0)
            return;
        const elapsed = this.cycleTotalMinutes - currentMinutesRemaining;
        if (elapsed < 0)
            return;
        const progress = Math.min(elapsed / this.cycleTotalMinutes, 1);
        const factor = (0, values_1.cycleSelectionEnergyFactor)(this.cycleSelection);
        const cycleEstimate = values_1.BASE_KWH_PER_CYCLE * factor * progress;
        const totalKwh = Math.round((this.cycleStartKwh + cycleEstimate) * 1000) / 1000;
        await this.setCapabilityIfChanged('meter_power', totalKwh);
    }
    async onCycleStarted() {
        this.cycleRunning = true;
        this.cycleStartKwh = this.getCumulativeKwh();
        // Capture the initial time_remaining as the total cycle duration
        const currentRemaining = this.getCapabilityValue('dishwasher_time_remaining');
        this.cycleTotalMinutes = currentRemaining && currentRemaining > 0 ? currentRemaining : null;
        this.log(`Cycle started: selection=0x${this.cycleSelection.toString(16)}, totalMin=${this.cycleTotalMinutes}, baseKwh=${this.cycleStartKwh.toFixed(3)}`);
    }
    async onCycleStopped(completed) {
        if (!this.cycleRunning)
            return;
        this.cycleRunning = false;
        if (completed) {
            // Add the full cycle's estimated kWh
            const factor = (0, values_1.cycleSelectionEnergyFactor)(this.cycleSelection);
            const cycleKwh = values_1.BASE_KWH_PER_CYCLE * factor;
            const totalKwh = Math.round((this.cycleStartKwh + cycleKwh) * 1000) / 1000;
            this.log(`Cycle complete: +${cycleKwh.toFixed(3)} kWh, total=${totalKwh.toFixed(3)} kWh`);
            await this.setCapabilityIfChanged('meter_power', totalKwh);
            await this.setStoreValue(STORE_KEY_CUMULATIVE_KWH, totalKwh);
        }
        else {
            // Cycle was cancelled/paused — keep whatever partial estimate we had
            const current = this.getCapabilityValue('meter_power') ?? this.cycleStartKwh;
            await this.setStoreValue(STORE_KEY_CUMULATIVE_KWH, current);
        }
        this.cycleTotalMinutes = null;
    }
    getCumulativeKwh() {
        return this.getStoreValue(STORE_KEY_CUMULATIVE_KWH) ?? 0;
    }
    // ─── UI state ────────────────────────────────────────────────────────────
    async recomputeUiState() {
        let next = 'standby';
        if (this.lastOperatingMode !== null) {
            const fromMode = (0, values_1.operatingModeToUiState)(this.lastOperatingMode);
            if (fromMode) {
                next = fromMode;
            }
            else if (this.lastOperatingMode === values_1.OperatingMode.CycleActive) {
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
        await this.setCapabilityIfChanged('measure_power', (0, values_1.estimatedWatts)(next));
        // Track cycle start/stop for energy estimation
        const wasRunning = previous !== null && RUNNING_STATES.has(previous);
        const isRunning = RUNNING_STATES.has(next);
        if (!wasRunning && isRunning) {
            await this.onCycleStarted();
        }
        else if (wasRunning && !isRunning) {
            await this.onCycleStopped(next === 'complete');
            // Fire the flow trigger on complete
            if (next === 'complete') {
                const driver = this.driver;
                driver.triggerCycleFinished(this);
            }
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
    if (!/^[0-9a-f]+$/i.test(cleaned) || cleaned.length % 2 !== 0)
        return hex;
    let out = '';
    for (let i = 0; i < cleaned.length; i += 2) {
        const byte = parseInt(cleaned.slice(i, i + 2), 16);
        if (byte === 0)
            break;
        if (byte < 0x20 || byte > 0x7e)
            return hex;
        out += String.fromCharCode(byte);
    }
    return out.trim();
}
module.exports = DishwasherDevice;
