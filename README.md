# GE Dishwasher (SmartHQ) - Homey Pro App

Monitor a GE dishwasher via the SmartHQ cloud API on Homey Pro.

**Model:** GE Profile PDT755SYV1FS (other GE/SmartHQ dishwashers may work)

## Features

- Cycle state (off, standby, sensing, prewash, washing, rinsing, drying, sanitizing, paused, complete)
- Cycle name (Normal, Heavy, etc.)
- Time remaining (minutes)
- Door open/closed
- Error alerts
- "Cycle finished" Flow trigger for automations
- Estimated energy usage (kWh) integrated with Homey Energy
- Estimated power draw (watts) by cycle phase

## Prerequisites

- Homey Pro (local, SDK v3)
- GE dishwasher paired to SmartHQ mobile app
- [Bun](https://bun.sh) installed
- Homey CLI: `bun install -g homey` (or use via `bunx`)

## Setup

```bash
cd ~/Projects/homey
bun install
bunx --bun homey login    # one-time — authenticates with your Athom account
```

## Commands

### Development

```bash
# Build TypeScript
bun run build

# Run on Homey Pro in dev mode (streams logs)
bun run dev

# Run with simulated 10-min cycle (starts 30s after boot)
bun run dev --simulate

# Run with WebSocket event logging
bun run dev --debug

# Both
bun run dev --simulate --debug
```

### Production

```bash
# Build + install persistently on Homey Pro (survives reboots)
bun install && bun run build && npm install --omit=dev && bunx --bun homey app install

# Validate app manifest
bunx --bun homey app validate
```

## Pairing

1. Open Homey mobile app
2. Devices > + > GE Dishwasher (SmartHQ) > Dishwasher
3. Enter your SmartHQ email and password
4. Select your dishwasher from the list

Credentials are stored at the app level (shared across all paired devices).

## Energy Estimation

The dishwasher has no built-in power meter. Energy data is estimated using the same approach as the SmartHQ app:

- **Base:** 240 kWh/year (EnergyGuide rating) / 215 cycles/year = ~1.116 kWh per Normal cycle
- **Cycle type scaling:** Heavy x1.25, Delicate x0.7, Quick x0.45, Eco x0.8, Rinse x0.25
- **Power by phase:** Main wash ~1800W, Rinsing ~200W, Drying ~600W, Sensing ~300W

Cumulative kWh is persisted across restarts.

## Project Structure

```
app.ts                     # Singleton SmartHQClient owner, simulation
api.ts                     # Settings page API (sign out)
lib/
  SmartHQClient.ts          # OAuth2 + REST + WebSocket client (no Homey deps)
  auth.ts                   # OIDC login flow (CSRF, MFA, terms handling)
  types.ts                  # Shared types
  devflags.ts               # Build flags (written by scripts/dev.ts)
  erd/
    DishwasherErd.ts         # ERD hex codes
    values.ts                # Enums + energy factors
    parsers.ts               # Hex string parsers
drivers/dishwasher/
  driver.ts                 # Pairing flow + Flow card registration
  device.ts                 # ERD -> capability mapping + energy estimation
  driver.compose.json       # Capabilities + pair views
.homeycompose/              # Source manifests (compiled into app.json)
settings/index.html         # App settings page (sign out)
scripts/dev.ts              # Dev runner with --simulate / --debug flags
```

## SmartHQ API Notes

- Auth: OAuth2/OIDC against `accounts.brillion.geappliances.com`
- REST: `api.brillion.geappliances.com/v1/`
- WebSocket: endpoint fetched via `GET /v1/websocket`, 30s keepalive ping
- Device properties use hex ERD codes (Entity Reference Descriptors)
- Individual `GET /erd/{code}` returns 400 on this model; use bulk `GET /erd` instead
- Client ID/secret are hardcoded in `lib/auth.ts` -- patch if GE rotates them

## Troubleshooting

- **No capabilities showing:** Remove and re-add the device after adding new capabilities
- **Auth fails:** Open SmartHQ mobile app and clear any pending MFA or terms prompts
- **WebSocket disconnects:** Normal -- auto-reconnects with exponential backoff
- **ERD 400 errors:** Expected for individual reads; bulk listing works fine
- **tsgo not found:** Run `bun install` first (npm install --omit=dev removes dev deps)
