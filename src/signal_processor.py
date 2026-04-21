"""
Signal Processor — Fuses CSI and RSSI data for location estimation.
"""
import json
import os
import math
from datetime import datetime


class SignalProcessor:
    """Fuses CSI sensor and RSSI scanner data into presence/location estimates."""

    def __init__(self, store_path):
        self.calibration_file = os.path.join(store_path, "signal_calibration.json")
        self.calibration = self._load_calibration()

        # State
        self.presence_confidence = 0.0  # 0-100
        self.estimated_zone = None
        self.signal_paths = {}  # path_id -> disruption level (0-1)
        self.person_position = None  # {x, y} on floor plan

        # Sensor positions (set during setup)
        self.esp32_position = None  # {x, y}
        self.router_position = None  # {x, y}
        self.booster_position = None  # {x, y}

    def _load_calibration(self):
        if os.path.exists(self.calibration_file):
            try:
                with open(self.calibration_file) as f:
                    return json.load(f)
            except (json.JSONDecodeError, IOError):
                pass
        return {"rooms": {}, "sensor_positions": {}}

    def save_calibration(self):
        self.calibration["sensor_positions"] = {
            "esp32": self.esp32_position,
            "router": self.router_position,
            "booster": self.booster_position,
        }
        with open(self.calibration_file, "w") as f:
            json.dump(self.calibration, f, indent=2)

    def set_positions(self, esp32_pos, router_pos, booster_pos):
        """Set sensor positions on the floor plan (x, y coordinates)."""
        self.esp32_position = esp32_pos
        self.router_position = router_pos
        self.booster_position = booster_pos
        self.save_calibration()

    def update(self, csi_status, rssi_status):
        """Process latest sensor data and update estimates."""
        csi_movement = csi_status.get("movement_score", 0)
        csi_presence = csi_status.get("presence_detected", False)
        rssi_movement = rssi_status.get("movement_detected", False)
        rssi_variance = rssi_status.get("rssi_variance", 0)

        # Fuse presence confidence
        csi_conf = min(100, csi_movement * 2) if csi_presence else csi_movement * 0.5
        rssi_conf = min(50, rssi_variance * 10) if rssi_movement else 0

        # Weighted fusion: CSI is much more reliable
        self.presence_confidence = min(100, csi_conf * 0.8 + rssi_conf * 0.2)

        # Update signal paths
        self._update_signal_paths(csi_status, rssi_status)

        # Estimate position on floor plan
        self._estimate_position(csi_status, rssi_status)

        # Estimate zone from CSI calibration
        csi_room = csi_status.get("estimated_room")
        if csi_room and csi_room.get("room"):
            self.estimated_zone = csi_room["room"]

        return self.get_status()

    def _update_signal_paths(self, csi_status, rssi_status):
        """Calculate disruption level for each signal path."""
        movement = csi_status.get("movement_score", 0)

        # ESP32 <-> Router path
        self.signal_paths["esp32_router"] = min(1.0, movement / 50.0)

        # ESP32 <-> Booster path (if RSSI data available)
        rssi_var = rssi_status.get("rssi_variance", 0)
        self.signal_paths["esp32_booster"] = min(1.0, rssi_var / 5.0)

        # Router <-> Booster path (estimated from combined data)
        self.signal_paths["router_booster"] = min(1.0,
            (movement * 0.5 + rssi_var * 2) / 50.0
        )

    def _estimate_position(self, csi_status, rssi_status):
        """Estimate person position on floor plan from signal disruptions."""
        if not self.esp32_position or not self.router_position:
            return

        movement = csi_status.get("movement_score", 0)
        if movement < 5:
            # No significant movement, don't update position
            return

        # Simple midpoint estimation: person is likely between ESP32 and router
        # Weighted by signal disruption level
        esp32 = self.esp32_position
        router = self.router_position

        # Disruption on ESP32-Router path means person is between them
        disruption = self.signal_paths.get("esp32_router", 0)
        if disruption > 0.1:
            # Weighted midpoint (biased toward where disruption is strongest)
            t = 0.3 + disruption * 0.4  # 0.3 to 0.7 along the path
            self.person_position = {
                "x": esp32["x"] + (router["x"] - esp32["x"]) * t,
                "y": esp32["y"] + (router["y"] - esp32["y"]) * t,
                "confidence": min(100, movement * 2),
            }

        # If booster RSSI also shows disruption, use triangulation
        if self.booster_position and self.signal_paths.get("esp32_booster", 0) > 0.1:
            booster = self.booster_position
            booster_disruption = self.signal_paths["esp32_booster"]
            # Adjust position toward booster path
            bt = 0.3 + booster_disruption * 0.4
            booster_point = {
                "x": esp32["x"] + (booster["x"] - esp32["x"]) * bt,
                "y": esp32["y"] + (booster["y"] - esp32["y"]) * bt,
            }
            if self.person_position:
                # Average the two estimates
                self.person_position["x"] = (self.person_position["x"] + booster_point["x"]) / 2
                self.person_position["y"] = (self.person_position["y"] + booster_point["y"]) / 2

    def get_status(self):
        """Get full signal processing status."""
        return {
            "presence_confidence": round(self.presence_confidence, 1),
            "estimated_zone": self.estimated_zone,
            "person_position": self.person_position,
            "signal_paths": {k: round(v, 2) for k, v in self.signal_paths.items()},
            "esp32_position": self.esp32_position,
            "router_position": self.router_position,
            "booster_position": self.booster_position,
        }
