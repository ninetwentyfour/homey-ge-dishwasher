import Homey from 'homey';

import type GeDishwasherApp from '../../app';
import { LOG_WS_EVENTS } from '../../lib/devflags';
import { DishwasherErd } from '../../lib/erd/DishwasherErd';
import { parseErrorState, parseTimeRemainingMinutes, parseUint8 } from '../../lib/erd/parsers';
import {
  BASE_KWH_PER_CYCLE,
  DoorStatus,
  OperatingMode,
  cycleSelectionEnergyFactor,
  estimatedWatts,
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

const STORE_KEY_CUMULATIVE_KWH = 'cumulativeKwh';

export default class DishwasherDevice extends Homey.Device {
  private erdListener?: (event: ErdEvent) => void;
  private lastCycleState: DishwasherUiState | null = null;
  private lastOperatingMode: OperatingMode | null = null;
  private lastCyclePhase: ReturnType<typeof rawCycleStateToPhase> = 'na';

  // Energy estimation state
  private cycleSelection = 0x02; // default: Normal
  private cycleTotalMinutes: number | null = null; // initial time_remaining when cycle starts
  private cycleStartKwh = 0; // cumulative kWh at cycle start
  private cycleRunning = false;

  override async onInit(): Promise<void> {
    const id = this.getData().id as string;
    this.log(`DishwasherDevice init: ${id}`);

    // Add capabilities introduced after initial pairing
    for (const cap of ['meter_power', 'measure_power'] as const) {
      if (!this.hasCapability(cap)) {
        await this.addCapability(cap);
        this.log(`Added missing capability: ${cap}`);
      }
    }

    // Restore cumulative energy from store
    const stored = this.getStoreValue(STORE_KEY_CUMULATIVE_KWH) as number | null;
    if (stored !== null && stored > 0) {
      await this.setCapabilityIfChanged('meter_power', stored);
    }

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
      if (LOG_WS_EVENTS) this.log(`[ws] ERD ${event.erd} = ${event.value}`);
      this.handleErd(event).catch((err) => this.error('handleErd failed:', err));
    };
    client.on('erd', this.erdListener);

    // Seed initial values via bulk ERD listing
    try {
      await this.seedFromRest(client, id);
      this.setAvailable().catch(() => undefined);
    } catch (err) {
      this.error('Initial REST seed failed:', err);
    }
  }

  private async seedFromRest(
    client: ReturnType<GeDishwasherApp['getSmartHQClient']>,
    applianceId: string,
  ): Promise<void> {
    const allErds = await client.listAllErds(applianceId);
    for (const { erd, value } of allErds) {
      await this.handleErd({ applianceId, erd, value });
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
          if (minutes !== null) {
            await this.updateEnergyEstimate(minutes);
          }
          break;
        }
        case DishwasherErd.CycleSelection: {
          this.cycleSelection = parseUint8(event.value);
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
          break;
      }
    } catch (err) {
      this.log(`Failed to parse ERD ${erd} (raw=${event.value}): ${(err as Error).message}`);
    }
  }

  // ─── Energy estimation ───────────────────────────────────────────────────

  private async updateEnergyEstimate(currentMinutesRemaining: number): Promise<void> {
    const isRunning = this.cycleRunning;

    if (!isRunning) return;
    if (this.cycleTotalMinutes === null || this.cycleTotalMinutes <= 0) return;

    const elapsed = this.cycleTotalMinutes - currentMinutesRemaining;
    if (elapsed < 0) return;

    const progress = Math.min(elapsed / this.cycleTotalMinutes, 1);
    const factor = cycleSelectionEnergyFactor(this.cycleSelection);
    const cycleEstimate = BASE_KWH_PER_CYCLE * factor * progress;
    const totalKwh = Math.round((this.cycleStartKwh + cycleEstimate) * 1000) / 1000;

    await this.setCapabilityIfChanged('meter_power', totalKwh);
  }

  private async onCycleStarted(): Promise<void> {
    this.cycleRunning = true;
    this.cycleStartKwh = this.getCumulativeKwh();
    // Capture the initial time_remaining as the total cycle duration
    const currentRemaining = this.getCapabilityValue('dishwasher_time_remaining') as number | null;
    this.cycleTotalMinutes = currentRemaining && currentRemaining > 0 ? currentRemaining : null;
    this.log(
      `Cycle started: selection=0x${this.cycleSelection.toString(16)}, totalMin=${this.cycleTotalMinutes}, baseKwh=${this.cycleStartKwh.toFixed(3)}`,
    );
  }

  private async onCycleStopped(completed: boolean): Promise<void> {
    if (!this.cycleRunning) return;
    this.cycleRunning = false;

    if (completed) {
      // Add the full cycle's estimated kWh
      const factor = cycleSelectionEnergyFactor(this.cycleSelection);
      const cycleKwh = BASE_KWH_PER_CYCLE * factor;
      const totalKwh = Math.round((this.cycleStartKwh + cycleKwh) * 1000) / 1000;
      this.log(`Cycle complete: +${cycleKwh.toFixed(3)} kWh, total=${totalKwh.toFixed(3)} kWh`);
      await this.setCapabilityIfChanged('meter_power', totalKwh);
      await this.setStoreValue(STORE_KEY_CUMULATIVE_KWH, totalKwh);
    } else {
      // Cycle was cancelled/paused — keep whatever partial estimate we had
      const current = (this.getCapabilityValue('meter_power') as number) ?? this.cycleStartKwh;
      await this.setStoreValue(STORE_KEY_CUMULATIVE_KWH, current);
    }

    this.cycleTotalMinutes = null;
  }

  private getCumulativeKwh(): number {
    return (this.getStoreValue(STORE_KEY_CUMULATIVE_KWH) as number) ?? 0;
  }

  // ─── UI state ────────────────────────────────────────────────────────────

  private async recomputeUiState(): Promise<void> {
    let next: DishwasherUiState = 'standby';

    if (this.lastOperatingMode !== null) {
      const fromMode = operatingModeToUiState(this.lastOperatingMode);
      if (fromMode) {
        next = fromMode;
      } else if (this.lastOperatingMode === OperatingMode.CycleActive) {
        next = this.cyclePhaseToUiState(this.lastCyclePhase);
      }
    } else if (this.lastCyclePhase !== 'na') {
      next = this.cyclePhaseToUiState(this.lastCyclePhase);
    }

    const previous = this.lastCycleState;
    this.lastCycleState = next;

    await this.setCapabilityIfChanged('dishwasher_cycle_state', next);
    await this.setCapabilityIfChanged('onoff', RUNNING_STATES.has(next));
    await this.setCapabilityIfChanged('measure_power', estimatedWatts(next));

    // Track cycle start/stop for energy estimation
    const wasRunning = previous !== null && RUNNING_STATES.has(previous);
    const isRunning = RUNNING_STATES.has(next);

    if (!wasRunning && isRunning) {
      await this.onCycleStarted();
    } else if (wasRunning && !isRunning) {
      await this.onCycleStopped(next === 'complete');
      // Fire the flow trigger on complete
      if (next === 'complete') {
        const driver = this.driver as DishwasherDriver;
        driver.triggerCycleFinished(this);
      }
    }
  }

  private cyclePhaseToUiState(phase: ReturnType<typeof rawCycleStateToPhase>): DishwasherUiState {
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
  if (!/^[0-9a-f]+$/i.test(cleaned) || cleaned.length % 2 !== 0) return hex;
  let out = '';
  for (let i = 0; i < cleaned.length; i += 2) {
    const byte = parseInt(cleaned.slice(i, i + 2), 16);
    if (byte === 0) break;
    if (byte < 0x20 || byte > 0x7e) return hex;
    out += String.fromCharCode(byte);
  }
  return out.trim();
}

module.exports = DishwasherDevice;
