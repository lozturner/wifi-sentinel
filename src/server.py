"""
Flask web server with WebSocket for real-time updates.
"""
import json
import threading
import time
import os

from flask import Flask, render_template, request, jsonify, send_from_directory
from flask_cors import CORS
from flask_sock import Sock

from .scanner import NetworkScanner
from .device_db import DeviceDB
from .presence import PresenceEngine
from .wifi_passwords import WiFiPasswordRetriever
from .wireshark import WiresharkIntegration
from .scan_history import ScanHistory
from .csi_sensor import CSISensor
from .rssi_scanner import RSSIScanner
from .signal_processor import SignalProcessor


class WifiSentinel:
    """Main application orchestrator."""

    def __init__(self, store_path):
        self.store_path = store_path
        os.makedirs(store_path, exist_ok=True)

        # Initialize components
        self.device_db = DeviceDB(store_path)
        self.presence = PresenceEngine(store_path)

        router_ip = self.presence.config.get("router_ip", "192.168.0.1")
        admin_pw = self.presence.get_admin_password()
        self.scanner = NetworkScanner(router_ip, admin_pw)

        # New modules
        self.wifi_passwords = WiFiPasswordRetriever()
        self.wireshark = WiresharkIntegration()
        self.scan_history = ScanHistory(store_path)

        # CSI Sensing
        esp32_config = os.path.join(os.path.dirname(store_path), "esp32", "esp32_config.json")
        self.csi_sensor = CSISensor(esp32_config if os.path.exists(esp32_config) else None)
        self.rssi_scanner = RSSIScanner()
        self.signal_processor = SignalProcessor(store_path)
        self._sensing_thread = None
        self._sensing_running = False

        # Load calibration if exists
        cal_file = os.path.join(store_path, "signal_calibration.json")
        self.csi_sensor.load_calibration(cal_file)

        # Flask app
        static_dir = os.path.join(os.path.dirname(__file__), "static")
        template_dir = os.path.join(os.path.dirname(__file__), "templates")
        self.app = Flask(
            __name__,
            static_folder=static_dir,
            template_folder=template_dir,
        )
        CORS(self.app)
        self.sock = Sock(self.app)

        # WebSocket clients
        self._ws_clients = []
        self._ws_lock = threading.Lock()

        # Scanner thread
        self._running = False
        self._scan_thread = None

        # Floor plan data
        self.floor_plan_file = os.path.join(store_path, "floor_plan.json")
        self.floor_plan = self._load_floor_plan()

        self._setup_routes()

    def _load_floor_plan(self):
        if os.path.exists(self.floor_plan_file):
            try:
                with open(self.floor_plan_file, "r") as f:
                    return json.load(f)
            except (json.JSONDecodeError, IOError):
                pass
        return {
            "rooms": [],
            "router_pos": {"x": 400, "y": 300},
            "booster_pos": {"x": 600, "y": 300},
            "device_positions": {},
            "background_image": None,
            "grid_size": 20,
            "width": 800,
            "height": 600,
        }

    def _save_floor_plan(self):
        with open(self.floor_plan_file, "w") as f:
            json.dump(self.floor_plan, f, indent=2)

    def _setup_routes(self):
        app = self.app

        @app.route("/")
        def index():
            return render_template("index.html")

        @app.route("/api/devices")
        def get_devices():
            return jsonify(self.device_db.get_all())

        @app.route("/api/devices/online")
        def get_online_devices():
            return jsonify(self.device_db.get_online())

        @app.route("/api/devices/summary")
        def get_summary():
            return jsonify(self.device_db.get_summary())

        @app.route("/api/device/<mac>/owner", methods=["POST"])
        def set_owner(mac):
            data = request.json
            self.device_db.set_device_owner(mac, data.get("owner", ""))
            return jsonify({"ok": True})

        @app.route("/api/device/<mac>/zone", methods=["POST"])
        def set_zone(mac):
            data = request.json
            self.device_db.set_device_zone(mac, data.get("zone", ""))
            return jsonify({"ok": True})

        @app.route("/api/device/<mac>/name", methods=["POST"])
        def set_name(mac):
            data = request.json
            self.device_db.set_custom_name(mac, data.get("name", ""))
            return jsonify({"ok": True})

        @app.route("/api/presence")
        def get_presence():
            presence = self.presence.update_presence(self.device_db)
            return jsonify(presence)

        @app.route("/api/presence/events")
        def get_events():
            return jsonify(self.presence.get_recent_events())

        @app.route("/api/presence/people", methods=["GET"])
        def get_people():
            return jsonify(self.presence.get_people())

        @app.route("/api/presence/people", methods=["POST"])
        def add_person():
            data = request.json
            self.presence.add_person(data["name"], data.get("device_macs", []))
            return jsonify({"ok": True})

        @app.route("/api/presence/people/<name>", methods=["DELETE"])
        def remove_person(name):
            self.presence.remove_person(name)
            return jsonify({"ok": True})

        @app.route("/api/floor_plan", methods=["GET"])
        def get_floor_plan():
            return jsonify(self.floor_plan)

        @app.route("/api/floor_plan", methods=["POST"])
        def save_floor_plan():
            self.floor_plan = request.json
            self._save_floor_plan()
            return jsonify({"ok": True})

        @app.route("/api/config", methods=["GET"])
        def get_config():
            cfg = self.presence.get_config()
            safe = {k: v for k, v in cfg.items() if k != "admin_password"}
            safe["has_password"] = bool(cfg.get("admin_password"))
            return jsonify(safe)

        @app.route("/api/config/password", methods=["POST"])
        def set_password():
            data = request.json
            pw = data.get("password", "")
            self.presence.set_admin_password(pw)
            self.scanner.sky_hub.admin_password = pw
            return jsonify({"ok": True})

        @app.route("/api/config/scan_interval", methods=["POST"])
        def set_scan_interval():
            data = request.json
            interval = max(3, min(60, int(data.get("interval", 5))))
            self.presence.config["scan_interval"] = interval
            self.presence.save_config()
            return jsonify({"ok": True, "interval": interval})

        @app.route("/api/scan/trigger", methods=["POST"])
        def trigger_scan():
            result = self._do_scan()
            return jsonify(result)

        @app.route("/api/scan/history")
        def get_scan_history():
            limit = request.args.get("limit", 50, type=int)
            return jsonify(self.scan_history.get_history(limit))

        # WiFi password routes
        @app.route("/api/wifi/status")
        def wifi_status():
            return jsonify({"has_adapter": self.wifi_passwords.has_wifi_adapter()})

        @app.route("/api/wifi/profiles")
        def wifi_profiles():
            if not self.wifi_passwords.has_wifi_adapter():
                return jsonify({"error": "no_adapter", "message": "No wireless adapter found on this system.", "profiles": []})
            return jsonify({"profiles": self.wifi_passwords.get_all()})

        # Wireshark routes
        @app.route("/api/wireshark/status")
        def wireshark_status():
            status = self.wireshark.check_tshark()
            status["install_instructions"] = self.wireshark.get_install_instructions()
            if status["installed"]:
                status["interfaces"] = self.wireshark.list_interfaces()
            return jsonify(status)

        @app.route("/api/wireshark/capture", methods=["POST"])
        def wireshark_capture():
            data = request.json or {}
            duration = max(5, min(60, int(data.get("duration", 10))))
            interface = data.get("interface")
            started = self.wireshark.start_capture_async(duration, interface)
            if started:
                return jsonify({"ok": True, "message": f"Capture started for {duration}s"})
            return jsonify({"ok": False, "message": "Capture already running"}), 409

        @app.route("/api/wireshark/capture/status")
        def wireshark_capture_status():
            return jsonify(self.wireshark.get_capture_status())

        # Sensing routes (CSI + RSSI)
        @app.route("/api/sensing/status")
        def sensing_status():
            csi = self.csi_sensor.get_status()
            rssi = self.rssi_scanner.get_status()
            signal = self.signal_processor.get_status()
            return jsonify({
                "csi": csi,
                "rssi": rssi,
                "signal": signal,
                "sensing_active": self._sensing_running,
            })

        @app.route("/api/sensing/start", methods=["POST"])
        def sensing_start():
            if self._sensing_running:
                return jsonify({"ok": True, "message": "Already running"})
            # Try to start CSI sensor
            csi_ok = self.csi_sensor.start()
            # Try to start RSSI scanner
            rssi_ok = self.rssi_scanner.start()
            if csi_ok or rssi_ok:
                self._start_sensing_loop()
                return jsonify({"ok": True, "csi": csi_ok, "rssi": rssi_ok})
            return jsonify({"ok": False, "message": "No sensors available. Connect ESP32 or WiFi adapter."})

        @app.route("/api/sensing/stop", methods=["POST"])
        def sensing_stop():
            self._stop_sensing_loop()
            self.csi_sensor.stop()
            self.rssi_scanner.stop()
            return jsonify({"ok": True})

        @app.route("/api/sensing/calibrate/baseline", methods=["POST"])
        def calibrate_baseline():
            duration = request.json.get("duration", 10) if request.json else 10
            threading.Thread(
                target=self.csi_sensor.calibrate_baseline,
                args=(duration,), daemon=True
            ).start()
            return jsonify({"ok": True, "message": f"Calibrating for {duration}s..."})

        @app.route("/api/sensing/calibrate/mark", methods=["POST"])
        def calibrate_mark_room():
            data = request.json
            room = data.get("room", "Unknown")
            ok = self.csi_sensor.mark_room(room)
            if ok:
                cal_file = os.path.join(self.store_path, "signal_calibration.json")
                self.csi_sensor.save_calibration(cal_file)
            return jsonify({"ok": ok, "room": room})

        @app.route("/api/sensing/positions", methods=["POST"])
        def set_sensor_positions():
            data = request.json
            self.signal_processor.set_positions(
                data.get("esp32"), data.get("router"), data.get("booster")
            )
            return jsonify({"ok": True})

        # WebSocket for real-time updates
        @self.sock.route("/ws")
        def ws_handler(ws):
            with self._ws_lock:
                self._ws_clients.append(ws)
            try:
                ws.send(json.dumps({
                    "type": "init",
                    "devices": self.device_db.get_all(),
                    "floor_plan": self.floor_plan,
                    "summary": self.device_db.get_summary(),
                    "events": self.presence.get_recent_events(20),
                }))
                while True:
                    data = ws.receive(timeout=30)
                    if data is None:
                        break
                    try:
                        msg = json.loads(data)
                        if msg.get("type") == "ping":
                            ws.send(json.dumps({"type": "pong"}))
                    except json.JSONDecodeError:
                        pass
            except Exception:
                pass
            finally:
                with self._ws_lock:
                    if ws in self._ws_clients:
                        self._ws_clients.remove(ws)

    def _broadcast(self, message):
        """Send a message to all connected WebSocket clients."""
        data = json.dumps(message)
        with self._ws_lock:
            dead = []
            for ws in self._ws_clients:
                try:
                    ws.send(data)
                except Exception:
                    dead.append(ws)
            for ws in dead:
                self._ws_clients.remove(ws)

    def _do_scan(self):
        """Run a single scan cycle and broadcast results."""
        scan_result = self.scanner.full_scan()
        self.device_db.update_from_scan(scan_result)
        presence = self.presence.update_presence(self.device_db)

        # Record scan history and check for changes
        self.scan_history.record(scan_result)
        changes = self.scan_history.compare_last_two()

        update = {
            "type": "update",
            "devices": self.device_db.get_all(),
            "summary": self.device_db.get_summary(),
            "presence": presence,
            "events": self.presence.get_recent_events(20),
            "scan": {
                "timestamp": scan_result["timestamp"],
                "number": scan_result["scan_number"],
                "rssi_available": scan_result["rssi_available"],
            },
            "changes": changes,
        }
        self._broadcast(update)
        return update

    def _scan_loop(self):
        """Background scanning loop."""
        while self._running:
            try:
                self._do_scan()
            except Exception as e:
                print(f"[Scan] Error: {e}")
            interval = self.presence.config.get("scan_interval", 5)
            time.sleep(interval)

    def _start_sensing_loop(self):
        """Start background sensing data broadcast loop."""
        if self._sensing_running:
            return
        self._sensing_running = True
        self._sensing_thread = threading.Thread(target=self._sensing_loop, daemon=True)
        self._sensing_thread.start()

    def _stop_sensing_loop(self):
        """Stop sensing broadcast loop."""
        self._sensing_running = False

    def _sensing_loop(self):
        """Broadcast sensing data to WebSocket clients at ~5Hz."""
        while self._sensing_running:
            try:
                csi = self.csi_sensor.get_status()
                rssi = self.rssi_scanner.get_status()
                signal = self.signal_processor.update(csi, rssi)
                self._broadcast({
                    "type": "sensing",
                    "csi": csi,
                    "rssi": rssi,
                    "signal": signal,
                })
            except Exception as e:
                print(f"[Sensing] Error: {e}")
            time.sleep(0.2)  # 5 Hz update rate

    def start(self, host="0.0.0.0", port=5000, debug=False):
        """Start the scanner and web server."""
        self._running = True
        self._scan_thread = threading.Thread(target=self._scan_loop, daemon=True)
        self._scan_thread.start()
        print(f"\n  WiFi Sentinel running at http://localhost:{port}\n")
        self.app.run(host=host, port=port, debug=debug)

    def stop(self):
        self._running = False
