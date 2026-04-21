"""
Network scanner: scrapes Sky Hub for connected devices, reads ARP table, pings subnet.
"""
import re
import subprocess
import time
import threading
import requests
from datetime import datetime


class SkyHubScraper:
    """Scrapes the Sky Hub homepage for connected device data (no auth needed)."""

    def __init__(self, router_ip="192.168.0.1", admin_password=None):
        self.router_ip = router_ip
        self.admin_password = admin_password
        self.base_url = f"http://{router_ip}"

    def scrape_devices(self):
        """Parse the attach_dev JS variable from the Sky Hub homepage."""
        try:
            resp = requests.get(self.base_url, timeout=5)
            resp.raise_for_status()
            html = resp.text

            # Extract the attach_dev variable: 'Name,MAC,Type<lf>Name,MAC,Type<lf>...'
            # Format: var i, j, k, attach_dev = '...'
            match = re.search(r"attach_dev\s*=\s*'([^']*)'", html)
            if not match:
                return []

            raw = match.group(1)
            devices = []
            for entry in raw.split("<lf>"):
                entry = entry.strip()
                if not entry:
                    continue
                parts = entry.split(",")
                if len(parts) >= 3:
                    devices.append({
                        "name": parts[0].strip(),
                        "mac": parts[1].strip().lower(),
                        "connection": parts[2].strip(),  # Wireless, Cabled, UnKnown
                    })
            return devices
        except Exception as e:
            print(f"[SkyHub] Scrape error: {e}")
            return []

    def scrape_wireless_status(self):
        """Scrape authenticated wireless status page for RSSI data."""
        if not self.admin_password:
            return {}
        try:
            session = requests.Session()
            session.auth = ("admin", self.admin_password)
            resp = session.get(
                f"{self.base_url}/sky_wireless_status.html", timeout=5
            )
            if resp.status_code == 401:
                return {}
            # Parse RSSI data from the wireless status page
            rssi_data = {}
            # Sky Hub wireless status page has JS vars with client info
            # Look for signal strength patterns
            for match in re.finditer(
                r"([\da-f:]{17})\s*.*?(-?\d+)\s*dBm", resp.text, re.IGNORECASE
            ):
                mac = match.group(1).lower()
                rssi = int(match.group(2))
                rssi_data[mac] = rssi
            return rssi_data
        except Exception as e:
            print(f"[SkyHub] Auth scrape error: {e}")
            return {}


class ARPScanner:
    """Reads the ARP table to map IPs to MACs."""

    @staticmethod
    def scan():
        """Parse arp -a output for IP-to-MAC mappings."""
        try:
            result = subprocess.run(
                ["arp", "-a"], capture_output=True, text=True, timeout=10
            )
            mappings = {}
            for line in result.stdout.splitlines():
                # Match: 192.168.0.1   80-72-15-36-ef-71   dynamic
                match = re.search(
                    r"(\d+\.\d+\.\d+\.\d+)\s+([\da-f]{2}[:-][\da-f]{2}[:-][\da-f]{2}[:-][\da-f]{2}[:-][\da-f]{2}[:-][\da-f]{2})",
                    line, re.IGNORECASE,
                )
                if match:
                    ip = match.group(1)
                    mac = match.group(2).replace("-", ":").lower()
                    if not mac.startswith("ff:ff") and not mac.startswith("01:00"):
                        mappings[mac] = ip
            return mappings
        except Exception as e:
            print(f"[ARP] Scan error: {e}")
            return {}


class PingScanner:
    """Pings the subnet to wake up ARP entries and check responsiveness."""

    def __init__(self, subnet="192.168.0", timeout_ms=100):
        self.subnet = subnet
        self.timeout_ms = timeout_ms

    def sweep(self, start=1, end=254):
        """Ping sweep a range of IPs. Returns dict of responsive IPs with latency."""
        responsive = {}

        def ping_host(ip):
            try:
                result = subprocess.run(
                    ["ping", "-n", "1", "-w", str(self.timeout_ms), ip],
                    capture_output=True, text=True, timeout=2,
                )
                if "TTL=" in result.stdout.upper() or "ttl=" in result.stdout:
                    # Extract latency
                    latency_match = re.search(r"time[=<](\d+)", result.stdout)
                    latency = int(latency_match.group(1)) if latency_match else 0
                    responsive[ip] = latency
            except Exception:
                pass

        threads = []
        for i in range(start, end + 1):
            ip = f"{self.subnet}.{i}"
            t = threading.Thread(target=ping_host, args=(ip,), daemon=True)
            threads.append(t)
            t.start()
            # Batch to avoid overwhelming the system
            if len(threads) >= 50:
                for t in threads:
                    t.join(timeout=3)
                threads = []

        for t in threads:
            t.join(timeout=3)

        return responsive


class NetworkScanner:
    """Combines all scanning methods into a single scan cycle."""

    def __init__(self, router_ip="192.168.0.1", admin_password=None):
        self.sky_hub = SkyHubScraper(router_ip, admin_password)
        self.arp = ARPScanner()
        self.ping = PingScanner(subnet=".".join(router_ip.split(".")[:3]))
        self._last_scan = None
        self._scan_count = 0

    def full_scan(self):
        """Run a complete scan cycle and return merged device data."""
        timestamp = datetime.now().isoformat()
        self._scan_count += 1

        # 1. Scrape Sky Hub for device list
        hub_devices = self.sky_hub.scrape_devices()

        # 2. Get ARP table for IP mappings
        arp_map = self.arp.scan()

        # 3. Ping sweep (only every 6th scan to reduce load ~30s interval)
        ping_results = {}
        if self._scan_count % 6 == 1:
            ping_results = self.ping.sweep()

        # 4. Try to get RSSI data (authenticated)
        rssi_data = self.sky_hub.scrape_wireless_status()

        # Merge everything
        devices = []
        for dev in hub_devices:
            mac = dev["mac"]
            ip = arp_map.get(mac, "")
            rssi = rssi_data.get(mac)
            latency = None
            if ip and ip in ping_results:
                latency = ping_results[ip]

            devices.append({
                "mac": mac,
                "name": dev["name"],
                "connection": dev["connection"],
                "ip": ip,
                "rssi": rssi,
                "latency": latency,
                "last_seen": timestamp,
            })

        self._last_scan = {
            "timestamp": timestamp,
            "scan_number": self._scan_count,
            "device_count": len(devices),
            "devices": devices,
            "rssi_available": bool(rssi_data),
        }

        return self._last_scan

    @property
    def last_scan(self):
        return self._last_scan
