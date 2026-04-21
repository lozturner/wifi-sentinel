"""
ESP32 CSI Firmware Flashing Tool
Automates detection, configuration, and flashing of ESP32 for WiFi CSI sensing.
"""
import subprocess
import sys
import os
import json
import glob
import time
import re


def check_esptool():
    """Check if esptool is installed."""
    try:
        result = subprocess.run(
            [sys.executable, "-m", "esptool", "version"],
            capture_output=True, text=True, timeout=10
        )
        if result.returncode == 0:
            print(f"[OK] esptool found: {result.stdout.strip().splitlines()[0]}")
            return True
    except Exception:
        pass
    print("[!] esptool not found. Installing...")
    subprocess.run([sys.executable, "-m", "pip", "install", "esptool"], check=True)
    print("[OK] esptool installed.")
    return True


def detect_serial_ports():
    """Detect available serial ports (Windows)."""
    ports = []
    # Check COM ports on Windows
    try:
        import serial.tools.list_ports
        for port in serial.tools.list_ports.comports():
            info = {
                "port": port.device,
                "description": port.description,
                "hwid": port.hwid,
                "is_esp32": any(kw in (port.description + port.hwid).lower()
                               for kw in ["cp210", "ch340", "ch9102", "ftdi", "silicon labs", "usb-serial"]),
            }
            ports.append(info)
            marker = " <-- Likely ESP32" if info["is_esp32"] else ""
            print(f"  {port.device}: {port.description}{marker}")
    except ImportError:
        print("[!] pyserial not installed. Installing...")
        subprocess.run([sys.executable, "-m", "pip", "install", "pyserial"], check=True)
        return detect_serial_ports()
    return ports


def detect_esp32_chip(port):
    """Use esptool to detect the ESP32 chip type."""
    print(f"\n[*] Detecting chip on {port}...")
    try:
        result = subprocess.run(
            [sys.executable, "-m", "esptool", "--port", port, "chip_id"],
            capture_output=True, text=True, timeout=15
        )
        output = result.stdout + result.stderr
        # Parse chip type
        chip_match = re.search(r"Chip is (ESP32\S*)", output)
        if chip_match:
            chip = chip_match.group(1)
            print(f"[OK] Detected: {chip}")
            return chip
        if "Failed to connect" in output:
            print("[!] Failed to connect. Hold BOOT button while running this script.")
            return None
    except Exception as e:
        print(f"[!] Detection failed: {e}")
    return None


def check_esp_idf():
    """Check if ESP-IDF is installed."""
    idf_path = os.environ.get("IDF_PATH")
    if idf_path and os.path.exists(idf_path):
        print(f"[OK] ESP-IDF found at: {idf_path}")
        return True
    # Check common locations
    for path in [
        os.path.expanduser("~/esp/esp-idf"),
        "C:/Espressif/frameworks/esp-idf-v5.3",
        "C:/esp/esp-idf",
    ]:
        if os.path.exists(path):
            print(f"[OK] ESP-IDF found at: {path}")
            return True
    return False


def print_manual_instructions(chip, config):
    """Print step-by-step manual flashing instructions."""
    ssid = config.get("wifi_ssid", "YOUR_SSID")
    password = config.get("wifi_password", "YOUR_PASSWORD")
    router_ip = config.get("router_ip", "192.168.0.1")

    print("""
╔══════════════════════════════════════════════════════════════╗
║          ESP32 CSI Firmware — Manual Flash Guide             ║
╚══════════════════════════════════════════════════════════════╝

Since ESP-IDF is not installed, follow these steps to flash CSI firmware:

═══ OPTION A: ESPectre (Easiest — No ESP-IDF needed) ═══

1. Install ESPHome:
   pip install esphome

2. Create a file called 'espectre.yaml' with this content:

   esphome:
     name: wifi-sentinel-csi

   esp32:
     board: esp32dev

   wifi:
     ssid: "{ssid}"
     password: "{password}"

   external_components:
     - source: github://francescopace/espectre

   sensor:
     - platform: espectre
       name: "Movement Score"
       movement_threshold: 50

   binary_sensor:
     - platform: espectre
       name: "Motion Detected"

3. Flash: esphome run espectre.yaml

═══ OPTION B: Espressif esp-csi (Full CSI data — needs ESP-IDF) ═══

1. Install ESP-IDF:
   - Download from: https://dl.espressif.com/dl/esp-idf/
   - Or: git clone --recursive https://github.com/espressif/esp-idf.git
   - Run: install.bat (Windows) or install.sh (Linux/Mac)

2. Clone esp-csi:
   git clone https://github.com/espressif/esp-csi.git

3. Configure for your network:
   cd esp-csi/examples/get-started/csi_recv_router
   Edit main/app_main.c:
     - Set WIFI_SSID to "{ssid}"
     - Set WIFI_PASSWORD to "{password}"
     - Set ROUTER_IP to "{router_ip}"

4. Build and flash:
   idf.py set-target {chip.lower() if chip else 'esp32'}
   idf.py build
   idf.py -p COM? flash monitor

═══ OPTION C: Pre-built binary (if available) ═══

Check: https://github.com/espressif/esp-csi/releases
Download the binary for your chip and flash with:
   python -m esptool --port COM? write_flash 0x0 firmware.bin

After flashing, the ESP32 will output CSI data over USB serial.
WiFi Sentinel will auto-detect it on the Sensing tab.
""".format(ssid=ssid, password=password, router_ip=router_ip,
           chip=chip or "ESP32"))


def main():
    print("=" * 60)
    print("  WiFi Sentinel — ESP32 CSI Firmware Flasher")
    print("=" * 60)

    # Load config
    config_path = os.path.join(os.path.dirname(__file__), "esp32_config.json")
    config = {}
    if os.path.exists(config_path):
        with open(config_path) as f:
            config = json.load(f)
        print(f"[OK] Config loaded from {config_path}")
    else:
        print("[!] No config file found. Using defaults.")

    # Check esptool
    check_esptool()

    # Detect serial ports
    print("\n[*] Scanning serial ports...")
    ports = detect_serial_ports()
    if not ports:
        print("[!] No serial ports found. Plug in your ESP32 via USB.")
        return

    esp_ports = [p for p in ports if p["is_esp32"]]
    if esp_ports:
        port = esp_ports[0]["port"]
        print(f"\n[*] Using: {port} ({esp_ports[0]['description']})")
    else:
        print("\n[!] No ESP32-like port detected. Available ports:")
        for p in ports:
            print(f"    {p['port']}: {p['description']}")
        port = input("Enter COM port manually (e.g., COM3): ").strip()
        if not port:
            return

    # Detect chip
    chip = detect_esp32_chip(port)

    # Check ESP-IDF
    print("\n[*] Checking for ESP-IDF...")
    has_idf = check_esp_idf()

    if not has_idf:
        print("[!] ESP-IDF not found.")
        print_manual_instructions(chip, config)
    else:
        print("\n[OK] ESP-IDF available. You can build and flash directly:")
        print(f"     cd esp-csi/examples/get-started/csi_recv_router")
        print(f"     idf.py set-target {(chip or 'esp32').lower()}")
        print(f"     idf.py build")
        print(f"     idf.py -p {port} flash monitor")

    print(f"\n[*] Once flashed, WiFi Sentinel will auto-detect the ESP32")
    print(f"    on the Sensing tab and begin receiving CSI data.")


if __name__ == "__main__":
    main()
