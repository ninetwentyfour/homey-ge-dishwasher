// Pure parsers from raw hex strings (as returned by SmartHQ REST/WS) to typed values.
//
// SmartHQ ERD values arrive as hex strings without a leading '0x' (e.g. "00", "01",
// "ffff"). Length encodes the type: 2 chars = uint8, 4 chars = uint16, etc. We
// always wrap parsing in try/catch at the call site and log raw hex on failure
// since value enums drift across appliance models.

export function parseHex(hex: string): number {
  const cleaned = hex.replace(/^0x/i, '').trim();
  if (cleaned.length === 0) return Number.NaN;
  return parseInt(cleaned, 16);
}

export function parseUint8(hex: string): number {
  return parseHex(hex) & 0xff;
}

export function parseUint16(hex: string): number {
  return parseHex(hex) & 0xffff;
}

// Time remaining is a uint16 in MINUTES. 0xffff means N/A.
export function parseTimeRemainingMinutes(hex: string): number | null {
  const v = parseUint16(hex);
  if (Number.isNaN(v) || v === 0xffff) return null;
  return v;
}

// Error ERD encodes [active flag (high nibble), error id (low nibble)] in one byte.
export interface DishwasherErrorState {
  active: boolean;
  errorId: number;
  raw: string;
}

export function parseErrorState(hex: string): DishwasherErrorState {
  const byte = parseUint8(hex);
  return {
    errorId: byte & 0x0f,
    active: (byte & 0xf0) !== 0,
    raw: hex,
  };
}

// Energy usage ERD (0x7010) — byte format TBD. We attempt common encodings:
// - uint32 big-endian Wh (watt-hours) → convert to kWh
// - uint16 big-endian Wh
// Returns kWh or null if unparseable.
export function parseEnergyUsageKwh(hex: string): number | null {
  const cleaned = hex.replace(/^0x/i, '').trim();
  if (cleaned.length === 0 || !/^[0-9a-f]+$/i.test(cleaned)) return null;

  // Parse as big-endian unsigned integer regardless of byte length
  const value = parseInt(cleaned, 16);
  if (Number.isNaN(value) || value === 0) return null;

  // GE typically reports in Wh — convert to kWh
  return value / 1000;
}
