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
const PODS_LOW_THRESHOLD = 3;
// Cycle mapping for PDT755SYV1FS — derived from SmartHQ app WS observations.
// 0x321b value → capability ID. 0x3007 byte 2 = cycle_id * 2.
const CYCLE_MAP = {
    autosense: 0x00,
    heavy: 0x01,
    normal: 0x02,
    onehour: 0x03,
    rinse: 0x04,
    cascade: 0x05,
};
const CYCLE_MAP_REV = Object.fromEntries(Object.entries(CYCLE_MAP).map(([k, v]) => [v, k]));
const TEMP_MAP = { normal: '00', boost: '01', sanitize: '02' };
const TEMP_MAP_REV = Object.fromEntries(Object.entries(TEMP_MAP).map(([k, v]) => [v, k]));
const DRYING_MAP = { off: '00', power_dry: '01', max_dry: '02' };
const DRYING_MAP_REV = Object.fromEntries(Object.entries(DRYING_MAP).map(([k, v]) => [v, k]));
class DishwasherDevice extends homey_1.default.Device {
    constructor() {
        super(...arguments);
        this.lastCycleState = null;
        this.lastOperatingMode = null;
        this.lastCyclePhase = 'na';
        // Pre-flight state tracked from ERDs
        this.doorClosed = false;
        this.remoteStartEnabled = false;
        this.hasActiveError = false;
        this.currentUserSetting = '000004'; // track 0x3007 for read-modify-write
        // Energy estimation state
        this.cycleSelection = 0x02;
        this.cycleTotalMinutes = null;
        this.cycleStartKwh = 0;
        this.cycleRunning = false;
        // Pods / reminders state
        this.lastPodsRemaining = null;
        this.reminderActive = false;
        // Suppress triggers during initial seed
        this.seeded = false;
    }
    async onInit() {
        const id = this.getData().id;
        this.log(`DishwasherDevice init: ${id}`);
        // Add capabilities introduced after initial pairing
        for (const cap of [
            'meter_power',
            'measure_power',
            'dishwasher_cycle_selection',
            'dishwasher_temperature',
            'dishwasher_drying',
            'dishwasher_pods_remaining',
            'button.start',
            'button.cancel',
        ]) {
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
        // Register control capability listeners
        this.registerCapabilityListener('onoff', async (value) => {
            if (value) {
                await this.startDishwasher();
            }
            else {
                await this.cancelDishwasher();
            }
        });
        this.registerCapabilityListener('dishwasher_cycle_selection', async (value) => {
            await this.setCycleSelection(value);
        });
        this.registerCapabilityListener('button.start', async () => {
            await this.startDishwasher();
        });
        this.registerCapabilityListener('button.cancel', async () => {
            await this.cancelDishwasher();
        });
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
        }
        catch (err) {
            this.error('Initial REST seed failed:', err);
        }
        this.seeded = true;
        this.setAvailable().catch(() => undefined);
    }
    async seedFromRest(client, applianceId) {
        const allErds = await client.listAllErds(applianceId);
        for (const { erd, value } of allErds) {
            await this.handleErd({ applianceId, erd, value });
        }
    }
    // ─── Public state accessors (used by flow conditions) ─────────────────
    isRunning() {
        return this.lastCycleState !== null && RUNNING_STATES.has(this.lastCycleState);
    }
    isDoorOpen() {
        return !this.doorClosed;
    }
    async resetEnergy() {
        await this.setCapabilityValue('meter_power', 0);
        await this.setStoreValue(STORE_KEY_CUMULATIVE_KWH, 0);
        this.cycleStartKwh = 0;
        this.log('Energy counter reset');
    }
    // ─── ERD handling ────────────────────────────────────────────────────────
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
                    const wasClosed = this.doorClosed;
                    this.doorClosed = door === values_1.DoorStatus.Closed;
                    const isOpen = door === values_1.DoorStatus.Open;
                    await this.setCapabilityIfChanged('alarm_contact', isOpen);
                    if (this.seeded) {
                        if (isOpen && wasClosed) {
                            this.driver.triggerDoorOpened(this);
                        }
                        else if (!isOpen && !wasClosed) {
                            this.driver.triggerDoorClosed(this);
                        }
                    }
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
                    const val = (0, parsers_1.parseUint8)(event.value);
                    this.cycleSelection = val;
                    const capValue = CYCLE_MAP_REV[val];
                    if (capValue)
                        await this.setCapabilityIfChanged('dishwasher_cycle_selection', capValue);
                    break;
                }
                case DishwasherErd_1.DishwasherErd.UserSetting: {
                    this.currentUserSetting = event.value;
                    break;
                }
                case DishwasherErd_1.DishwasherErd.Temperature: {
                    const hex = (0, parsers_1.parseUint8)(event.value).toString(16).padStart(2, '0');
                    const capValue = TEMP_MAP_REV[hex];
                    if (capValue)
                        await this.setCapabilityIfChanged('dishwasher_temperature', capValue);
                    break;
                }
                case DishwasherErd_1.DishwasherErd.Drying: {
                    const hex = (0, parsers_1.parseUint8)(event.value).toString(16).padStart(2, '0');
                    const capValue = DRYING_MAP_REV[hex];
                    if (capValue)
                        await this.setCapabilityIfChanged('dishwasher_drying', capValue);
                    break;
                }
                case DishwasherErd_1.DishwasherErd.RemoteStartEnable:
                    this.remoteStartEnabled = (0, parsers_1.parseUint8)(event.value) === 0x01;
                    break;
                case DishwasherErd_1.DishwasherErd.Error: {
                    const error = (0, parsers_1.parseErrorState)(event.value);
                    const wasActive = this.hasActiveError;
                    this.hasActiveError = error.active;
                    await this.setCapabilityIfChanged('alarm_generic', error.active);
                    if (error.active) {
                        this.log(`Dishwasher reported error id=${error.errorId} (raw=${error.raw})`);
                        if (this.seeded && !wasActive) {
                            this.driver.triggerError(this);
                        }
                    }
                    break;
                }
                case DishwasherErd_1.DishwasherErd.PodsRemaining: {
                    const pods = (0, parsers_1.parseUint8)(event.value);
                    const prevPods = this.lastPodsRemaining;
                    this.lastPodsRemaining = pods;
                    await this.setCapabilityIfChanged('dishwasher_pods_remaining', pods);
                    if (this.seeded && pods <= PODS_LOW_THRESHOLD) {
                        if (prevPods === null || prevPods > PODS_LOW_THRESHOLD) {
                            this.driver.triggerPodsLow(this, pods);
                        }
                    }
                    break;
                }
                case DishwasherErd_1.DishwasherErd.Reminders: {
                    const raw = (0, parsers_1.parseUint8)(event.value);
                    const wasActive = this.reminderActive;
                    this.reminderActive = raw !== 0;
                    if (this.seeded && this.reminderActive && !wasActive) {
                        this.log(`Maintenance reminder active (raw=0x${raw.toString(16)})`);
                        this.driver.triggerMaintenanceReminder(this);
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
    // ─── Control methods (called by capability listeners + flow cards) ──────
    async startDishwasher() {
        // Pre-flight checks
        if (!this.doorClosed) {
            throw new Error('Cannot start: door is open.');
        }
        if (!this.remoteStartEnabled) {
            throw new Error('Cannot start: remote start is not enabled. Enable it in the SmartHQ app or on the dishwasher panel.');
        }
        if (this.lastOperatingMode === values_1.OperatingMode.CycleActive) {
            throw new Error('Cannot start: a cycle is already running.');
        }
        if (this.hasActiveError) {
            throw new Error('Cannot start: the dishwasher has an active error.');
        }
        // Write cycle + options via 0x3007 immediately before start
        const cycle = this.getCapabilityValue('dishwasher_cycle_selection');
        if (cycle && CYCLE_MAP[cycle] !== undefined) {
            await this.setCycleSelection(cycle);
        }
        this.log('Sending remote start command');
        await this.writeControlErd(DishwasherErd_1.DishwasherErd.RemoteCommand, '01');
    }
    async cancelDishwasher() {
        this.log('Sending cancel command');
        await this.writeControlErd(DishwasherErd_1.DishwasherErd.RemoteCommand, '02');
    }
    async setCycleSelection(value) {
        const cycleId = CYCLE_MAP[value];
        if (cycleId === undefined)
            throw new Error(`Unknown cycle: ${value}`);
        // Write via 0x3007 (UserSetting) — the dishwasher honors this ERD.
        // Byte 2 = cycle_id * 2, preserve bytes 0-1 from current value.
        const prefix = this.currentUserSetting.slice(0, 4);
        const newByte2 = (cycleId * 2).toString(16).padStart(2, '0');
        const newValue = prefix + newByte2;
        this.log(`Setting cycle to ${value} (id=${cycleId}): 0x3007 = ${newValue}`);
        await this.writeControlErd(DishwasherErd_1.DishwasherErd.UserSetting, newValue);
    }
    async writeControlErd(erd, value) {
        const app = this.homey.app;
        const client = app.getSmartHQClient();
        const applianceId = this.getData().id;
        await client.setErd(applianceId, erd, value);
    }
    // ─── Energy estimation ───────────────────────────────────────────────────
    async updateEnergyEstimate(currentMinutesRemaining) {
        if (!this.cycleRunning)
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
        const currentRemaining = this.getCapabilityValue('dishwasher_time_remaining');
        this.cycleTotalMinutes = currentRemaining && currentRemaining > 0 ? currentRemaining : null;
        this.log(`Cycle started: selection=0x${this.cycleSelection.toString(16)}, totalMin=${this.cycleTotalMinutes}, baseKwh=${this.cycleStartKwh.toFixed(3)}`);
    }
    async onCycleStopped(completed) {
        if (!this.cycleRunning)
            return;
        this.cycleRunning = false;
        if (completed) {
            const factor = (0, values_1.cycleSelectionEnergyFactor)(this.cycleSelection);
            const cycleKwh = values_1.BASE_KWH_PER_CYCLE * factor;
            const totalKwh = Math.round((this.cycleStartKwh + cycleKwh) * 1000) / 1000;
            this.log(`Cycle complete: +${cycleKwh.toFixed(3)} kWh, total=${totalKwh.toFixed(3)} kWh`);
            await this.setCapabilityIfChanged('meter_power', totalKwh);
            await this.setStoreValue(STORE_KEY_CUMULATIVE_KWH, totalKwh);
        }
        else {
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
            if (this.seeded) {
                this.driver.triggerCycleStarted(this);
            }
        }
        else if (wasRunning && !isRunning) {
            await this.onCycleStopped(next === 'complete');
            if (this.seeded && next === 'complete') {
                this.driver.triggerCycleFinished(this);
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
