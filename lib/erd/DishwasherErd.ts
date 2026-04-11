// Dishwasher ERD codes (from simbaja/gehome Python SDK).
// Hex strings exactly as the SmartHQ REST API returns them.

export const DishwasherErd = {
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
} as const;

export type DishwasherErdKey = keyof typeof DishwasherErd;
export type DishwasherErdCode = (typeof DishwasherErd)[DishwasherErdKey];

// Reverse map: hex code -> friendly key
export const ErdCodeToKey: Record<string, DishwasherErdKey> = Object.fromEntries(
  Object.entries(DishwasherErd).map(([k, v]) => [v.toLowerCase(), k as DishwasherErdKey]),
);

// All ERDs we want to subscribe to / read at startup
export const TrackedErds: ReadonlyArray<DishwasherErdCode> = [
  DishwasherErd.CycleName,
  DishwasherErd.CycleState,
  DishwasherErd.OperatingMode,
  DishwasherErd.DoorStatus,
  DishwasherErd.TimeRemaining,
  DishwasherErd.Error,
];
