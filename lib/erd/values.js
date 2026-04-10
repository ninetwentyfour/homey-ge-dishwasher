"use strict";
// Dishwasher value enums (from simbaja/gehome Python SDK).
// Maps raw byte values to user-facing states.
Object.defineProperty(exports, "__esModule", { value: true });
exports.DoorStatus = exports.OperatingMode = exports.CycleStateRaw = void 0;
exports.rawCycleStateToPhase = rawCycleStateToPhase;
exports.operatingModeToUiState = operatingModeToUiState;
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
