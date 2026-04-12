"use strict";
// Dishwasher value enums (from simbaja/gehome Python SDK).
// Maps raw byte values to user-facing states.
Object.defineProperty(exports, "__esModule", { value: true });
exports.BASE_KWH_PER_CYCLE = exports.DoorStatus = exports.OperatingMode = exports.CycleStateRaw = void 0;
exports.rawCycleStateToPhase = rawCycleStateToPhase;
exports.operatingModeToUiState = operatingModeToUiState;
exports.cycleSelectionEnergyFactor = cycleSelectionEnergyFactor;
exports.estimatedWatts = estimatedWatts;
// Cycle phase (ERD 0x300e). Decoded from a single byte.
var CycleStateRaw;
(function (CycleStateRaw) {
    CycleStateRaw[CycleStateRaw["NoChange"] = 0] = "NoChange";
    CycleStateRaw[CycleStateRaw["Prewash"] = 1] = "Prewash";
    CycleStateRaw[CycleStateRaw["Sensing"] = 2] = "Sensing";
    CycleStateRaw[CycleStateRaw["MainWash"] = 3] = "MainWash";
    CycleStateRaw[CycleStateRaw["Drying"] = 4] = "Drying";
    CycleStateRaw[CycleStateRaw["Sanitizing"] = 5] = "Sanitizing";
    CycleStateRaw[CycleStateRaw["TurbidityCal"] = 6] = "TurbidityCal";
    CycleStateRaw[CycleStateRaw["DiverterCal"] = 7] = "DiverterCal";
    CycleStateRaw[CycleStateRaw["Pause"] = 8] = "Pause";
    CycleStateRaw[CycleStateRaw["Rinsing"] = 9] = "Rinsing";
    CycleStateRaw[CycleStateRaw["Prewash1"] = 10] = "Prewash1";
    CycleStateRaw[CycleStateRaw["FinalRinse"] = 11] = "FinalRinse";
    CycleStateRaw[CycleStateRaw["EndPrewash1"] = 12] = "EndPrewash1";
    CycleStateRaw[CycleStateRaw["AutoHotStart1"] = 13] = "AutoHotStart1";
    CycleStateRaw[CycleStateRaw["AutoHotStart2"] = 14] = "AutoHotStart2";
    CycleStateRaw[CycleStateRaw["AutoHotStart3"] = 15] = "AutoHotStart3";
    CycleStateRaw[CycleStateRaw["FinalRinseFill"] = 16] = "FinalRinseFill";
    CycleStateRaw[CycleStateRaw["CycleInactive"] = 26] = "CycleInactive";
    CycleStateRaw[CycleStateRaw["Invalid"] = 255] = "Invalid";
})(CycleStateRaw || (exports.CycleStateRaw = CycleStateRaw = {}));
const RAW_TO_PHASE = {
    [CycleStateRaw.Prewash]: 'prewash',
    [CycleStateRaw.Prewash1]: 'prewash',
    [CycleStateRaw.EndPrewash1]: 'prewash',
    [CycleStateRaw.AutoHotStart1]: 'prewash',
    [CycleStateRaw.AutoHotStart2]: 'prewash',
    [CycleStateRaw.AutoHotStart3]: 'prewash',
    [CycleStateRaw.Sensing]: 'sensing',
    [CycleStateRaw.MainWash]: 'main_wash',
    [CycleStateRaw.DiverterCal]: 'main_wash',
    [CycleStateRaw.Drying]: 'drying',
    [CycleStateRaw.Sanitizing]: 'sanitizing',
    [CycleStateRaw.Rinsing]: 'rinsing',
    [CycleStateRaw.TurbidityCal]: 'rinsing',
    [CycleStateRaw.FinalRinse]: 'rinsing',
    [CycleStateRaw.FinalRinseFill]: 'rinsing',
    [CycleStateRaw.Pause]: 'paused',
};
function rawCycleStateToPhase(raw) {
    return RAW_TO_PHASE[raw] ?? 'na';
}
// Operating mode (ERD 0x3001) — power/control state of the device.
var OperatingMode;
(function (OperatingMode) {
    OperatingMode[OperatingMode["LowPower"] = 0] = "LowPower";
    OperatingMode[OperatingMode["PowerUp"] = 1] = "PowerUp";
    OperatingMode[OperatingMode["Standby"] = 2] = "Standby";
    OperatingMode[OperatingMode["DelayStart"] = 3] = "DelayStart";
    OperatingMode[OperatingMode["Pause"] = 4] = "Pause";
    OperatingMode[OperatingMode["CycleActive"] = 5] = "CycleActive";
    OperatingMode[OperatingMode["EndOfCycle"] = 6] = "EndOfCycle";
    OperatingMode[OperatingMode["DownloadMode"] = 7] = "DownloadMode";
    OperatingMode[OperatingMode["SensorCheckMode"] = 8] = "SensorCheckMode";
    OperatingMode[OperatingMode["LoadActivationMode"] = 9] = "LoadActivationMode";
    OperatingMode[OperatingMode["Off"] = 11] = "Off";
    OperatingMode[OperatingMode["McOnlyMode"] = 17] = "McOnlyMode";
    OperatingMode[OperatingMode["WarningMode"] = 18] = "WarningMode";
    OperatingMode[OperatingMode["ControlLocked"] = 19] = "ControlLocked";
    OperatingMode[OperatingMode["CsmTripped"] = 20] = "CsmTripped";
    OperatingMode[OperatingMode["Invalid"] = 255] = "Invalid";
})(OperatingMode || (exports.OperatingMode = OperatingMode = {}));
function operatingModeToUiState(mode) {
    switch (mode) {
        case OperatingMode.Off:
        case OperatingMode.LowPower:
        case OperatingMode.DownloadMode:
        case OperatingMode.SensorCheckMode:
        case OperatingMode.LoadActivationMode:
        case OperatingMode.McOnlyMode:
        case OperatingMode.WarningMode:
        case OperatingMode.CsmTripped:
            return 'off';
        case OperatingMode.PowerUp:
        case OperatingMode.Standby:
            return 'standby';
        case OperatingMode.DelayStart:
            return 'delay';
        case OperatingMode.Pause:
            return 'paused';
        case OperatingMode.EndOfCycle:
            return 'complete';
        case OperatingMode.ControlLocked:
            return 'control_locked';
        case OperatingMode.CycleActive:
            return null; // CycleActive: defer to phase; caller picks based on CycleStateRaw
        default:
            return null;
    }
}
var DoorStatus;
(function (DoorStatus) {
    DoorStatus[DoorStatus["Open"] = 0] = "Open";
    DoorStatus[DoorStatus["Closed"] = 1] = "Closed";
    DoorStatus[DoorStatus["NotAvailable"] = 255] = "NotAvailable";
})(DoorStatus || (exports.DoorStatus = DoorStatus = {}));
// Energy estimation: PDT755SYV1FS is rated 240 kWh/year.
// ENERGY STAR standard: 215 cycles/year → 1.116 kWh per Normal cycle.
// Scale by cycle type factor.
exports.BASE_KWH_PER_CYCLE = 240 / 215; // ~1.116
// Cycle selection (ERD 0x321b) → energy multiplier relative to Normal.
// Mapped for PDT755SYV1FS actual cycles.
const CYCLE_ENERGY_FACTOR = {
    0x00: 1.1, // AutoSense (229 min, slightly more than Normal)
    0x01: 1.25, // Heavy (259 min)
    0x02: 1.0, // Normal (208 min, baseline)
    0x03: 0.3, // 1 Hr Wash (60 min)
    0x04: 0.08, // Rinse (16 min)
    0x05: 0.85, // Cascade P+ (178 min)
};
function cycleSelectionEnergyFactor(selection) {
    return CYCLE_ENERGY_FACTOR[selection] ?? 1.0;
}
// Estimated instantaneous power (watts) by UI state.
// Based on typical GE Profile dishwasher power draw per phase.
const PHASE_WATTS = {
    off: 0,
    standby: 2,
    delay: 2,
    sensing: 300,
    prewash: 300,
    main_wash: 1800,
    rinsing: 200,
    drying: 600,
    sanitizing: 1800,
    paused: 5,
    complete: 2,
    control_locked: 2,
};
function estimatedWatts(state) {
    return PHASE_WATTS[state] ?? 0;
}
