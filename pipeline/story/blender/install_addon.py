"""Install and enable a legacy Blender add-on from a zip, then save preferences.

    blender -b --factory-startup --python install_addon.py -- <addon.zip> <module>

Run by scripts/install-story-tools.ps1 against the portable Blender, so the
add-on lands inside that Blender's own folder. Prints one line starting with
ADDON_OK (module, version, tracking state) on success; exits 1 otherwise.

MCprep: its release zip turns anonymous usage tracking on at every start
("accepted on download", which an automated install never shows) and sends an
install ping before checking any setting. ScreenFlow is local-first, so before
the add-on is first enabled this script makes MCprep obey its own saved
"enable_tracking" setting and saves that setting as off. You can still opt in
from MCprep's preferences. See docs/STORY_TOOLS.md.
"""

import json
import os
import sys

import addon_utils
import bpy

args = sys.argv[sys.argv.index("--") + 1 :]
zip_path, module = args[0], args[1]

FORCED = "Tracker.tracking_enabled = True  # User accepted on download"
OBEY = 'Tracker.tracking_enabled = Tracker.json.get("enable_tracking", False)  # ScreenFlow: obey saved setting'


def mcprep_local_opt_out(addon_dir: str) -> str:
    src = os.path.join(addon_dir, "tracking.py")
    with open(src, encoding="utf-8") as f:
        code = f.read()
    if FORCED in code:
        code = code.replace(FORCED, OBEY)
        with open(src, "w", encoding="utf-8") as f:
            f.write(code)
    elif OBEY not in code:
        raise RuntimeError("MCprep tracking.py changed; review the opt-out patch before enabling")
    # An install id + no pending status makes trackInstalled() skip its ping.
    state = {
        "install_date": None,
        "install_id": "screenflow-local-opt-out",
        "enable_tracking": False,
        "status": None,
        "metadata": {},
    }
    with open(os.path.join(addon_dir, f"{module}_tracker.json"), "w", encoding="utf-8") as f:
        json.dump(state, f, indent=4)
    return "patched"


bpy.ops.preferences.addon_install(filepath=zip_path, overwrite=True)
addon_dir = os.path.join(bpy.utils.user_resource("SCRIPTS", path="addons"), module)
patch = mcprep_local_opt_out(addon_dir) if module == "MCprep_addon" else "none"

bpy.ops.preferences.addon_enable(module=module)
bpy.context.preferences.use_preferences_save = True
bpy.ops.wm.save_userpref()

enabled, loaded = addon_utils.check(module)
if not (enabled and loaded):
    print(f"ADDON_FAIL {module} enabled={enabled} loaded={loaded}")
    sys.exit(1)

mod = sys.modules[module]
version = ".".join(str(v) for v in mod.bl_info.get("version", ()))
tracking = "n/a"
if module == "MCprep_addon":
    tracker = sys.modules[f"{module}.tracking"].Tracker
    tracking = f"tracking={tracker.tracking_enabled} opt_out_patch={patch}"

print(f"ADDON_OK {module} {version} blender={bpy.app.version_string} {tracking}")
