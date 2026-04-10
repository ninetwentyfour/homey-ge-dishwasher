"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const homey_1 = __importDefault(require("homey"));
const SmartHQClient_1 = require("./lib/SmartHQClient");
const SETTINGS_KEY_USERNAME = 'smarthq.username';
const SETTINGS_KEY_PASSWORD = 'smarthq.password';
const SETTINGS_KEY_TOKENS = 'smarthq.tokens';
class GeDishwasherApp extends homey_1.default.App {
    constructor() {
        super(...arguments);
        this.client = null;
    }
    async onInit() {
        this.log('GE Dishwasher (SmartHQ) app starting');
        const username = this.homey.settings.get(SETTINGS_KEY_USERNAME);
        const password = this.homey.settings.get(SETTINGS_KEY_PASSWORD);
        const tokens = this.homey.settings.get(SETTINGS_KEY_TOKENS);
        if (username && password) {
            this.log(`SmartHQ credentials present for ${username} — connecting`);
            try {
                await this.startClient({ username, password }, tokens);
            }
            catch (err) {
                this.error('Failed to start SmartHQ client at boot:', err);
            }
        }
        else {
            this.log('SmartHQ credentials not configured — pair a device to sign in');
        }
    }
    /**
     * Called from the driver pair flow when the user submits credentials for
     * the first time. Validates by performing a login, then persists creds and
     * starts the singleton client.
     */
    async setCredentials(username, password) {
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
    getSmartHQClient() {
        if (!this.client) {
            throw new Error('SmartHQ client not configured. Pair a device to sign in.');
        }
        return this.client;
    }
    hasCredentials() {
        return Boolean(this.homey.settings.get(SETTINGS_KEY_USERNAME) &&
            this.homey.settings.get(SETTINGS_KEY_PASSWORD));
    }
    getCurrentUsername() {
        return this.homey.settings.get(SETTINGS_KEY_USERNAME) ?? null;
    }
    /**
     * Sign out: clears credentials and tokens and disconnects the client.
     * Existing paired devices will surface a "not connected" state until
     * the user re-pairs (or signs in via the settings page in a future rev).
     */
    async signOut() {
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
    async listDishwashers() {
        const client = this.getSmartHQClient();
        const all = await client.listAppliances();
        return all.filter((a) => a.type === 'Dishwasher');
    }
    async startClient(creds, tokens) {
        const client = this.buildClient(creds, tokens);
        this.client = client;
        await client.ensureAuthenticated();
        client.connectWebSocket().catch((err) => {
            this.error('SmartHQ initial WebSocket connect failed:', err);
        });
    }
    buildClient(creds, tokens) {
        return new SmartHQClient_1.SmartHQClient({
            credentials: creds,
            tokens,
            logger: { log: (...a) => this.log(...a), error: (...a) => this.error(...a) },
            onTokensUpdated: (next) => {
                this.homey.settings.set(SETTINGS_KEY_TOKENS, next);
            },
        });
    }
}
exports.default = GeDishwasherApp;
module.exports = GeDishwasherApp;
