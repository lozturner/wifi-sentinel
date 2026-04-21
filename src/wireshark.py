"""
Wireshark/tshark integration for packet capture and analysis.
"""
import subprocess
import re
import threading
from collections import defaultdict


class WiresharkIntegration:
    """Manages tshark packet capture and analysis."""

    def __init__(self):
        self._capture_thread = None
        self._capture_result = None
        self._capture_running = False

    def check_tshark(self):
        """Check if tshark is installed and get version."""
        try:
            result = subprocess.run(
                ["tshark", "--version"],
                capture_output=True, text=True, timeout=10
            )
            if result.returncode == 0:
                version_match = re.search(r"TShark.*?(\d+\.\d+\.\d+)", result.stdout)
                version = version_match.group(1) if version_match else "unknown"
                # Find path
                path_result = subprocess.run(
                    ["where", "tshark"], capture_output=True, text=True, timeout=5
                )
                path = path_result.stdout.strip().splitlines()[0] if path_result.returncode == 0 else None
                return {"installed": True, "version": version, "path": path}
        except FileNotFoundError:
            pass
        except Exception:
            pass
        return {"installed": False, "version": None, "path": None}

    def list_interfaces(self):
        """List available capture interfaces."""
        try:
            result = subprocess.run(
                ["tshark", "-D"],
                capture_output=True, text=True, timeout=10
            )
            interfaces = []
            for line in result.stdout.splitlines():
                match = re.match(r"(\d+)\.\s+(.+?)(?:\s+\((.+?)\))?$", line.strip())
                if match:
                    interfaces.append({
                        "index": int(match.group(1)),
                        "name": match.group(2).strip(),
                        "description": match.group(3) or ""
                    })
            return interfaces
        except Exception:
            return []

    def capture_packets(self, duration=10, interface=None):
        """Run a tshark capture for the specified duration."""
        if self._capture_running:
            return {"error": "Capture already running"}

        iface_arg = ["-i", str(interface)] if interface else ["-i", "1"]
        cmd = [
            "tshark",
            *iface_arg,
            "-a", f"duration:{duration}",
            "-T", "fields",
            "-e", "frame.time_relative",
            "-e", "ip.src",
            "-e", "ip.dst",
            "-e", "_ws.col.Protocol",
            "-e", "frame.len",
            "-E", "separator=\t",
        ]

        try:
            result = subprocess.run(
                cmd, capture_output=True, text=True, timeout=duration + 15
            )
            packets = []
            for line in result.stdout.splitlines():
                parts = line.split("\t")
                if len(parts) >= 5:
                    packets.append({
                        "time": parts[0],
                        "src": parts[1],
                        "dst": parts[2],
                        "protocol": parts[3],
                        "length": int(parts[4]) if parts[4].isdigit() else 0,
                    })
            return {"packets": packets, "duration": duration, "packet_count": len(packets)}
        except subprocess.TimeoutExpired:
            return {"error": "Capture timed out", "packets": [], "packet_count": 0}
        except FileNotFoundError:
            return {"error": "tshark not found", "packets": [], "packet_count": 0}
        except Exception as e:
            return {"error": str(e), "packets": [], "packet_count": 0}

    def start_capture_async(self, duration=10, interface=None):
        """Start capture in background thread."""
        if self._capture_running:
            return False
        self._capture_running = True
        self._capture_result = None

        def run():
            result = self.capture_packets(duration, interface)
            result["analysis"] = self.analyze_capture(result.get("packets", []))
            self._capture_result = result
            self._capture_running = False

        self._capture_thread = threading.Thread(target=run, daemon=True)
        self._capture_thread.start()
        return True

    def get_capture_status(self):
        """Get current capture status and results."""
        if self._capture_running:
            return {"status": "running", "result": None}
        if self._capture_result:
            return {"status": "complete", "result": self._capture_result}
        return {"status": "idle", "result": None}

    def analyze_capture(self, packets):
        """Analyze captured packets for protocol distribution and top talkers."""
        if not packets:
            return {"protocols": {}, "top_talkers": [], "total_bytes": 0}

        protocols = defaultdict(int)
        talkers = defaultdict(int)
        total_bytes = 0

        for pkt in packets:
            proto = pkt.get("protocol", "Unknown")
            length = pkt.get("length", 0)
            protocols[proto] += 1
            if pkt.get("src"):
                talkers[pkt["src"]] += length
            total_bytes += length

        # Sort top talkers by bytes
        top_talkers = sorted(
            [{"ip": ip, "bytes": b} for ip, b in talkers.items()],
            key=lambda x: x["bytes"],
            reverse=True
        )[:20]

        return {
            "protocols": dict(protocols),
            "top_talkers": top_talkers,
            "total_bytes": total_bytes,
            "packet_count": len(packets),
        }

    @staticmethod
    def get_install_instructions():
        """Return installation instructions for Wireshark."""
        return {
            "winget": "winget install WiresharkFoundation.Wireshark",
            "choco": "choco install wireshark",
            "manual": "https://www.wireshark.org/download.html",
            "note": "After installing, ensure tshark.exe is in your PATH. "
                    "Default location: C:\\Program Files\\Wireshark\\tshark.exe"
        }
