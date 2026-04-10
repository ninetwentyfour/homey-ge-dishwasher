import Homey from 'homey';

import { SmartHQClient } from './lib/SmartHQClient';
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
   * Convenience for the driver pair flow when creds are already saved: returns
   * dishwashers on the SmartHQ account, filtered by appliance type.
   */
  async listDishwashers(): Promise<Appliance[]> {
    const client = this.getSmartHQClient();
    const all = await client.listAppliances();
    return all.filter((a) => a.type === 'Dishwasher');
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
