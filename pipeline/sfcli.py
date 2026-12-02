"""Shared helpers for the pipeline scripts: locate Node and call editor tools through sf-cli."""
import json
import os
import shutil
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLI = os.path.join(REPO, "apps", "web", "mcp", "sf-cli.mjs")
HOME = os.path.expanduser(os.environ.get("SCREENFLOW_HOME", "~/.screenflow"))


def node_bin():
    """Node may not be on PATH (one macOS machine keeps it in ~/.local/node/bin;
    on Windows a terminal opened before installing Node has an old PATH)."""
    found = shutil.which("node")
    if found:
        return found
    if sys.platform == "win32":
        cands = [os.path.join(os.environ.get(v, ""), "nodejs", "node.exe") for v in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")]
        setup = r"powershell -ExecutionPolicy Bypass -File scripts\setup.ps1"
    else:
        cands = [os.path.expanduser("~/.local/node/bin/node"), "/opt/homebrew/bin/node", "/usr/local/bin/node"]
        setup = "bash scripts/setup.sh"
    for cand in cands:
        if os.path.exists(cand):
            return cand
    sys.exit(f"Node.js not found. Run `{setup}` or add Node 22+ to PATH.")


def work_path(p):
    """Paths in configs are absolute, ~-relative, or relative to SCREENFLOW_HOME."""
    p = os.path.expanduser(p)
    return p if os.path.isabs(p) else os.path.join(HOME, p)


def call(tool, args=None, quiet=False):
    """Call one editor tool. Returns (ok, text)."""
    r = subprocess.run([node_bin(), CLI, "call", tool, json.dumps(args or {})], capture_output=True, text=True)
    out = (r.stdout + r.stderr).strip()
    ok = r.returncode == 0
    if not quiet:
        print(("  " if ok else "ERR ") + tool + " → " + out[:110].replace("\n", " "), flush=True)
    return ok, out


def batch(calls):
    """Run many editor tool calls over ONE connection (fast). calls = [(tool, args), ...].
    Stops at the first error. Returns (ok, output)."""
    r = subprocess.run([node_bin(), CLI, "batch", "-"], input=json.dumps(calls), capture_output=True, text=True)
    out = (r.stdout + r.stderr).strip()
    print("\n".join("  " + line[:150] for line in out.splitlines()), flush=True)
    return r.returncode == 0, out


def batch_json(calls):
    """Like batch(), but returns the full text of every result: [{tool, isError, text}]."""
    r = subprocess.run([node_bin(), CLI, "batch", "-", "--json", "--keep-going"], input=json.dumps(calls), capture_output=True, text=True)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        sys.exit("Could not read tool results: " + (r.stdout + r.stderr)[-300:])
