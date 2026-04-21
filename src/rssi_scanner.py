"""
USB WiFi Adapter RSSI Scanner.
Uses the TP-Link adapter to monitor RSSI from router/booster signals.
RSSI fluctuations indicate human movement in the signal path.
"""
import subprocess
import re
import threading
import time
import math
from collections import deque
from datetime import datetime


class RSSIScanner:
    """Monitors RSSI from WiFi adapter to detect signal path disruptions."""

    def __init__(self):
        self.adapter_found = False
        self.adapter_name = None
        self.running = False
        self._thread = None

        # RSSI data
        self.rssi_history = deque(maxlen=200)  # (timestamp, rssi) tuples
        self.current_rssi = None
        self.rssi_router = None
        self.rssi_booster = None
        self.connected_ssid = None

        # Movement detection
        self.movement_detected = False
        self.rssi_variance = 0.0
        self.movement_threshold = 3.0  # dBm variance above this = movement

        # Scan interval
        self.scan_interval = 1.0  # seconds between RSSI reads

    def detect_adapter(self):
        """Check if a WiFi adapter is available."""
        try:
            result = subprocess.run(
                ["netsh", "wlan", "show", "interfaces"],
                capture_output=True, text=True, timeout=10
            )
            if "there is no wireless interface" in result.stdout.lower():
                self.adapter_found = False
                return False

            # Parse interface info
            name_match = re.search(r"Name\s*:\s*(.+)", result.stdout)
            ssid_match = re.search(r"SSID\s*:\s*(.+)", result.stdout)
            signal_match = re.search(r"Signal\s*:\s*(\d+)%", result.stdout)

            if name_match:
                self.adapter_name = name_match.group(1).strip()
                self.adapter_found = True
            if ssid_match:
                self.connected_ssid = ssid_match.group(1).strip()
            if signal_match:
                # Convert percentage to approximate dBm
                pct = int(signal_match.group(1))
                self.current_rssi = self._pct_to_dbm(pct)

            return self.adapter_found
        except Exception:
            return False

    def _pct_to_dbm(self, pct):
        """Convert Windows signal percentage to approximate dBm."""
        # Windows reports 0-100%, roughly maps to -100 to -30 dBm
        return -100 + (pct * 0.7)

    def _read_rssi(self):
        """Read current RSSI from the WiFi adapter."""
        try:
            result = subprocess.run(
                ["netsh", "wlan", "show", "interfaces"],
                capture_output=True, text=True, timeout=5
            )
            signal_match = re.search(r"Signal\s*:\s*(\d+)%", result.stdout)
            if signal_match:
                pct = int(signal_match.group(1))
                return self._pct_to_dbm(pct)
        except Exception:
            pass
        return None

    def _scan_networks(self):
        """Scan for nearby networks to get RSSI from router and booster."""
        try:
            result = subprocess.run(
                ["netsh", "wlan", "show", "networks", "mode=bssid"],
                capture_output=True, text=True, timeout=15
            )
            networks = []
            current = {}
            for line in result.stdout.splitlines():
                ssid_match = re.match(r"SSID \d+\s*:\s*(.+)", line.strip())
                bssid_match = re.match(r"BSSID \d+\s*:\s*([\da-f:]+)", line.strip(), re.I)
                signal_match = re.match(r"Signal\s*:\s*(\d+)%", line.strip())
                channel_match = re.match(r"Channel\s*:\s*(\d+)", line.strip())

                if ssid_match:
                    if current:
                        networks.append(current)
                    current = {"ssid": ssid_match.group(1).strip()}
                if bssid_match and current:
                    current["bssid"] = bssid_match.group(1).strip()
                if signal_match and current:
                    current["signal_pct"] = int(signal_match.group(1))
                    current["rssi_dbm"] = self._pct_to_dbm(current["signal_pct"])
                if channel_match and current:
                    current["channel"] = int(channel_match.group(1))

            if current:
                networks.append(current)
            return networks
        except Exception:
            return []

    def start(self):
        """Start background RSSI monitoring."""
        if not self.detect_adapter():
            print("[RSSI] No WiFi adapter found.")
            return False

        self.running = True
        self._thread = threading.Thread(target=self._monitor_loop, daemon=True)
        self._thread.start()
        print(f"[RSSI] Monitoring started on {self.adapter_name}")
        return True

    def stop(self):
        """Stop RSSI monitoring."""
        self.running = False
        if self._thread:
            self._thread.join(timeout=3)

    def _monitor_loop(self):
        """Main RSSI monitoring loop."""
        scan_counter = 0
        while self.running:
            try:
                # Read current connection RSSI (fast)
                rssi = self._read_rssi()
                if rssi is not None:
                    self.current_rssi = rssi
                    self.rssi_history.append({
                        "timestamp": datetime.now().isoformat(),
                        "rssi": rssi,
                    })
                    self._update_movement_detection()

                # Full network scan less frequently (every 10 iterations)
                scan_counter += 1
                if scan_counter % 10 == 0:
                    networks = self._scan_networks()
                    # Find router and booster by SSID
                    for net in networks:
                        ssid = net.get("ssid", "").lower()
                        if "sky" in ssid and "booster" not in ssid:
                            self.rssi_router = net.get("rssi_dbm")
                        if "booster" in ssid or "extender" in ssid:
                            self.rssi_booster = net.get("rssi_dbm")

            except Exception as e:
                print(f"[RSSI] Error: {e}")

            time.sleep(self.scan_interval)

    def _update_movement_detection(self):
        """Analyze RSSI history for movement detection."""
        if len(self.rssi_history) < 5:
            return

        recent = [h["rssi"] for h in list(self.rssi_history)[-20:]]
        mean = sum(recent) / len(recent)
        variance = sum((x - mean) ** 2 for x in recent) / len(recent)
        self.rssi_variance = variance
        self.movement_detected = variance > self.movement_threshold

    def get_status(self):
        """Get current RSSI monitoring status."""
        return {
            "adapter_found": self.adapter_found,
            "adapter_name": self.adapter_name,
            "connected_ssid": self.connected_ssid,
            "current_rssi": self.current_rssi,
            "rssi_router": self.rssi_router,
            "rssi_booster": self.rssi_booster,
            "rssi_variance": round(self.rssi_variance, 2),
            "movement_detected": self.movement_detected,
            "rssi_history": [
                {"timestamp": h["timestamp"], "rssi": round(h["rssi"], 1)}
                for h in list(self.rssi_history)[-50:]
            ],
            "monitoring": self.running,
        }
