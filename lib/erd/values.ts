// Dishwasher value enums (from simbaja/gehome Python SDK).
// Maps raw byte values to user-facing states.

// Cycle phase (ERD 0x300e). Decoded from a single byte.
export enum CycleStateRaw {
  NoChange = 0x00,
  Prewash = 0x01,
  Sensing = 0x02,
  MainWash = 0x03,
  Drying = 0x04,
  Sanitizing = 0x05,
  TurbidityCal = 0x06,
  DiverterCal = 0x07,
  Pause = 0x08,
  Rinsing = 0x09,
  Prewash1 = 0x0a,
  FinalRinse = 0x0b,
  EndPrewash1 = 0x0c,
  AutoHotStart1 = 0x0d,
  AutoHotStart2 = 0x0e,
  AutoHotStart3 = 0x0f,
  FinalRinseFill = 0x10,
  CycleInactive = 0x1a,
  Invalid = 0xff,
}

// Simplified phase shown to the user. Maps multiple raw states to one bucket.
export type SimpleCyclePhase =
  | 'prewash'
  | 'sensing'
  | 'main_wash'
  | 'rinsing'
  | 'drying'
  | 'sanitizing'
  | 'paused'
  | 'na';

const RAW_TO_PHASE: Record<number, SimpleCyclePhase> = {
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

export function rawCycleStateToPhase(raw: number): SimpleCyclePhase {
  return RAW_TO_PHASE[raw] ?? 'na';
}

// Operating mode (ERD 0x3001) — power/control state of the device.
export enum OperatingMode {
  LowPower = 0x00,
  PowerUp = 0x01,
  Standby = 0x02,
  DelayStart = 0x03,
  Pause = 0x04,
  CycleActive = 0x05,
  EndOfCycle = 0x06,
  DownloadMode = 0x07,
  SensorCheckMode = 0x08,
  LoadActivationMode = 0x09,
  Off = 0x0b,
  McOnlyMode = 0x11,
  WarningMode = 0x12,
  ControlLocked = 0x13,
  CsmTripped = 0x14,
  Invalid = 0xff,
}

// User-facing high-level state. Combines OperatingMode + CycleStateRaw.
export type DishwasherUiState =
  | 'off'
  | 'standby'
  | 'delay'
  | 'sensing'
  | 'prewash'
  | 'main_wash'
  | 'rinsing'
  | 'drying'
  | 'sanitizing'
  | 'paused'
  | 'complete'
  | 'control_locked';

export function operatingModeToUiState(mode: OperatingMode): DishwasherUiState | null {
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

export enum DoorStatus {
  Open = 0x00,
  Closed = 0x01,
  NotAvailable = 0xff,
}
