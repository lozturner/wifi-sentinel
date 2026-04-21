"""
Scan history tracking for detecting new/disappeared devices.
"""
import json
import os
from datetime import datetime


class ScanHistory:
    """Tracks scan results over time for comparison."""

    def __init__(self, store_path, max_scans=100):
        self.history_file = os.path.join(store_path, "scan_history.json")
        self.max_scans = max_scans
        self._history = self._load()

    def _load(self):
        if os.path.exists(self.history_file):
            try:
                with open(self.history_file, "r") as f:
                    return json.load(f)
            except (json.JSONDecodeError, IOError):
                pass
        return []

    def _save(self):
        with open(self.history_file, "w") as f:
            json.dump(self._history[-self.max_scans:], f)

    def record(self, scan_result):
        """Record a scan summary."""
        devices = scan_result.get("devices", [])
        summary = {
            "timestamp": scan_result.get("timestamp", datetime.now().isoformat()),
            "scan_number": scan_result.get("scan_number", 0),
            "device_count": len(devices),
            "online_macs": [d["mac"] for d in devices],
            "device_names": {d["mac"]: d.get("name", "Unknown") for d in devices},
        }
        self._history.append(summary)
        if len(self._history) > self.max_scans:
            self._history = self._history[-self.max_scans:]
        self._save()

    def get_history(self, limit=50):
        """Return recent scan summaries."""
        return self._history[-limit:]

    def compare_last_two(self):
        """Compare the last two scans for changes."""
        if len(self._history) < 2:
            return {"new_devices": [], "disappeared_devices": [], "changes": False}

        prev = set(self._history[-2]["online_macs"])
        curr = set(self._history[-1]["online_macs"])
        names = self._history[-1].get("device_names", {})
        prev_names = self._history[-2].get("device_names", {})

        new_macs = curr - prev
        gone_macs = prev - curr

        new_devices = [{"mac": m, "name": names.get(m, "Unknown")} for m in new_macs]
        disappeared = [{"mac": m, "name": prev_names.get(m, "Unknown")} for m in gone_macs]

        return {
            "new_devices": new_devices,
            "disappeared_devices": disappeared,
            "changes": bool(new_devices or disappeared),
        }
