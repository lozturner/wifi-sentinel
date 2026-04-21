"""
Device database: fingerprints, classifies, and persists device information.
"""
import json
import os
from datetime import datetime

# Common MAC OUI prefixes for vendor identification
OUI_TABLE = {
    "80:72:15": "Sky (Router)",
    "70:50:af": "Sky (Booster)",
    "b0:45:30": "Sky (TV Box)",
    "90:02:18": "Sky (TV Box)",
    "de:3b:1f": "Google (Pixel)",
    "d8:68:c3": "Samsung",
    "0a:b6:fd": "Samsung",
    "ea:1d:59": "Samsung",
    "0a:fb:d1": "Apple",
    "f8:54:b8": "Amazon",
    "5c:a3:9d": "Unknown Vendor",
    "c4:65:16": "Unknown Vendor",
    "20:a1:71": "Unknown Vendor",
    "74:d6:37": "Unknown Vendor",
    "7c:64:56": "Unknown Vendor",
    "68:b6:91": "Unknown Vendor",
    "d8:cb:8a": "Killer (PC NIC)",
    "c4:d0:e3": "Unknown Vendor",
    "c0:95:cf": "Unknown Vendor",
    "90:f8:2e": "Unknown Vendor",
    "74:ec:b2": "Unknown Vendor",
    "fc:8c:11": "Unknown Vendor",
    "96:c3:42": "Unknown Vendor",
}

# Device type guessing from name patterns
DEVICE_TYPE_PATTERNS = {
    "phone": ["pixel", "iphone", "galaxy-s", "galaxy-a", "oneplus", "huawei", "nokia", "motorola"],
    "tablet": ["tab", "ipad", "galaxy-tab"],
    "tv_box": ["sky+hd", "skyq", "firestick", "chromecast", "roku", "apple-tv"],
    "iot": ["amazon-", "echo", "alexa", "ring", "nest", "hue", "sonos"],
    "laptop": ["laptop", "macbook", "thinkpad", "surface"],
    "pc": ["desktop", "rose-laptop"],
    "booster": ["skybooster", "extender", "repeater"],
    "router": [],
}


def guess_device_type(name, mac, vendor):
    """Guess device type from name, MAC, and vendor."""
    name_lower = name.lower()
    for dtype, patterns in DEVICE_TYPE_PATTERNS.items():
        for pattern in patterns:
            if pattern in name_lower:
                return dtype
    if "Sky (Router)" in vendor:
        return "router"
    if "Sky (Booster)" in vendor:
        return "booster"
    if "Sky (TV Box)" in vendor:
        return "tv_box"
    if "Amazon" in vendor:
        return "iot"
    if "Apple" in vendor:
        return "phone"
    if "Google" in vendor:
        return "phone"
    if "Samsung" in vendor:
        return "phone"
    return "unknown"


def lookup_vendor(mac):
    """Look up vendor from MAC OUI table, with fallback to mac-vendor-lookup."""
    prefix = mac[:8]
    if prefix in OUI_TABLE:
        return OUI_TABLE[prefix]
    try:
        from mac_vendor_lookup import MacLookup
        vendor = MacLookup().lookup(mac)
        return vendor if vendor else "Unknown"
    except Exception:
        return "Unknown"


class DeviceDB:
    """Persistent device database stored as JSON."""

    def __init__(self, store_path):
        self.store_path = store_path
        self.devices_file = os.path.join(store_path, "devices.json")
        self.devices = {}  # keyed by MAC
        self._load()

    def _load(self):
        """Load devices from disk."""
        if os.path.exists(self.devices_file):
            try:
                with open(self.devices_file, "r") as f:
                    data = json.load(f)
                self.devices = data.get("devices", {})
            except (json.JSONDecodeError, IOError):
                self.devices = {}

    def save(self):
        """Persist devices to disk."""
        data = {
            "last_updated": datetime.now().isoformat(),
            "device_count": len(self.devices),
            "devices": self.devices,
        }
        with open(self.devices_file, "w") as f:
            json.dump(data, f, indent=2)

    def update_from_scan(self, scan_result):
        """Update device database from a scan result."""
        now = datetime.now().isoformat()
        seen_macs = set()

        for dev in scan_result.get("devices", []):
            mac = dev["mac"]
            seen_macs.add(mac)

            if mac not in self.devices:
                # New device discovered
                vendor = lookup_vendor(mac)
                dtype = guess_device_type(dev["name"], mac, vendor)
                self.devices[mac] = {
                    "mac": mac,
                    "name": dev["name"],
                    "vendor": vendor,
                    "type": dtype,
                    "first_seen": now,
                    "last_seen": now,
                    "connection": dev["connection"],
                    "ip": dev.get("ip", ""),
                    "rssi": dev.get("rssi"),
                    "latency": dev.get("latency"),
                    "online": True,
                    "owner": "",
                    "zone": "",
                    "custom_name": "",
                }
            else:
                # Update existing device
                existing = self.devices[mac]
                existing["last_seen"] = now
                existing["online"] = True
                existing["connection"] = dev["connection"]
                if dev.get("ip"):
                    existing["ip"] = dev["ip"]
                if dev.get("rssi") is not None:
                    existing["rssi"] = dev["rssi"]
                if dev.get("latency") is not None:
                    existing["latency"] = dev["latency"]
                # Update name if router gives a real one
                if dev["name"] != "UNKNOWN" and not existing.get("custom_name"):
                    existing["name"] = dev["name"]

        # Mark devices not in this scan as offline
        for mac, device in self.devices.items():
            if mac not in seen_macs:
                device["online"] = False

        self.save()

    def set_device_owner(self, mac, owner):
        """Assign an owner to a device."""
        if mac in self.devices:
            self.devices[mac]["owner"] = owner
            self.save()

    def set_device_zone(self, mac, zone):
        """Assign a zone/room to a device."""
        if mac in self.devices:
            self.devices[mac]["zone"] = zone
            self.save()

    def set_custom_name(self, mac, name):
        """Set a custom display name for a device."""
        if mac in self.devices:
            self.devices[mac]["custom_name"] = name
            self.save()

    def get_all(self):
        """Return all devices as a list."""
        return list(self.devices.values())

    def get_online(self):
        """Return only online devices."""
        return [d for d in self.devices.values() if d.get("online")]

    def get_by_owner(self, owner):
        """Return devices belonging to an owner."""
        return [d for d in self.devices.values() if d.get("owner") == owner]

    def get_summary(self):
        """Return a summary of the device database."""
        all_devs = list(self.devices.values())
        return {
            "total": len(all_devs),
            "online": sum(1 for d in all_devs if d.get("online")),
            "offline": sum(1 for d in all_devs if not d.get("online")),
            "wireless": sum(1 for d in all_devs if d.get("connection") == "Wireless"),
            "cabled": sum(1 for d in all_devs if d.get("connection") == "Cabled"),
            "types": {},
        }
