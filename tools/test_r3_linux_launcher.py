"""Exercise the launcher with a fake host; never launch the R3 app."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

LAUNCHER_C = os.path.join(os.path.dirname(os.path.abspath(__file__)), "r3_linux_launcher.c")


class LauncherTest(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory(prefix="r3-launcher-fixture-")
        self.root = Path(self.tmpdir.name)
        self.home = self.root / "home"
        self.home.mkdir(mode=0o700)

        # Flat AppDir layout — all resources are direct siblings of the launcher
        for d in ("nsh", "nsh/assets", "theme", "r3-server", "python/bin"):
            (self.root / d).mkdir(parents=True, exist_ok=True)

        # Create required files as siblings at the AppDir root
        (self.root / "nsh-gpui-host").write_text("#!/bin/sh\nexit 0\n")
        (self.root / "nsh-gpui-host").chmod(0o755)
        (self.root / "nsh" / "bundle.nshc").write_text("{}")
        (self.root / "nsh" / "theme-built.json").write_text("{}")
        (self.root / "nsh" / "app.json").write_text("{}")
        (self.root / "nsh" / "capabilities.json").write_text("{}")
        (self.root / "r3-server" / "t3code").write_text("#!/bin/sh\nexit 0\n")
        (self.root / "r3-server" / "t3code").chmod(0o755)
        (self.root / "python" / "bin" / "python3.11").write_text(
            "#!/bin/sh\nexec /usr/bin/python3 \"$@\"\n"
        )
        (self.root / "python" / "bin" / "python3.11").chmod(0o755)
        (self.root / "theme" / "r3_theme_supervisor.py").write_text("pass\n")
        (self.root / "r3_server_supervisor.py").write_text("pass\n")

        # Compile launcher directly into the AppDir root
        self.launcher_bin = self.root / "R3Code"
        subprocess.run(
            [
                "clang",
                "-O2",
                "-Wall",
                "-Wextra",
                "-Werror",
                LAUNCHER_C,
                "-o",
                str(self.launcher_bin),
                "-ldl",
            ],
            check=True,
        )

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_launcher_forwards_runtime_flag(self):
        """Fake supervisor records its argv and exits 0; host is a recorder.
        Assert the recorded argv contains "--runtime" and NOT "--rust-runtime"."""
        # Fake supervisor: records sys.argv, writes dummy bootstrap path, exits 0
        supervisor = self.root / "r3_server_supervisor.py"
        supervisor.write_text(
            '''#!/usr/bin/env python3
import os, sys, json
with open(os.path.join(os.environ["HOME"], "supervisor-argv.json"), "w") as f:
    json.dump(sys.argv, f)
print("/tmp/dummy-bootstrap.json", flush=True)
sys.exit(0)
'''
        )
        supervisor.chmod(0o755)

        # Fake host: records its environment
        host = self.root / "nsh-gpui-host"
        host.write_text(
            '''#!/usr/bin/env python3
import os, sys, json
with open(os.path.join(os.environ["HOME"], "env-recording.json"), "w") as f:
    json.dump(dict(os.environ), f)
sys.exit(0)
'''
        )
        host.chmod(0o755)

        env = os.environ.copy()
        env["HOME"] = str(self.home)
        result = subprocess.run(
            [str(self.launcher_bin)], env=env, capture_output=True, text=True, timeout=30
        )
        self.assertEqual(result.returncode, 0, result.stderr)

        # Check supervisor's recorded argv
        argv_file = self.home / "supervisor-argv.json"
        self.assertTrue(argv_file.exists())
        recorded_argv = json.loads(argv_file.read_text())

        self.assertIn("--runtime", recorded_argv)
        self.assertNotIn("--rust-runtime", recorded_argv)

    def test_launcher_sets_bootstrap_env_from_supervisor_stdout(self):
        """Supervisor writes a bootstrap path to stdout then loops; kill it;
        Assert T3GPUI_BOOTSTRAP_FILE is set to that path."""
        # Fake supervisor: writes bootstrap path to stdout then loops
        supervisor = self.root / "r3_server_supervisor.py"
        bootstrap_path = "/tmp/test-bootstrap.json"
        supervisor.write_text(
            f'''#!/usr/bin/env python3
import os, sys, json, time
with open("{bootstrap_path}", "w") as f:
    json.dump({{"token": "test-token", "endpoint": "ws://127.0.0.1:1234", "serverEngine": "r3"}}, f)
print("{bootstrap_path}", flush=True)
while True:
    time.sleep(1)
'''
        )
        supervisor.chmod(0o755)

        # Fake host: reads T3GPUI_BOOTSTRAP_FILE and writes it for the test
        host = self.root / "nsh-gpui-host"
        host.write_text(
            '''#!/usr/bin/env python3
import os, sys, json, pathlib
bootstrap_file = os.environ.get("T3GPUI_BOOTSTRAP_FILE")
if bootstrap_file is None:
    sys.exit(1)
p = pathlib.Path(bootstrap_file)
value = json.loads(p.read_text())
assert value["token"] == "test-token"
assert value["endpoint"].startswith("ws://127.0.0.1:")
assert value["serverEngine"] == "r3"
pathlib.Path(os.environ["HOME"], "bootstrap-recorded.txt").write_text(bootstrap_file)
p.unlink()
sys.exit(0)
'''
        )
        host.chmod(0o755)

        env = os.environ.copy()
        env["HOME"] = str(self.home)
        result = subprocess.run(
            [str(self.launcher_bin)], env=env, capture_output=True, text=True, timeout=30
        )
        self.assertEqual(result.returncode, 0, result.stderr)

        # Check that bootstrap file was set correctly
        recorded = self.home / "bootstrap-recorded.txt"
        self.assertTrue(recorded.exists())
        self.assertEqual(recorded.read_text().strip(), bootstrap_path)

    def test_launcher_supervisor_exit_fails_launch(self):
        """Supervisor exits 2 before writing a bootstrap path; skip host exec;
        Assert launcher returns nonzero and prints "Could not start the local server"."""
        supervisor = self.root / "r3_server_supervisor.py"
        supervisor.write_text("#!/usr/bin/env python3\nimport sys\nsys.exit(2)\n")
        supervisor.chmod(0o755)

        host = self.root / "nsh-gpui-host"
        host.write_text("#!/bin/sh\nexit 0\n")
        host.chmod(0o755)

        env = os.environ.copy()
        env["HOME"] = str(self.home)
        result = subprocess.run(
            [str(self.launcher_bin)], env=env, capture_output=True, text=True, timeout=30
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Could not start the local server", result.stderr)

    def test_missing_webkit_fails_before_supervisor(self):
        """Compile with a bogus WebKitGTK soname; assert exit nonzero, both
        package names in stderr, and no supervisor spawned (no bootstrap file)."""
        bogus_bin = self.root / "R3Code-bogus-webkit"
        subprocess.run(
            [
                "clang",
                "-O2",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-DR3_WEBKIT_SO=\"libnothere.so\"",
                LAUNCHER_C,
                "-o",
                str(bogus_bin),
                "-ldl",
            ],
            check=True,
        )

        env = os.environ.copy()
        env["HOME"] = str(self.home)
        result = subprocess.run(
            [str(bogus_bin)], env=env, capture_output=True, text=True, timeout=30
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("libwebkit2gtk-4.1-0", result.stderr)
        self.assertIn("webkit2gtk-4.1", result.stderr)
        # No bootstrap file and no supervisor activity
        self.assertFalse((self.home / ".t3codegpui" / "bootstrap").exists())
        self.assertFalse((self.home / "supervisor-argv.json").exists())

    def test_default_sonames_reach_supervisor(self):
        """Default sonames (no -D overrides) must not die in the probes; the
        supervisor path is reachable and the launch exits 0."""
        supervisor = self.root / "r3_server_supervisor.py"
        supervisor.write_text(
            '''#!/usr/bin/env python3
import os, sys, json
with open(os.path.join(os.environ["HOME"], "supervisor-argv.json"), "w") as f:
    json.dump(sys.argv, f)
print("/tmp/dummy-bootstrap.json", flush=True)
sys.exit(0)
'''
        )
        supervisor.chmod(0o755)

        host = self.root / "nsh-gpui-host"
        host.write_text("#!/bin/sh\nexit 0\n")
        host.chmod(0o755)

        env = os.environ.copy()
        env["HOME"] = str(self.home)
        result = subprocess.run(
            [str(self.launcher_bin)], env=env, capture_output=True, text=True, timeout=30
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.home / "supervisor-argv.json").exists())


if __name__ == "__main__":
    unittest.main()
