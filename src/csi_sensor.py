"""
ESP32 CSI Serial Receiver & Signal Processor.
Reads CSI data from ESP32 over USB serial, computes movement/presence metrics.
"""
import threading
import time
import math
import re
import json
import os
from collections import deque
from datetime import datetime

try:
    import serial
    import serial.tools.list_ports
    HAS_SERIAL = True
except ImportError:
    HAS_SERIAL = False

try:
    import numpy as np
    HAS_NUMPY = True
except ImportError:
    HAS_NUMPY = False


class CSISensor:
    """Receives and processes CSI data from ESP32 via USB serial."""

    def __init__(self, config_path=None):
        self.port = None
        self.serial_conn = None
        self.baud_rate = 921600
        self.connected = False
        self.running = False
        self._thread = None

        # CSI data buffers
        self.csi_buffer = deque(maxlen=200)  # Raw CSI frames
        self.amplitude_history = deque(maxlen=100)  # Per-frame mean amplitude
        self.movement_scores = deque(maxlen=50)  # Movement score history
        self.timestamp_history = deque(maxlen=200)

        # Computed metrics
        self.movement_score = 0.0  # 0-100, current movement level
        self.presence_detected = False
        self.breathing_detected = False
        self.breathing_rate = 0.0  # breaths per minute
        self.current_amplitudes = []  # Latest CSI amplitudes per subcarrier
        self.data_rate = 0.0  # frames per second
        self.frame_count = 0

        # Thresholds (tunable)
        self.movement_threshold = 15.0  # Variance above this = movement
        self.presence_threshold = 5.0   # Sustained variance above this = presence
        self.presence_window = 10       # frames to sustain for presence

        # Calibration
        self.baseline_amplitude = None  # Set during calibration
        self.calibration_data = {}      # room_name -> signal signature

        # Load config
        if config_path and os.path.exists(config_path):
            with open(config_path) as f:
                cfg = json.load(f)
                self.baud_rate = cfg.get("serial_baud", 921600)

    def detect_esp32_port(self):
        """Auto-detect ESP32 serial port."""
        if not HAS_SERIAL:
            return None

        esp_keywords = ["cp210", "ch340", "ch9102", "ftdi", "silicon labs", "usb-serial", "uart"]
        for port in serial.tools.list_ports.comports():
            desc = (port.description + " " + port.hwid).lower()
            if any(kw in desc for kw in esp_keywords):
                return port.device
        return None

    def connect(self, port=None):
        """Connect to ESP32 serial port."""
        if not HAS_SERIAL:
            print("[CSI] pyserial not installed. Run: pip install pyserial")
            return False

        if port is None:
            port = self.detect_esp32_port()
        if port is None:
            print("[CSI] No ESP32 detected on any serial port.")
            return False

        try:
            self.serial_conn = serial.Serial(
                port=port,
                baudrate=self.baud_rate,
                timeout=1
            )
            self.port = port
            self.connected = True
            print(f"[CSI] Connected to {port} at {self.baud_rate} baud")
            return True
        except Exception as e:
            print(f"[CSI] Connection failed: {e}")
            return False

    def disconnect(self):
        """Disconnect from serial port."""
        self.running = False
        if self._thread:
            self._thread.join(timeout=3)
        if self.serial_conn and self.serial_conn.is_open:
            self.serial_conn.close()
        self.connected = False
        print("[CSI] Disconnected")

    def start(self, port=None):
        """Start CSI data collection in background thread."""
        if not self.connected:
            if not self.connect(port):
                return False
        self.running = True
        self._thread = threading.Thread(target=self._read_loop, daemon=True)
        self._thread.start()
        return True

    def stop(self):
        """Stop CSI data collection."""
        self.running = False
        if self._thread:
            self._thread.join(timeout=3)

    def _read_loop(self):
        """Main serial reading loop."""
        last_rate_check = time.time()
        frames_since_check = 0

        while self.running and self.serial_conn and self.serial_conn.is_open:
            try:
                line = self.serial_conn.readline()
                if not line:
                    continue
                line = line.decode("utf-8", errors="ignore").strip()
                if not line:
                    continue

                # Try to parse CSI data from various firmware formats
                csi_data = self._parse_csi_line(line)
                if csi_data is not None:
                    self._process_csi_frame(csi_data)
                    self.frame_count += 1
                    frames_since_check += 1

                # Update data rate every second
                now = time.time()
                if now - last_rate_check >= 1.0:
                    self.data_rate = frames_since_check / (now - last_rate_check)
                    frames_since_check = 0
                    last_rate_check = now

            except serial.SerialException:
                print("[CSI] Serial connection lost")
                self.connected = False
                break
            except Exception as e:
                # Don't crash on parse errors
                pass

    def _parse_csi_line(self, line):
        """Parse CSI data from serial output. Handles multiple firmware formats."""

        # Format 1: Espressif esp-csi CSV format
        # CSI_DATA,mac,rssi,rate,sig_mode,mcs,bandwidth,smoothing,not_sounding,...,[csi_raw]
        if line.startswith("CSI_DATA"):
            parts = line.split(",")
            # Find the CSI raw data (usually in square brackets at the end)
            bracket_match = re.search(r'\[([^\]]+)\]', line)
            if bracket_match:
                raw_str = bracket_match.group(1)
                raw_values = [int(x.strip()) for x in raw_str.split() if x.strip().lstrip('-').isdigit()]
                return self._raw_to_amplitudes(raw_values)

        # Format 2: Simple CSI amplitude list
        # CSI: 12.3 45.6 78.9 ...
        if line.startswith("CSI:"):
            values = line[4:].strip().split()
            try:
                return [float(v) for v in values]
            except ValueError:
                return None

        # Format 3: JSON format (some custom firmwares)
        if line.startswith("{") and "csi" in line.lower():
            try:
                data = json.loads(line)
                if "csi" in data:
                    raw = data["csi"]
                    if isinstance(raw, list):
                        if all(isinstance(x, (int, float)) for x in raw):
                            return self._raw_to_amplitudes(raw) if len(raw) > 64 else raw
                if "amplitude" in data:
                    return data["amplitude"]
            except json.JSONDecodeError:
                pass

        # Format 4: ESPectre movement score (simpler output)
        # MOVEMENT:75.3
        if line.startswith("MOVEMENT:"):
            try:
                score = float(line.split(":")[1])
                # Convert to synthetic CSI-like data for consistent processing
                return [score] * 52  # Fake 52 subcarriers with uniform value
            except (ValueError, IndexError):
                pass

        return None

    def _raw_to_amplitudes(self, raw_values):
        """Convert raw CSI bytes (imaginary, real pairs) to amplitudes."""
        if len(raw_values) < 4:
            return None

        amplitudes = []
        # Skip first 4 bytes (invalid on ESP32)
        start = 4 if len(raw_values) > 8 else 0
        for i in range(start, len(raw_values) - 1, 2):
            imag = raw_values[i]
            real = raw_values[i + 1]
            amp = math.sqrt(imag * imag + real * real)
            amplitudes.append(amp)

        return amplitudes if len(amplitudes) >= 10 else None

    def _process_csi_frame(self, amplitudes):
        """Process a single CSI frame and update metrics."""
        now = datetime.now().isoformat()
        self.current_amplitudes = amplitudes
        self.timestamp_history.append(now)

        if HAS_NUMPY:
            amp_array = np.array(amplitudes, dtype=float)
            mean_amp = float(np.mean(amp_array))
        else:
            mean_amp = sum(amplitudes) / len(amplitudes) if amplitudes else 0

        self.amplitude_history.append(mean_amp)
        self.csi_buffer.append(amplitudes)

        # Compute movement score (variance of recent amplitudes)
        if len(self.amplitude_history) >= 5:
            recent = list(self.amplitude_history)[-20:]
            if HAS_NUMPY:
                variance = float(np.var(recent))
            else:
                mean = sum(recent) / len(recent)
                variance = sum((x - mean) ** 2 for x in recent) / len(recent)

            # Normalize to 0-100 scale
            self.movement_score = min(100.0, variance * 2.0)
            self.movement_scores.append(self.movement_score)

            # Presence detection (sustained movement above threshold)
            if len(self.movement_scores) >= self.presence_window:
                recent_scores = list(self.movement_scores)[-self.presence_window:]
                above_threshold = sum(1 for s in recent_scores if s > self.presence_threshold)
                self.presence_detected = above_threshold > (self.presence_window * 0.6)

        # Breathing detection (look for 0.1-0.5 Hz oscillation)
        if HAS_NUMPY and len(self.amplitude_history) >= 50:
            self._detect_breathing()

    def _detect_breathing(self):
        """Detect breathing from slow CSI oscillations using FFT."""
        signal = np.array(list(self.amplitude_history)[-100:])
        # Remove DC component
        signal = signal - np.mean(signal)
        if np.std(signal) < 0.1:
            self.breathing_detected = False
            return

        # Simple FFT
        fft = np.abs(np.fft.rfft(signal))
        freqs = np.fft.rfftfreq(len(signal), d=1.0 / self.data_rate if self.data_rate > 0 else 0.1)

        # Look for peaks in breathing range (0.1-0.5 Hz = 6-30 breaths/min)
        breathing_mask = (freqs >= 0.1) & (freqs <= 0.5)
        if np.any(breathing_mask):
            breathing_fft = fft[breathing_mask]
            breathing_freqs = freqs[breathing_mask]
            if len(breathing_fft) > 0 and np.max(breathing_fft) > np.mean(fft) * 2:
                peak_idx = np.argmax(breathing_fft)
                self.breathing_rate = breathing_freqs[peak_idx] * 60  # Convert to BPM
                self.breathing_detected = True
                return

        self.breathing_detected = False

    def calibrate_baseline(self, duration=10):
        """Record baseline CSI for empty room calibration."""
        print(f"[CSI] Calibrating baseline for {duration}s - ensure room is empty...")
        start = time.time()
        samples = []
        while time.time() - start < duration:
            if self.current_amplitudes:
                samples.append(list(self.current_amplitudes))
            time.sleep(0.1)

        if samples and HAS_NUMPY:
            self.baseline_amplitude = np.mean(samples, axis=0).tolist()
            print(f"[CSI] Baseline recorded ({len(samples)} frames)")
        elif samples:
            # Simple average without numpy
            n = len(samples)
            avg = [sum(s[i] for s in samples) / n for i in range(len(samples[0]))]
            self.baseline_amplitude = avg
            print(f"[CSI] Baseline recorded ({len(samples)} frames)")
        return self.baseline_amplitude

    def mark_room(self, room_name):
        """Mark current CSI signature as a room (for calibration)."""
        if not self.current_amplitudes:
            return False
        # Average last 30 frames
        recent = list(self.csi_buffer)[-30:]
        if not recent:
            return False

        if HAS_NUMPY:
            avg = np.mean(recent, axis=0).tolist()
        else:
            n = len(recent)
            avg = [sum(r[i] for r in recent) / n for i in range(len(recent[0]))]

        self.calibration_data[room_name] = {
            "amplitude": avg,
            "timestamp": datetime.now().isoformat(),
            "frame_count": len(recent),
        }
        print(f"[CSI] Room '{room_name}' calibrated with {len(recent)} frames")
        return True

    def estimate_room(self):
        """Estimate which calibrated room matches current signal."""
        if not self.calibration_data or not self.current_amplitudes:
            return None

        best_room = None
        best_distance = float("inf")
        current = self.current_amplitudes

        for room_name, data in self.calibration_data.items():
            cal = data["amplitude"]
            # Compute Euclidean distance (truncate to min length)
            min_len = min(len(current), len(cal))
            if HAS_NUMPY:
                dist = float(np.linalg.norm(
                    np.array(current[:min_len]) - np.array(cal[:min_len])
                ))
            else:
                dist = math.sqrt(sum((current[i] - cal[i]) ** 2 for i in range(min_len)))

            if dist < best_distance:
                best_distance = dist
                best_room = room_name

        return {"room": best_room, "confidence": max(0, 100 - best_distance)}

    def get_status(self):
        """Get current sensing status for API."""
        room_est = self.estimate_room()
        return {
            "connected": self.connected,
            "port": self.port,
            "baud_rate": self.baud_rate,
            "data_rate": round(self.data_rate, 1),
            "frame_count": self.frame_count,
            "movement_score": round(self.movement_score, 1),
            "presence_detected": self.presence_detected,
            "breathing_detected": self.breathing_detected,
            "breathing_rate": round(self.breathing_rate, 1) if self.breathing_detected else None,
            "current_amplitudes": self.current_amplitudes[-64:] if self.current_amplitudes else [],
            "amplitude_history": list(self.amplitude_history)[-50:],
            "movement_history": list(self.movement_scores)[-50:],
            "estimated_room": room_est,
            "calibrated_rooms": list(self.calibration_data.keys()),
            "has_baseline": self.baseline_amplitude is not None,
            "has_numpy": HAS_NUMPY,
            "has_serial": HAS_SERIAL,
        }

    def save_calibration(self, filepath):
        """Save calibration data to file."""
        data = {
            "baseline": self.baseline_amplitude,
            "rooms": self.calibration_data,
            "thresholds": {
                "movement": self.movement_threshold,
                "presence": self.presence_threshold,
            },
            "saved_at": datetime.now().isoformat(),
        }
        with open(filepath, "w") as f:
            json.dump(data, f, indent=2)

    def load_calibration(self, filepath):
        """Load calibration data from file."""
        if not os.path.exists(filepath):
            return False
        try:
            with open(filepath) as f:
                data = json.load(f)
            self.baseline_amplitude = data.get("baseline")
            self.calibration_data = data.get("rooms", {})
            thresholds = data.get("thresholds", {})
            self.movement_threshold = thresholds.get("movement", self.movement_threshold)
            self.presence_threshold = thresholds.get("presence", self.presence_threshold)
            print(f"[CSI] Calibration loaded: {len(self.calibration_data)} rooms")
            return True
        except Exception as e:
            print(f"[CSI] Failed to load calibration: {e}")
            return False
