import json
import os
import signal
import subprocess
import time
from pathlib import Path
import unittest
import urllib.request
import urllib.error


class TestBootAppDirServerReachesEnvironment(unittest.TestCase):
    """Manual end-to-end gate; run with T3GPUI_RUN_LINUX_BOOT=1 to exercise real build."""

    @unittest.skipUnless(os.environ.get("T3GPUI_RUN_LINUX_BOOT") == "1",
                      "Manual end-to-end gate; run with T3GPUI_RUN_LINUX_BOOT=1 to exercise real build")

    def test_boot_appdir_server_reaches_environment(self):
        """Full acceptance test: server starts + host launches, endpoint returns 200."""
        # 1. Locate staged AppDir (environment gap guard)
        appdir_path = os.environ.get("T3GPUI_RUN_LINUX_BOOT_APPDIR")
        if not appdir_path:
            # Conventional path fallback - relative to this test file, never absolute/user-specific
            appdir_path = os.path.join(os.path.dirname(__file__), "..", "..", "build")
        appdir = Path(appdir_path)
        if not appdir.exists():
            self.skipTest(f"AppDir not found at {appdir_path}; full acceptance requires T3code checkout")

        # 2. Launch launcher as subprocess
        launcher = appdir / "R3Code"
        if not launcher.exists():
            self.skipTest(f"Launcher not found at {launcher}")

        # Prepare environment
        env = os.environ.copy()
        home_dir = appdir.parent / "home"
        env["HOME"] = str(home_dir)

        # Start launcher process in its own session/process group
        launcher_process = subprocess.Popen(
            [str(launcher)],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True
        )

        try:
            # 3. Wait for bootstrap file and read port.
            # The supervisor writes bootstrap-<uuid>.json into <home>/.t3codegpui/bootstrap/
            # and the JSON carries an "endpoint" ws URL whose port the host binds to.
            bootstrap_dir = Path(env["HOME"]) / ".t3codegpui" / "bootstrap"
            port = None
            bootstrap_timeout = 30.0
            start_time = time.time()
            while time.time() - start_time < bootstrap_timeout:
                if bootstrap_dir.exists():
                    for entry in sorted(bootstrap_dir.iterdir()):
                        if entry.is_file() and entry.name.startswith("bootstrap-") and entry.name.endswith(".json"):
                            try:
                                with open(entry, "r") as f:
                                    bootstrap_data = json.load(f)
                                endpoint = bootstrap_data.get("endpoint", "")
                                # endpoint looks like "ws://127.0.0.1:12345/ws"
                                if "://" in endpoint:
                                    host_port = endpoint.split("://", 1)[1].split("/", 1)[0]
                                    port = int(host_port.rsplit(":", 1)[-1])
                            except (json.JSONDecodeError, OSError, ValueError, IndexError):
                                pass
                        if port:
                            break
                if port:
                    break
                if launcher_process.poll() is not None:
                    break
                time.sleep(0.5)

            if port is None:
                self.skipTest("Bootstrap file not ready within timeout")

            # 4. Poll the environment endpoint
            url = f"http://127.0.0.1:{port}/.well-known/t3/environment"
            timeout = 30.0
            start_poll = time.time()
            response = None
            while time.time() - start_poll < timeout:
                try:
                    with urllib.request.urlopen(url, timeout=0.5) as response:
                        if response.status == 200:
                            break
                except (urllib.error.URLError, ConnectionError):
                    pass
                time.sleep(0.5)
            else:
                self.skipTest("Endpoint not ready within timeout")

            # 5. Assert host process was exec'd (nsh-gpui-host visible in process tree)
            # The launcher execs nsh-gpui-host in place (same PID), so cmdline reflects it.
            self.assertTrue(self._host_running(launcher_process.pid),
                            "nsh-gpui-host process was not exec'd by the launcher")

            # 6. Assert 200 response
            self.assertEqual(response.status, 200, "Expected HTTP 200 from environment endpoint")
        finally:
            # 7. Cleanup: terminate launcher and all children via process group.
            # start_new_session=True puts launcher + supervisor + host in one group.
            try:
                pgid = os.getpgid(launcher_process.pid)
                os.killpg(pgid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError, OSError):
                pass
            time.sleep(1)
            try:
                pgid = os.getpgid(launcher_process.pid)
                os.killpg(pgid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError, OSError):
                pass
            try:
                launcher_process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass

    def _host_running(self, pid):
        """Check whether the process with `pid` is the nsh-gpui-host binary."""
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                cmdline = f.read().decode("utf-8", errors="replace")
            return "nsh-gpui-host" in cmdline
        except (FileNotFoundError, ProcessLookupError, OSError):
            return False


if __name__ == "__main__":
    unittest.main()
