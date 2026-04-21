"""
WiFi password retrieval from saved Windows profiles.
Uses netsh wlan commands to extract saved network credentials.
"""
import subprocess
import re


class WiFiPasswordRetriever:
    """Retrieves saved WiFi passwords from Windows."""

    def has_wifi_adapter(self):
        """Check if a wireless adapter is present."""
        try:
            result = subprocess.run(
                ["netsh", "wlan", "show", "interfaces"],
                capture_output=True, text=True, timeout=10
            )
            return "there is no wireless interface" not in result.stdout.lower() and result.returncode == 0
        except Exception:
            return False

    def list_profiles(self):
        """List all saved WiFi profile names."""
        try:
            result = subprocess.run(
                ["netsh", "wlan", "show", "profiles"],
                capture_output=True, text=True, timeout=10
            )
            profiles = []
            for line in result.stdout.splitlines():
                match = re.search(r"All User Profile\s*:\s*(.+)", line)
                if match:
                    profiles.append(match.group(1).strip())
            return profiles
        except Exception:
            return []

    def get_password(self, profile_name):
        """Get the password for a specific WiFi profile."""
        try:
            result = subprocess.run(
                ["netsh", "wlan", "show", "profile", f"name={profile_name}", "key=clear"],
                capture_output=True, text=True, timeout=10
            )
            info = {"name": profile_name, "password": None, "auth": None, "cipher": None}
            for line in result.stdout.splitlines():
                key_match = re.search(r"Key Content\s*:\s*(.+)", line)
                auth_match = re.search(r"Authentication\s*:\s*(.+)", line)
                cipher_match = re.search(r"Cipher\s*:\s*(.+)", line)
                if key_match:
                    info["password"] = key_match.group(1).strip()
                if auth_match:
                    info["auth"] = auth_match.group(1).strip()
                if cipher_match:
                    info["cipher"] = cipher_match.group(1).strip()
            return info
        except Exception:
            return {"name": profile_name, "password": None, "auth": None, "cipher": None}

    def get_all(self):
        """Get all saved WiFi profiles with passwords."""
        profiles = self.list_profiles()
        return [self.get_password(p) for p in profiles]
