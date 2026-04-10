"use strict";
// Pure parsers from raw hex strings (as returned by SmartHQ REST/WS) to typed values.
//
// SmartHQ ERD values arrive as hex strings without a leading '0x' (e.g. "00", "01",
// "ffff"). Length encodes the type: 2 chars = uint8, 4 chars = uint16, etc. We
// always wrap parsing in try/catch at the call site and log raw hex on failure
// since value enums drift across appliance models.
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseHex = parseHex;
exports.parseUint8 = parseUint8;
exports.parseUint16 = parseUint16;
exports.parseTimeRemainingMinutes = parseTimeRemainingMinutes;
exports.parseErrorState = parseErrorState;
function parseHex(hex) {
    const cleaned = hex.replace(/^0x/i, '').trim();
    if (cleaned.length === 0)
        return Number.NaN;
    return parseInt(cleaned, 16);
}
function parseUint8(hex) {
    return parseHex(hex) & 0xff;
}
function parseUint16(hex) {
    return parseHex(hex) & 0xffff;
}
// Time remaining is a uint16 in MINUTES. 0xffff means N/A.
function parseTimeRemainingMinutes(hex) {
    const v = parseUint16(hex);
    if (Number.isNaN(v) || v === 0xffff)
        return null;
    return v;
}
function parseErrorState(hex) {
    const byte = parseUint8(hex);
    return {
        errorId: byte & 0x0f,
        active: (byte & 0xf0) !== 0,
        raw: hex,
    };
}
