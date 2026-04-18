"use strict";
// SmartHQClient — portable EventEmitter that owns SmartHQ auth, REST, and WS.
//
// No Homey imports — unit-testable on plain Node. Wired into the Homey app
// from app.ts as a singleton, with the `logger` and `onTokensUpdated`
// callbacks injected by the app.
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SmartHQClient = void 0;
const node_events_1 = require("node:events");
const axios_1 = __importDefault(require("axios"));
const ws_1 = __importDefault(require("ws"));
const auth_1 = require("./auth");
const types_1 = require("./types");
const REFRESH_LEEWAY_MS = 60 * 1000; // refresh 60 s before expiry
const KEEPALIVE_INTERVAL_MS = 30 * 1000;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 60 * 1000;
class SmartHQClient extends node_events_1.EventEmitter {
    constructor(opts) {
        super();
        this.ws = null;
        this.wsHeartbeat = null;
        this.refreshTimer = null;
        this.reconnectTimer = null;
        this.reconnectAttempt = 0;
        this.userId = null;
        this.closed = false;
        this.credentials = opts.credentials;
        this.logger = opts.logger ?? types_1.noopLogger;
        this.onTokensUpdated = opts.onTokensUpdated;
        this.tokens = opts.tokens ?? null;
        this.http = axios_1.default.create({ baseURL: auth_1.API_URL });
        this.http.interceptors.request.use((config) => {
            if (this.tokens?.accessToken) {
                config.headers.set('Authorization', `Bearer ${this.tokens.accessToken}`);
            }
            return config;
        });
    }
    /**
     * Ensure we have a valid access token. Logs in if no tokens, refreshes if
     * expired or near expiry. Idempotent.
     */
    async ensureAuthenticated() {
        if (!this.tokens) {
            await this.login();
            return;
        }
        if (this.tokens.expiresAt - Date.now() < REFRESH_LEEWAY_MS) {
            try {
                await this.refresh();
            }
            catch (err) {
                this.logger.error('SmartHQ token refresh failed, falling back to full login:', err);
                await this.login();
            }
        }
        this.scheduleRefresh();
    }
    async login() {
        this.logger.log('SmartHQ: performing full login');
        try {
            const tokenSet = await (0, auth_1.getAccessToken)(this.credentials.username, this.credentials.password);
            this.applyTokens(tokenSet);
        }
        catch (err) {
            if (err instanceof auth_1.SmartHQAuthError)
                throw err;
            throw new auth_1.SmartHQAuthError(`SmartHQ login failed: ${err.message ?? err}`, 'unknown');
        }
    }
    async refresh() {
        if (!this.tokens?.refreshToken) {
            throw new Error('No refresh token available');
        }
        this.logger.log('SmartHQ: refreshing access token');
        const tokenSet = await (0, auth_1.refreshAccessToken)(this.tokens.refreshToken);
        this.applyTokens(tokenSet);
    }
    applyTokens(tokenSet) {
        if (!tokenSet.access_token)
            throw new Error('SmartHQ token response missing access_token');
        const expiresAt = tokenSet.expires_at
            ? tokenSet.expires_at * 1000
            : Date.now() + (tokenSet.expires_in ?? 3600) * 1000;
        this.tokens = {
            accessToken: tokenSet.access_token,
            refreshToken: tokenSet.refresh_token ?? this.tokens?.refreshToken ?? '',
            expiresAt,
        };
        this.emit('tokens', this.tokens);
        this.onTokensUpdated?.(this.tokens);
    }
    scheduleRefresh() {
        if (this.refreshTimer)
            clearTimeout(this.refreshTimer);
        if (!this.tokens)
            return;
        const ms = Math.max(this.tokens.expiresAt - Date.now() - REFRESH_LEEWAY_MS, 5000);
        this.refreshTimer = setTimeout(() => {
            this.refresh()
                .then(() => this.scheduleRefresh())
                .catch((err) => {
                this.logger.error('SmartHQ scheduled refresh failed:', err);
                // Try a full login on the next ensureAuthenticated()
                this.tokens = null;
            });
        }, ms);
        if (typeof this.refreshTimer.unref === 'function')
            this.refreshTimer.unref();
    }
    // ─── REST ──────────────────────────────────────────────────────────────────
    async listAppliances() {
        await this.ensureAuthenticated();
        const res = await this.http.get('/appliance');
        this.userId = res.data?.userId ?? this.userId;
        const items = res.data?.items ?? [];
        return items.map((item) => ({
            applianceId: String(item.applianceId ?? ''),
            type: String(item.type ?? ''),
            brand: item.brand,
            model: item.model,
            nickname: item.nickname,
            serialNumber: item.serialNumber,
            online: item.online,
        }));
    }
    async getErd(applianceId, erd) {
        await this.ensureAuthenticated();
        const res = await this.http.get(`/appliance/${applianceId}/erd/${erd}`);
        return String(res.data?.value ?? '');
    }
    async setErd(applianceId, erd, value) {
        await this.ensureAuthenticated();
        if (!this.userId)
            await this.fetchUserId();
        // Try uppercase with 0x prefix (e.g. "0x321B")
        const erdFormatted = '0x' + erd.replace(/^0x/i, '').toUpperCase();
        const body = {
            kind: 'appliance#erdListEntry',
            userId: this.userId,
            applianceId,
            erd: erdFormatted,
            value,
        };
        this.logger.log(`setErd: POST /appliance/${applianceId}/erd/${erdFormatted} value=${value}`);
        try {
            await this.http.post(`/appliance/${applianceId}/erd/${erdFormatted}`, body);
        }
        catch (err) {
            const axErr = err;
            this.logger.error(`setErd failed:`, axErr.response?.status, JSON.stringify(axErr.response?.data));
            throw err;
        }
    }
    async fetchUserId() {
        const res = await this.http.get('/appliance');
        this.userId = res.data?.userId ?? null;
        if (!this.userId)
            throw new Error('SmartHQ: could not resolve userId');
        this.logger.log(`SmartHQ: resolved userId=${this.userId}`);
    }
    async listAllErds(applianceId) {
        await this.ensureAuthenticated();
        const res = await this.http.get(`/appliance/${applianceId}/erd`);
        const items = res.data?.items ?? [];
        return items.map((item) => ({
            erd: String(item.erd ?? '').toLowerCase(),
            value: String(item.value ?? ''),
        }));
    }
    // ─── WebSocket ─────────────────────────────────────────────────────────────
    async connectWebSocket() {
        await this.ensureAuthenticated();
        this.closed = false;
        let endpoint;
        try {
            const res = await this.http.get('/websocket');
            endpoint = res.data?.endpoint;
            if (!endpoint)
                throw new Error('SmartHQ /websocket returned no endpoint');
        }
        catch (err) {
            this.logger.error('SmartHQ failed to fetch WebSocket endpoint:', err);
            this.scheduleReconnect();
            return;
        }
        this.logger.log(`SmartHQ: connecting WebSocket to ${endpoint}`);
        const ws = new ws_1.default(endpoint);
        this.ws = ws;
        ws.on('open', () => {
            this.logger.log('SmartHQ WebSocket open; subscribing');
            this.reconnectAttempt = 0;
            ws.send(JSON.stringify({
                kind: 'websocket#subscribe',
                action: 'subscribe',
                resources: ['/appliance/*/erd/*'],
            }));
            this.startHeartbeat();
            this.emit('connected');
        });
        ws.on('message', (raw) => {
            let msg;
            try {
                msg = JSON.parse(raw.toString());
            }
            catch (err) {
                this.logger.error('SmartHQ WS: failed to parse message', err);
                return;
            }
            if (msg.kind === 'publish#erd') {
                const item = msg.item;
                if (!item)
                    return;
                this.emit('erd', {
                    applianceId: String(item.applianceId ?? ''),
                    erd: String(item.erd ?? '').toLowerCase(),
                    value: String(item.value ?? ''),
                    timestamp: Date.now(),
                });
            }
        });
        ws.on('close', (_code, reason) => {
            this.stopHeartbeat();
            const reasonStr = reason?.toString() ?? '';
            this.logger.log(`SmartHQ WebSocket closed: ${reasonStr}`);
            this.emit('disconnected', reasonStr);
            this.ws = null;
            if (!this.closed)
                this.scheduleReconnect();
        });
        ws.on('error', (err) => {
            this.logger.error('SmartHQ WebSocket error:', err);
            this.emit('error', err);
        });
    }
    startHeartbeat() {
        this.stopHeartbeat();
        this.wsHeartbeat = setInterval(() => {
            if (this.ws?.readyState === ws_1.default.OPEN) {
                this.ws.send(JSON.stringify({ kind: 'websocket#ping', id: 'keepalive-ping', action: 'ping' }));
            }
        }, KEEPALIVE_INTERVAL_MS);
        if (typeof this.wsHeartbeat.unref === 'function')
            this.wsHeartbeat.unref();
    }
    stopHeartbeat() {
        if (this.wsHeartbeat) {
            clearInterval(this.wsHeartbeat);
            this.wsHeartbeat = null;
        }
    }
    scheduleReconnect() {
        if (this.closed)
            return;
        if (this.reconnectTimer)
            return;
        const delay = Math.min(RECONNECT_BASE_MS * 2 ** this.reconnectAttempt, RECONNECT_MAX_MS);
        this.reconnectAttempt += 1;
        this.logger.log(`SmartHQ: scheduling WebSocket reconnect in ${delay}ms`);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connectWebSocket().catch((err) => {
                this.logger.error('SmartHQ reconnect attempt failed:', err);
                this.scheduleReconnect();
            });
        }, delay);
        if (typeof this.reconnectTimer.unref === 'function')
            this.reconnectTimer.unref();
    }
    disconnect() {
        this.closed = true;
        if (this.refreshTimer) {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.stopHeartbeat();
        if (this.ws) {
            try {
                this.ws.close();
            }
            catch {
                // ignore
            }
            this.ws = null;
        }
    }
    get connected() {
        return this.ws?.readyState === ws_1.default.OPEN;
    }
    hasCredentials() {
        return Boolean(this.credentials.username && this.credentials.password);
    }
    getUserId() {
        return this.userId;
    }
    /**
     * Override redirect URI used in token grant. Used in tests; the production
     * value is hardcoded to OAUTH2_REDIRECT_URI in auth.ts.
     */
    static get redirectUri() {
        return auth_1.OAUTH2_REDIRECT_URI;
    }
}
exports.SmartHQClient = SmartHQClient;
