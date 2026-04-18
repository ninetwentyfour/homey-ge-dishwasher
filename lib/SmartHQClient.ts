// SmartHQClient — portable EventEmitter that owns SmartHQ auth, REST, and WS.
//
// No Homey imports — unit-testable on plain Node. Wired into the Homey app
// from app.ts as a singleton, with the `logger` and `onTokensUpdated`
// callbacks injected by the app.

import { EventEmitter } from 'node:events';
import axios, { type AxiosInstance } from 'axios';
import WebSocket from 'ws';

import {
  API_URL,
  OAUTH2_REDIRECT_URI,
  SmartHQAuthError,
  getAccessToken,
  refreshAccessToken,
} from './auth';
import {
  noopLogger,
  type Appliance,
  type ErdEvent,
  type Logger,
  type SmartHQClientOptions,
  type SmartHQCredentials,
  type StoredTokens,
} from './types';

const REFRESH_LEEWAY_MS = 60 * 1000; // refresh 60 s before expiry
const KEEPALIVE_INTERVAL_MS = 30 * 1000;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 60 * 1000;

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
export interface SmartHQClient {
  on(event: 'erd', listener: (event: ErdEvent) => void): this;
  on(event: 'connected', listener: () => void): this;
  on(event: 'disconnected', listener: (reason: string) => void): this;
  on(event: 'tokens', listener: (tokens: StoredTokens) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  emit(event: 'erd', payload: ErdEvent): boolean;
  emit(event: 'connected'): boolean;
  emit(event: 'disconnected', reason: string): boolean;
  emit(event: 'tokens', tokens: StoredTokens): boolean;
  emit(event: 'error', err: Error): boolean;
}

export class SmartHQClient extends EventEmitter {
  private readonly credentials: SmartHQCredentials;
  private readonly logger: Logger;
  private readonly onTokensUpdated?: (tokens: StoredTokens) => void;

  private tokens: StoredTokens | null;
  private http: AxiosInstance;
  private ws: WebSocket | null = null;
  private wsHeartbeat: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private userId: string | null = null;
  private closed = false;

  constructor(opts: SmartHQClientOptions) {
    super();
    this.credentials = opts.credentials;
    this.logger = opts.logger ?? noopLogger;
    this.onTokensUpdated = opts.onTokensUpdated;
    this.tokens = opts.tokens ?? null;

    this.http = axios.create({ baseURL: API_URL });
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
  async ensureAuthenticated(): Promise<void> {
    if (!this.tokens) {
      await this.login();
      return;
    }
    if (this.tokens.expiresAt - Date.now() < REFRESH_LEEWAY_MS) {
      try {
        await this.refresh();
      } catch (err) {
        this.logger.error('SmartHQ token refresh failed, falling back to full login:', err);
        await this.login();
      }
    }
    this.scheduleRefresh();
  }

  private async login(): Promise<void> {
    this.logger.log('SmartHQ: performing full login');
    try {
      const tokenSet = await getAccessToken(this.credentials.username, this.credentials.password);
      this.applyTokens(tokenSet);
    } catch (err) {
      if (err instanceof SmartHQAuthError) throw err;
      throw new SmartHQAuthError(
        `SmartHQ login failed: ${(err as Error).message ?? err}`,
        'unknown',
      );
    }
  }

  private async refresh(): Promise<void> {
    if (!this.tokens?.refreshToken) {
      throw new Error('No refresh token available');
    }
    this.logger.log('SmartHQ: refreshing access token');
    const tokenSet = await refreshAccessToken(this.tokens.refreshToken);
    this.applyTokens(tokenSet);
  }

  private applyTokens(tokenSet: {
    access_token?: string;
    refresh_token?: string;
    expires_at?: number;
    expires_in?: number;
  }): void {
    if (!tokenSet.access_token) throw new Error('SmartHQ token response missing access_token');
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

  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    if (!this.tokens) return;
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
    if (typeof this.refreshTimer.unref === 'function') this.refreshTimer.unref();
  }

  // ─── REST ──────────────────────────────────────────────────────────────────

  async listAppliances(): Promise<Appliance[]> {
    await this.ensureAuthenticated();
    const res = await this.http.get('/appliance');
    this.userId = res.data?.userId ?? this.userId;
    const items = res.data?.items ?? [];
    return items.map((item: Record<string, unknown>) => ({
      applianceId: String(item.applianceId ?? ''),
      type: String(item.type ?? ''),
      brand: item.brand as string | undefined,
      model: item.model as string | undefined,
      nickname: item.nickname as string | undefined,
      serialNumber: item.serialNumber as string | undefined,
      online: item.online as boolean | undefined,
    }));
  }

  async getErd(applianceId: string, erd: string): Promise<string> {
    await this.ensureAuthenticated();
    const res = await this.http.get(`/appliance/${applianceId}/erd/${erd}`);
    return String(res.data?.value ?? '');
  }

  async setErd(applianceId: string, erd: string, value: string): Promise<void> {
    await this.ensureAuthenticated();
    if (!this.userId) await this.fetchUserId();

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
    } catch (err: unknown) {
      const axErr = err as { response?: { status?: number; data?: unknown } };
      this.logger.error(
        `setErd failed:`,
        axErr.response?.status,
        JSON.stringify(axErr.response?.data),
      );
      throw err;
    }
  }

  private async fetchUserId(): Promise<void> {
    const res = await this.http.get('/appliance');
    this.userId = res.data?.userId ?? null;
    if (!this.userId) throw new Error('SmartHQ: could not resolve userId');
    this.logger.log(`SmartHQ: resolved userId=${this.userId}`);
  }

  async listAllErds(applianceId: string): Promise<Array<{ erd: string; value: string }>> {
    await this.ensureAuthenticated();
    const res = await this.http.get(`/appliance/${applianceId}/erd`);
    const items = res.data?.items ?? [];
    return items.map((item: Record<string, unknown>) => ({
      erd: String(item.erd ?? '').toLowerCase(),
      value: String(item.value ?? ''),
    }));
  }

  // ─── WebSocket ─────────────────────────────────────────────────────────────

  async connectWebSocket(): Promise<void> {
    await this.ensureAuthenticated();
    this.closed = false;

    let endpoint: string;
    try {
      const res = await this.http.get('/websocket');
      endpoint = res.data?.endpoint;
      if (!endpoint) throw new Error('SmartHQ /websocket returned no endpoint');
    } catch (err) {
      this.logger.error('SmartHQ failed to fetch WebSocket endpoint:', err);
      this.scheduleReconnect();
      return;
    }

    this.logger.log(`SmartHQ: connecting WebSocket to ${endpoint}`);
    const ws = new WebSocket(endpoint);
    this.ws = ws;

    ws.on('open', () => {
      this.logger.log('SmartHQ WebSocket open; subscribing');
      this.reconnectAttempt = 0;
      ws.send(
        JSON.stringify({
          kind: 'websocket#subscribe',
          action: 'subscribe',
          resources: ['/appliance/*/erd/*'],
        }),
      );
      this.startHeartbeat();
      this.emit('connected');
    });

    ws.on('message', (raw: WebSocket.RawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
      } catch (err) {
        this.logger.error('SmartHQ WS: failed to parse message', err);
        return;
      }
      if (msg.kind === 'publish#erd') {
        const item = msg.item as Record<string, unknown> | undefined;
        if (!item) return;
        this.emit('erd', {
          applianceId: String(item.applianceId ?? ''),
          erd: String(item.erd ?? '').toLowerCase(),
          value: String(item.value ?? ''),
          timestamp: Date.now(),
        });
      }
    });

    ws.on('close', (_code: number, reason: Buffer) => {
      this.stopHeartbeat();
      const reasonStr = reason?.toString() ?? '';
      this.logger.log(`SmartHQ WebSocket closed: ${reasonStr}`);
      this.emit('disconnected', reasonStr);
      this.ws = null;
      if (!this.closed) this.scheduleReconnect();
    });

    ws.on('error', (err: Error) => {
      this.logger.error('SmartHQ WebSocket error:', err);
      this.emit('error', err);
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.wsHeartbeat = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({ kind: 'websocket#ping', id: 'keepalive-ping', action: 'ping' }),
        );
      }
    }, KEEPALIVE_INTERVAL_MS);
    if (typeof this.wsHeartbeat.unref === 'function') this.wsHeartbeat.unref();
  }

  private stopHeartbeat(): void {
    if (this.wsHeartbeat) {
      clearInterval(this.wsHeartbeat);
      this.wsHeartbeat = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    if (this.reconnectTimer) return;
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
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
  }

  disconnect(): void {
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
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  hasCredentials(): boolean {
    return Boolean(this.credentials.username && this.credentials.password);
  }

  getUserId(): string | null {
    return this.userId;
  }

  /**
   * Override redirect URI used in token grant. Used in tests; the production
   * value is hardcoded to OAUTH2_REDIRECT_URI in auth.ts.
   */
  static get redirectUri(): string {
    return OAUTH2_REDIRECT_URI;
  }
}
