#!/usr/bin/env python3
"""Template for a scripted product tour. Copy it, change the URL and the steps.

  python3 pipeline/examples/tour_template.py <tab-id> [max seconds]

Keep tours READ-ONLY: open views, panels and menus; type a draft and clear it.
Never send, save, delete or change real data.

Each step is one "beat" of the video: an action (hover/click/type) followed by a
hold long enough to say one sentence about it. Aim for 6-12 beats and one path.
"""
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from tourlib import Tour  # noqa: E402

OUT = "~/.screenflow/my-product-rec"  # the recording work folder
t = Tour(sys.argv[1], OUT, int(sys.argv[2]) if len(sys.argv) > 2 else 120)

# ---- prepare (not recorded)
t.ws("goto", "https://app.example.com/dashboard")
time.sleep(2.5)

# ---- record
t.start()
t.hold(1.4)
# 1. Hook: the screen that shows the outcome
t.hover(text="Overview", tag="button")
t.hold(2.4)
# 2. First feature
t.click(text="Reports", tag="button")
t.hold(2.2)
# 3. Type a draft, then clear it (never submit)
t.click(css='input[placeholder^="Search"]')
t.keys("quarterly revenue")
t.hold(1.6)
t.press("Meta+A")
t.press("Backspace")
t.hold(0.6)
# 4. Close whatever opened
t.press("Escape")
t.hold(1.0)
t.finish()
