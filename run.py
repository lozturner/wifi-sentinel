"""
WiFi Sentinel - Entry Point
Launches the network scanner and web dashboard.
"""
import os
import sys
import webbrowser
import threading

# Add project root to path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from src.server import WifiSentinel


def main():
    store_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "store")
    app = WifiSentinel(store_path)

    # Open browser after a short delay
    def open_browser():
        import time
        time.sleep(1.5)
        webbrowser.open("http://localhost:5000")

    threading.Thread(target=open_browser, daemon=True).start()

    print("=" * 50)
    print("  WiFi Sentinel - Home Presence Detection")
    print("=" * 50)
    print(f"  Store: {store_path}")
    print(f"  Dashboard: http://localhost:5000")
    print(f"  Press Ctrl+C to stop")
    print("=" * 50)

    try:
        app.start(host="0.0.0.0", port=5001)
    except KeyboardInterrupt:
        print("\nShutting down...")
        app.stop()


if __name__ == "__main__":
    main()
