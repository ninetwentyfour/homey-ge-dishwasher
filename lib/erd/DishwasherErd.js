"use strict";
// Dishwasher ERD codes (from simbaja/gehome Python SDK).
// Hex strings exactly as the SmartHQ REST API returns them.
Object.defineProperty(exports, "__esModule", { value: true });
exports.TrackedErds = exports.ErdCodeToKey = exports.DishwasherErd = void 0;
exports.DishwasherErd = {
    CycleName: '0x301c',
    CycleState: '0x300e',
    OperatingMode: '0x3001',
    Reminders: '0x3003',
    UserSetting: '0x3007',
    Error: '0x3008',
    CycleCounts: '0x3009',
    PodsRemaining: '0x301f',
    DoorStatus: '0x3037',
    RemoteStartEnable: '0x3087',
    IsClean: '0xd003',
    TimeRemaining: '0xd004',
    CycleSelection: '0x321b',
};
// Reverse map: hex code -> friendly key
exports.ErdCodeToKey = Object.fromEntries(Object.entries(exports.DishwasherErd).map(([k, v]) => [v.toLowerCase(), k]));
// All ERDs we want to subscribe to / read at startup
exports.TrackedErds = [
    exports.DishwasherErd.CycleName,
    exports.DishwasherErd.CycleState,
    exports.DishwasherErd.OperatingMode,
    exports.DishwasherErd.DoorStatus,
    exports.DishwasherErd.TimeRemaining,
    exports.DishwasherErd.Error,
];
