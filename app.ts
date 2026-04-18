import Homey from 'homey';

import { SmartHQClient } from './lib/SmartHQClient';
import { SIMULATE_CYCLE } from './lib/devflags';
import type { Appliance, StoredTokens } from './lib/types';

const SETTINGS_KEY_USERNAME = 'smarthq.username';
const SETTINGS_KEY_PASSWORD = 'smarthq.password';
const SETTINGS_KEY_TOKENS = 'smarthq.tokens';

export default class GeDishwasherApp extends Homey.App {
  private client: SmartHQClient | null = null;

  override async onInit(): Promise<void> {
    this.log('GE Dishwasher (SmartHQ) app starting');

    const username = this.homey.settings.get(SETTINGS_KEY_USERNAME) as string | undefined;
    const password = this.homey.settings.get(SETTINGS_KEY_PASSWORD) as string | undefined;
    const tokens = this.homey.settings.get(SETTINGS_KEY_TOKENS) as StoredTokens | undefined;

    if (username && password) {
      this.log(`SmartHQ credentials present for ${username} — connecting`);
      try {
        await this.startClient({ username, password }, tokens);
      } catch (err) {
        this.error('Failed to start SmartHQ client at boot:', err);
      }
    } else {
      this.log('SmartHQ credentials not configured — pair a device to sign in');
    }

    if (SIMULATE_CYCLE) {
      this.log('DEV: --simulate flag set, starting simulated cycle in 30s');
      setTimeout(() => {
        try {
          this.simulateCycle();
        } catch (err) {
          this.error('simulateCycle failed:', err);
        }
      }, 30_000);
    }
  }

  /**
   * Called from the driver pair flow when the user submits credentials for
   * the first time. Validates by performing a login, then persists creds and
   * starts the singleton client.
   */
  async setCredentials(username: string, password: string): Promise<void> {
    this.log(`SmartHQ: setting credentials for ${username}`);

    // If a client is already running with different creds, tear it down first
    if (this.client) {
      this.client.disconnect();
      this.client = null;
    }

    const client = this.buildClient({ username, password });
    // Force a fresh login (no stored tokens)
    await client.ensureAuthenticated();

    this.homey.settings.set(SETTINGS_KEY_USERNAME, username);
    this.homey.settings.set(SETTINGS_KEY_PASSWORD, password);

    this.client = client;
    // Connect WebSocket asynchronously — pairing flow doesn't need to wait
    client.connectWebSocket().catch((err) => {
      this.error('SmartHQ WebSocket connect failed after pairing:', err);
    });
  }

  /**
   * Returns the singleton SmartHQClient. Throws if credentials have not been
   * configured. Drivers should catch and surface a friendly error.
   */
  getSmartHQClient(): SmartHQClient {
    if (!this.client) {
      throw new Error('SmartHQ client not configured. Pair a device to sign in.');
    }
    return this.client;
  }

  hasCredentials(): boolean {
    return Boolean(
      this.homey.settings.get(SETTINGS_KEY_USERNAME) &&
      this.homey.settings.get(SETTINGS_KEY_PASSWORD),
    );
  }

  getCurrentUsername(): string | null {
    return (this.homey.settings.get(SETTINGS_KEY_USERNAME) as string | undefined) ?? null;
  }

  /**
   * Sign out: clears credentials and tokens and disconnects the client.
   * Existing paired devices will surface a "not connected" state until
   * the user re-pairs (or signs in via the settings page in a future rev).
   */
  async signOut(): Promise<void> {
    this.log('SmartHQ: signing out');
    if (this.client) {
      this.client.disconnect();
      this.client = null;
    }
    this.homey.settings.unset(SETTINGS_KEY_USERNAME);
    this.homey.settings.unset(SETTINGS_KEY_PASSWORD);
    this.homey.settings.unset(SETTINGS_KEY_TOKENS);
  }

  /**
   * Status summary for the settings page.
   */
  getStatus(): {
    username: string | null;
    connected: boolean;
    devices: Array<{
      name: string;
      state: string | null;
      energy: number | null;
      power: number | null;
      pods: number | null;
    }>;
  } {
    const username = this.getCurrentUsername();
    const connected = this.client?.connected ?? false;
    const devices: Array<{
      name: string;
      state: string | null;
      energy: number | null;
      power: number | null;
      pods: number | null;
    }> = [];
    try {
      const driver = this.homey.drivers.getDriver('dishwasher');
      for (const device of driver.getDevices()) {
        devices.push({
          name: device.getName(),
          state: device.getCapabilityValue('dishwasher_cycle_state') as string | null,
          energy: device.getCapabilityValue('meter_power') as number | null,
          power: device.getCapabilityValue('measure_power') as number | null,
          pods: device.getCapabilityValue('dishwasher_pods_remaining') as number | null,
        });
      }
    } catch {
      // driver not ready
    }
    return { username, connected, devices };
  }

  /**
   * Reset cumulative energy counter for all devices.
   */
  async resetEnergy(): Promise<void> {
    const driver = this.homey.drivers.getDriver('dishwasher');
    for (const device of driver.getDevices()) {
      await device.setCapabilityValue('meter_power', 0);
      await device.setStoreValue('cumulativeKwh', 0);
    }
    this.log('Energy counters reset');
  }

  /**
   * Convenience for the driver pair flow when creds are already saved: returns
   * dishwashers on the SmartHQ account, filtered by appliance type.
   */
  async listDishwashers(): Promise<Appliance[]> {
    const client = this.getSmartHQClient();
    const all = await client.listAppliances();
    return all.filter((a) => a.type === 'Dishwasher');
  }

  /**
   * DEV ONLY: Simulate a 10-minute Normal cycle by emitting fake ERD events
   * through the client. Lets you verify energy estimation without running
   * the actual dishwasher.
   */
  simulateCycle(): void {
    const client = this.getSmartHQClient();
    // Use the real appliance ID from the first paired device
    const devices = this.homey.drivers.getDriver('dishwasher').getDevices();
    if (devices.length === 0) {
      this.error('simulateCycle: no paired dishwasher devices');
      return;
    }
    const applianceId = devices[0].getData().id as string;
    const totalMinutes = 10;
    const intervalSec = 30; // update every 30 seconds
    const steps = (totalMinutes * 60) / intervalSec;

    this.log(`=== SIMULATING ${totalMinutes}-min Normal cycle for ${applianceId} ===`);

    // Cycle selection = Normal (0x02)
    client.emit('erd', { applianceId, erd: '0x321b', value: '02' });
    // Time remaining = totalMinutes
    const totalHex = totalMinutes.toString(16).padStart(4, '0');
    client.emit('erd', { applianceId, erd: '0xd004', value: totalHex });
    // Operating mode = CycleActive (0x05)
    client.emit('erd', { applianceId, erd: '0x3001', value: '05' });
    // Cycle state = MainWash (0x03)
    client.emit('erd', { applianceId, erd: '0x300e', value: '03' });
    // Cycle name
    client.emit('erd', {
      applianceId,
      erd: '0x301c',
      value: Buffer.from('Simulated ').toString('hex'),
    });

    let step = 0;
    const timer = setInterval(() => {
      step++;
      const remaining = Math.max(totalMinutes - (step * intervalSec) / 60, 0);
      const remainingInt = Math.round(remaining);
      const hex = remainingInt.toString(16).padStart(4, '0');

      // Vary cycle phase for realism
      let phaseHex = '03'; // main_wash
      if (remaining < totalMinutes * 0.3)
        phaseHex = '04'; // drying
      else if (remaining < totalMinutes * 0.5) phaseHex = '09'; // rinsing

      client.emit('erd', { applianceId, erd: '0xd004', value: hex });
      client.emit('erd', { applianceId, erd: '0x300e', value: phaseHex });
      this.log(`[sim] step ${step}/${steps}: remaining=${remainingInt}min phase=0x${phaseHex}`);

      if (step >= steps) {
        clearInterval(timer);
        // End of cycle
        client.emit('erd', { applianceId, erd: '0xd004', value: '0000' });
        client.emit('erd', { applianceId, erd: '0x300e', value: '1a' }); // CycleInactive
        client.emit('erd', { applianceId, erd: '0x3001', value: '06' }); // EndOfCycle
        this.log('=== SIMULATION COMPLETE ===');
      }
    }, intervalSec * 1000);
  }

  private async startClient(
    creds: { username: string; password: string },
    tokens: StoredTokens | undefined,
  ): Promise<void> {
    const client = this.buildClient(creds, tokens);
    this.client = client;
    await client.ensureAuthenticated();
    client.connectWebSocket().catch((err) => {
      this.error('SmartHQ initial WebSocket connect failed:', err);
    });
  }

  private buildClient(
    creds: { username: string; password: string },
    tokens?: StoredTokens,
  ): SmartHQClient {
    return new SmartHQClient({
      credentials: creds,
      tokens,
      logger: { log: (...a) => this.log(...a), error: (...a) => this.error(...a) },
      onTokensUpdated: (next) => {
        this.homey.settings.set(SETTINGS_KEY_TOKENS, next);
      },
    });
  }
}

module.exports = GeDishwasherApp;
