# ESP32 CSI Firmware Setup

## What This Does
Flashes your ESP32 with firmware that extracts WiFi Channel State Information (CSI) from your router's signals. CSI reveals fine-grained changes in the WiFi channel — when a person moves through the signal path, the CSI changes measurably, enabling human detection and location sensing.

## Quick Start

### Step 1: Edit Configuration
Open `esp32_config.json` and set your WiFi credentials:
```json
{
    "wifi_ssid": "YOUR_SKY_NETWORK_NAME",
    "wifi_password": "YOUR_WIFI_PASSWORD",
    "router_ip": "192.168.0.1"
}
```

### Step 2: Run the Flash Tool
```bash
python esp32/flash_esp32.py
```
This will detect your ESP32, check tools, and guide you through flashing.

### Step 3: Choose a Firmware

**Option A — ESPectre (Recommended for beginners)**
- No ESP-IDF needed, uses ESPHome
- Outputs motion detection + signal variance
- `pip install esphome` then flash the YAML config

**Option B — Espressif esp-csi (Full raw CSI data)**
- Requires ESP-IDF toolchain
- Outputs raw CSI subcarrier data over serial
- Best for research/advanced sensing

### Step 4: Verify
Once flashed, the ESP32 outputs CSI data over USB serial. WiFi Sentinel auto-detects it on the **Sensing** tab.

## How CSI Sensing Works
```
[Router] ----WiFi signal----> [ESP32]
              |
         Person walks through
         signal path, causing
         measurable distortion
              |
         CSI data changes →
         Movement detected!
```

The ESP32 sends ping packets to your router. The router's reply carries channel information. By analyzing amplitude and phase changes across 52+ subcarriers, we detect:
- **Movement**: Sudden CSI variance = someone moving
- **Presence**: Sustained variance above baseline = person in room
- **Breathing**: Slow periodic oscillation (0.1-0.5 Hz) = stationary person breathing

## Supported ESP32 Boards
- ESP32 (original WROOM/DevKitC)
- ESP32-S2
- ESP32-S3 (recommended)
- ESP32-C3
- ESP32-C6
