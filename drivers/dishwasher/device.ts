import Homey from 'homey';

import type GeDishwasherApp from '../../app';
import { DishwasherErd } from '../../lib/erd/DishwasherErd';
import {
  parseErrorState,
  parseTimeRemainingMinutes,
  parseUint8,
} from '../../lib/erd/parsers';
import {
  CycleStateRaw,
  DoorStatus,
  OperatingMode,
  operatingModeToUiState,
  rawCycleStateToPhase,
  type DishwasherUiState,
} from '../../lib/erd/values';
import type { ErdEvent } from '../../lib/types';
import type DishwasherDriver from './driver';

const RUNNING_STATES: ReadonlySet<DishwasherUiState> = new Set<DishwasherUiState>([
  'sensing',
  'prewash',
  'main_wash',
  'rinsing',
  'drying',
  'sanitizing',
]);

export default class DishwasherDevice extends Homey.Device {
  private erdListener?: (event: ErdEvent) => void;
  private lastCycleState: DishwasherUiState | null = null;
  private lastOperatingMode: OperatingMode | null = null;
  private lastCyclePhase: ReturnType<typeof rawCycleStateToPhase> = 'na';

  override async onInit(): Promise<void> {
    const id = this.getData().id as string;
    this.log(`DishwasherDevice init: ${id}`);

    const app = this.homey.app as GeDishwasherApp;
    if (!app.hasCredentials()) {
      this.setUnavailable('SmartHQ account is not signed in. Re-pair this device.').catch(
        () => undefined,
      );
      return;
    }

    let client;
    try {
      client = app.getSmartHQClient();
    } catch (err) {
      this.error('SmartHQ client unavailable:', err);
      this.setUnavailable('SmartHQ client not available.').catch(() => undefined);
      return;
    }

    // Subscribe to ERD events for this appliance
    this.erdListener = (event: ErdEvent) => {
      if (event.applianceId !== id) return;
      this.handleErd(event).catch((err) => this.error('handleErd failed:', err));
    };
    client.on('erd', this.erdListener);

    // Seed initial values
    try {
      await this.seedFromRest(client, id);
      this.setAvailable().catch(() => undefined);
    } catch (err) {
      this.error('Initial REST seed failed:', err);
      // Don't mark unavailable — WS may still deliver state shortly
    }
  }

  private async seedFromRest(
    client: ReturnType<GeDishwasherApp['getSmartHQClient']>,
    applianceId: string,
  ): Promise<void> {
    const codes = [
      DishwasherErd.OperatingMode,
      DishwasherErd.CycleState,
      DishwasherErd.CycleName,
      DishwasherErd.DoorStatus,
      DishwasherErd.TimeRemaining,
      DishwasherErd.Error,
    ];
    for (const erd of codes) {
      try {
        const value = await client.getErd(applianceId, erd);
        await this.handleErd({ applianceId, erd: erd.toLowerCase(), value });
      } catch (err) {
        // Some ERDs are not exposed on every model — keep going.
        this.log(`seed: ERD ${erd} unavailable: ${(err as Error).message}`);
      }
    }
  }

  private async handleErd(event: ErdEvent): Promise<void> {
    const erd = event.erd.toLowerCase();
    try {
      switch (erd) {
        case DishwasherErd.OperatingMode:
          this.lastOperatingMode = parseUint8(event.value) as OperatingMode;
          await this.recomputeUiState();
          break;
        case DishwasherErd.CycleState: {
          const raw = parseUint8(event.value);
          this.lastCyclePhase = rawCycleStateToPhase(raw);
          await this.recomputeUiState();
          break;
        }
        case DishwasherErd.CycleName: {
          const name = decodeAsciiValue(event.value);
          await this.setCapabilityIfChanged('dishwasher_cycle_name', name);
          break;
        }
        case DishwasherErd.DoorStatus: {
          const door = parseUint8(event.value) as DoorStatus;
          await this.setCapabilityIfChanged('alarm_contact', door === DoorStatus.Open);
          break;
        }
        case DishwasherErd.TimeRemaining: {
          const minutes = parseTimeRemainingMinutes(event.value);
          await this.setCapabilityIfChanged('dishwasher_time_remaining', minutes ?? 0);
          break;
        }
        case DishwasherErd.Error: {
          const error = parseErrorState(event.value);
          await this.setCapabilityIfChanged('alarm_generic', error.active);
          if (error.active) {
            this.log(`Dishwasher reported error id=${error.errorId} (raw=${error.raw})`);
          }
          break;
        }
        default:
          // Unknown ERD — ignore quietly
          break;
      }
    } catch (err) {
      this.log(`Failed to parse ERD ${erd} (raw=${event.value}): ${(err as Error).message}`);
    }
  }

  private async recomputeUiState(): Promise<void> {
    let next: DishwasherUiState = 'standby';

    if (this.lastOperatingMode !== null) {
      const fromMode = operatingModeToUiState(this.lastOperatingMode);
      if (fromMode) {
        next = fromMode;
      } else if (this.lastOperatingMode === OperatingMode.CycleActive) {
        // Use the cycle phase if available
        next = this.cyclePhaseToUiState(this.lastCyclePhase);
      }
    } else if (this.lastCyclePhase !== 'na') {
      next = this.cyclePhaseToUiState(this.lastCyclePhase);
    }

    const previous = this.lastCycleState;
    this.lastCycleState = next;

    await this.setCapabilityIfChanged('dishwasher_cycle_state', next);
    await this.setCapabilityIfChanged('onoff', RUNNING_STATES.has(next));

    // Detect running -> complete transition for the Flow trigger
    if (previous && RUNNING_STATES.has(previous) && next === 'complete') {
      const driver = this.driver as DishwasherDriver;
      driver.triggerCycleFinished(this);
    }
  }

  private cyclePhaseToUiState(
    phase: ReturnType<typeof rawCycleStateToPhase>,
  ): DishwasherUiState {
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

  private async setCapabilityIfChanged(capability: string, value: unknown): Promise<void> {
    if (!this.hasCapability(capability)) return;
    if (this.getCapabilityValue(capability) === value) return;
    try {
      await this.setCapabilityValue(capability, value);
    } catch (err) {
      this.error(`Failed to set capability ${capability} = ${String(value)}:`, err);
    }
  }

  override async onDeleted(): Promise<void> {
    this.log('DishwasherDevice deleted');
    if (this.erdListener) {
      try {
        const app = this.homey.app as GeDishwasherApp;
        app.getSmartHQClient().off('erd', this.erdListener);
      } catch {
        // client may already be torn down
      }
      this.erdListener = undefined;
    }
  }
}

/**
 * Some SmartHQ string-valued ERDs (e.g. CycleName) are returned as the raw
 * UTF-8 bytes encoded as hex. Decode to a printable string and trim padding.
 */
function decodeAsciiValue(hex: string): string {
  const cleaned = hex.replace(/^0x/i, '');
  if (cleaned.length === 0) return '';
  // If it doesn't look like hex bytes, return as-is.
  if (!/^[0-9a-f]+$/i.test(cleaned) || cleaned.length % 2 !== 0) return hex;
  let out = '';
  for (let i = 0; i < cleaned.length; i += 2) {
    const byte = parseInt(cleaned.slice(i, i + 2), 16);
    if (byte === 0) break;
    if (byte < 0x20 || byte > 0x7e) return hex; // not printable ASCII
    out += String.fromCharCode(byte);
  }
  return out.trim();
}

module.exports = DishwasherDevice;
