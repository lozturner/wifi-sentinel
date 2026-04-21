"""
Presence detection engine: tracks who's home, arrivals/departures, zone changes.
"""
import json
import os
from datetime import datetime


class PresenceEngine:
    """Tracks people's presence based on their device connections."""

    def __init__(self, store_path):
        self.store_path = store_path
        self.log_file = os.path.join(store_path, "presence_log.json")
        self.config_file = os.path.join(store_path, "config.json")
        self.config = self._load_config()
        self.log = self._load_log()
        self._previous_state = {}  # owner -> online bool

    def _load_config(self):
        if os.path.exists(self.config_file):
            try:
                with open(self.config_file, "r") as f:
                    return json.load(f)
            except (json.JSONDecodeError, IOError):
                pass
        return {
            "scan_interval": 5,
            "router_ip": "192.168.0.1",
            "admin_password": "",
            "people": {},
        }

    def _load_log(self):
        if os.path.exists(self.log_file):
            try:
                with open(self.log_file, "r") as f:
                    data = json.load(f)
                return data.get("events", [])
            except (json.JSONDecodeError, IOError):
                pass
        return []

    def save_config(self):
        with open(self.config_file, "w") as f:
            json.dump(self.config, f, indent=2)

    def save_log(self):
        # Rotate if too large (keep last 5000 events)
        if len(self.log) > 5000:
            self.log = self.log[-5000:]
        data = {
            "last_updated": datetime.now().isoformat(),
            "event_count": len(self.log),
            "events": self.log,
        }
        with open(self.log_file, "w") as f:
            json.dump(data, f, indent=2)

    def set_admin_password(self, password):
        self.config["admin_password"] = password
        self.save_config()

    def get_admin_password(self):
        return self.config.get("admin_password", "")

    def add_person(self, name, device_macs):
        """Register a person with their device MACs."""
        self.config["people"][name] = {
            "name": name,
            "device_macs": device_macs,
        }
        self.save_config()

    def remove_person(self, name):
        if name in self.config["people"]:
            del self.config["people"][name]
            self.save_config()

    def update_presence(self, device_db):
        """Check presence for all registered people based on device states."""
        now = datetime.now().isoformat()
        presence = {}
        events = []

        for person_name, person_data in self.config.get("people", {}).items():
            macs = person_data.get("device_macs", [])
            # Person is home if ANY of their devices is online
            devices_status = []
            for mac in macs:
                devs = [d for d in device_db.get_all() if d["mac"] == mac]
                if devs:
                    devices_status.append({
                        "mac": mac,
                        "name": devs[0].get("custom_name") or devs[0].get("name"),
                        "online": devs[0].get("online", False),
                        "connection": devs[0].get("connection", ""),
                        "rssi": devs[0].get("rssi"),
                        "zone": devs[0].get("zone", ""),
                    })

            is_home = any(d["online"] for d in devices_status)
            was_home = self._previous_state.get(person_name, None)

            presence[person_name] = {
                "name": person_name,
                "home": is_home,
                "devices": devices_status,
                "last_change": now,
            }

            # Detect arrivals and departures
            if was_home is not None and was_home != is_home:
                event_type = "arrived" if is_home else "departed"
                event = {
                    "timestamp": now,
                    "person": person_name,
                    "event": event_type,
                }
                events.append(event)
                self.log.append(event)

            self._previous_state[person_name] = is_home

        if events:
            self.save_log()

        return presence

    def get_recent_events(self, count=50):
        """Return the most recent presence events."""
        return self.log[-count:]

    def get_people(self):
        """Return configured people."""
        return self.config.get("people", {})

    def get_config(self):
        return self.config
