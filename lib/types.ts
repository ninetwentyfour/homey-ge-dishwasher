// Shared types for the SmartHQ client and Homey-facing layers.

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
}

export interface SmartHQCredentials {
  username: string;
  password: string;
}

export interface Appliance {
  applianceId: string; // canonical mac-style id used by REST + WS
  type: string; // e.g. "Dishwasher"
  brand?: string;
  model?: string;
  nickname?: string;
  serialNumber?: string;
  online?: boolean;
}

export interface ErdEvent {
  applianceId: string;
  erd: string; // lowercase hex with leading 0x
  value: string; // raw hex string (no 0x prefix typically)
  timestamp?: number;
}

export interface SmartHQClientOptions {
  credentials: SmartHQCredentials;
  tokens?: StoredTokens;
  logger?: Logger;
  onTokensUpdated?: (tokens: StoredTokens) => void;
}

export interface Logger {
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export const noopLogger: Logger = {
  log: () => {},
  error: () => {},
};
