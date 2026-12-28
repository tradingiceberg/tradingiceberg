# Insiderview MetaTrader 5 (MT5) Bridge EA

Zero-DLL native MQL5 Expert Advisor (`Insiderview_MT5_Bridge.mq5`) that connects any MetaTrader 5 broker (**Exness, IC Markets, Octa, XM, Pepperstone MT5, JustMarkets, Deriv**, etc.) directly to **Insiderview Desktop, Web & Mobile**.

## Supported Modes

| Mode | Bridge URL | Best For | Latency |
| --- | --- | --- | --- |
| **Desktop Local Bridge** | `http://127.0.0.1:41939` | Same PC running MT5 + Insiderview Desktop | ~250–400 ms |
| **Cloud Relay** | `https://insiderview-cloud-sync.insiderview-app.workers.dev/api/mt5` | Web Terminal & Android Mobile while MT5 runs on PC / Windows VPS | ~1–1.5 s |

## 3-Minute Setup

1. Open **Insiderview -> Connect Broker -> MetaTrader 5**.
2. Click **Start Local Bridge** (Desktop) or **Enable Cloud Relay** (Web/Mobile), then click **Download Pre-Filled `.mq5` EA** (or **Install to MT5 Experts** on Desktop).
3. In MetaTrader 5:
   - Press **Ctrl+O** (`Tools -> Options -> Expert Advisors`).
   - Check **Allow algorithmic trading** (optional if you only want Data Feed).
   - Check **Allow WebRequest for listed URL** and add:
     - `http://127.0.0.1:41939` (for Local Desktop Bridge), and/or
     - `https://insiderview-cloud-sync.insiderview-app.workers.dev` (for Cloud Relay).
4. Copy `Insiderview_MT5_Bridge.mq5` into `File -> Open Data Folder -> MQL5\Experts\`, open it in MetaEditor (F4), and click **Compile (F7)**.
5. Drag **Insiderview_MT5_Bridge** onto any chart in MT5 (e.g., `XAUUSD` or `EURUSD`). The on-chart HUD will show `Status: ONLINE` within 1 second!

## Safety Controls Built Into the EA

- **Zero DLLs:** Uses only built-in MT5 `WebRequest()` — no antivirus warnings, no native `.dll` files.
- **Data Feed Only Mode:** Set `InpAllowLiveOrders = false` to stream quotes & candles while blocking all order execution inside MT5.
- **Per-Order Lot Cap:** `InpMaxLotSize` (default `5.00` lots) hard-blocks oversized orders inside MT5.
- **Automatic Symbol Suffix & Filling Mode:** Automatically detects `XAUUSDm`, `XAUUSDc`, `.pro`, `.raw`, and broker `FOK`/`IOC`/`RETURN` filling modes.
