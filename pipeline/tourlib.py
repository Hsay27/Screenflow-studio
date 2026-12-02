"""Reusable scripted product-tour recorder for the Claude Workstation Chrome.

- macOS `screencapture` of exactly the page viewport (no browser chrome, no OS cursor)
- read-only page actions through the Workstation API, at a human pace
- action log (for a synthetic, synced cursor) + automatic PII detection
  (visible phone numbers / emails → blur boxes with time ranges)
"""
import json, os, subprocess, sys, time, urllib.request

# Browser-automation server that drives the product's tab (see docs/PIPELINE.md).
API = os.environ.get("SCREENFLOW_TOUR_API", "http://127.0.0.1:8800/api")


class Tour:
    def __init__(self, tab, out_dir, duration):
        self.tab, self.out, self.duration = str(tab), os.path.expanduser(out_dir), duration
        os.makedirs(self.out, exist_ok=True)
        self.log, self.pii, self.T0, self.rec = [], [], None, None

    # ---- workstation
    def ws(self, cmd, *args, **opts):
        body = json.dumps({"cmd": cmd, "args": [self.tab, *map(str, args)], "opts": opts}).encode()
        req = urllib.request.Request(API, data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            res = json.loads(r.read())
        if not res.get("ok"):
            raise RuntimeError(f"{cmd} {args}: {res.get('error')}")
        return res.get("result")

    FIND = r"""((q) => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight && r.left < innerWidth; };
      let el = null;
      if (q.css) el = [...document.querySelectorAll(q.css)].find(vis);
      if (!el && q.label) el = [...document.querySelectorAll(`[aria-label="${q.label}"]`)].find(vis);
      if (!el && q.text) el = [...document.querySelectorAll(q.tag || 'button,[role=tab],[role=option],a,div,span')]
          .filter(vis).find((e) => (e.innerText || '').trim().startsWith(q.text) && e.children.length < 12 && (q.minX === undefined || e.getBoundingClientRect().left >= q.minX));
      if (!el && q.contains) el = [...document.querySelectorAll(q.tag || 'button')]
          .filter(vis).find((e) => (e.innerText || '').includes(q.contains) && (q.maxX === undefined || e.getBoundingClientRect().right <= q.maxX));
      if (!el) return null;
      document.querySelectorAll('[data-sf-target]').forEach((e) => e.removeAttribute('data-sf-target'));
      el.setAttribute('data-sf-target', '1');
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width * (q.fx ?? 0.5)), y: Math.round(r.top + r.height * (q.fy ?? 0.5)) };
    })(%s)"""

    PII = r"""(() => {
      const phone = /\+?\d[\d\s()-]{8,}\d/, email = /[\w.+-]+@[\w-]+\.[\w.-]+/;
      const out = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walk.nextNode())) {
        const t = n.nodeValue.trim();
        if (!t || !(phone.test(t) || email.test(t))) continue;
        if (/example\.(com|c)/.test(t)) continue; // obviously fake test data
        const range = document.createRange(); range.selectNodeContents(n);
        for (const r of range.getClientRects()) {
          if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
          // only what is actually on top (not under a modal/overlay)
          const top = document.elementFromPoint(Math.min(innerWidth - 1, r.left + r.width / 2), Math.min(innerHeight - 1, r.top + r.height / 2));
          if (!top || !(top === n.parentElement || n.parentElement.contains(top) || top.contains(n.parentElement))) continue;
          out.push([r.left / innerWidth, r.top / innerHeight, r.width / innerWidth, r.height / innerHeight]);
        }
      }
      return out;
    })()"""

    def now(self):
        return (time.time() - self.T0) * 1000

    def find(self, **q):
        p = self.ws("eval", self.FIND % json.dumps(q))
        if not p:
            raise RuntimeError(f"not found: {q}")
        return p["x"], p["y"]

    def visible(self):
        return self.ws("eval", "document.visibilityState") == "visible"

    def snap_pii(self):
        try:
            boxes = self.ws("eval", self.PII)
        except Exception:
            boxes = []
        self.pii.append([self.now(), boxes])

    # ---- actions (logged for the synthetic cursor)
    def hover(self, **q):
        x, y = self.find(**q)
        self.log.append((self.now(), "move", x, y))
        try:
            self.ws("hover", "css=[data-sf-target='1']")
        except RuntimeError:
            # e.g. a disabled button (pointer-events: none): hover its wrapper instead
            self.ws("eval", "(()=>{const e=document.querySelector('[data-sf-target]'); e.removeAttribute('data-sf-target'); e.parentElement.setAttribute('data-sf-target','1')})()")
            self.ws("hover", "css=[data-sf-target='1']")
        print("hover", q.get("text") or q.get("css") or q.get("label"), x, y, flush=True)
        return x, y

    def click(self, **q):
        x, y = self.find(**q)
        self.log.append((self.now(), "move", x, y))
        time.sleep(0.75)
        self.log.append((self.now(), "click", x, y))
        self.ws("click", f"{x},{y}")
        return x, y

    def press(self, key):
        self.ws("press", key)

    def keys(self, text):
        self.ws("keys", text)

    def hold(self, s):
        # sample PII during holds so blur boxes track what is on screen
        end = time.time() + s
        self.snap_pii()
        while time.time() < end - 0.05:
            time.sleep(min(0.6, max(0.0, end - time.time())))
            self.snap_pii()

    # ---- recording
    def start(self):
        if sys.platform != "darwin" and not os.environ.get("DRY"):
            # Recording uses macOS screencapture/osascript/pgrep. Elsewhere, record the
            # tour with the desktop recorder (`pnpm dev:desktop`, captures cursor and
            # clicks on Windows too) and import it, or use DRY=1 to rehearse the tour.
            raise RuntimeError(
                "tourlib recording is macOS-only. On Windows, record with the ScreenFlow "
                "desktop recorder (pnpm dev:desktop) and import the folder, or set DRY=1 "
                "to rehearse the tour without recording (see docs/PIPELINE.md)."
            )
        self.ws("front")  # this tab must be the one on screen
        time.sleep(0.8)
        if sys.platform == "darwin":  # bring the Workstation Chrome to front, park the OS cursor
            pid = subprocess.run(["pgrep", "-f", "Google Chrome.app/Contents/MacOS/Google Chrome --disable-field-trial-config"],
                                 capture_output=True, text=True).stdout.split()[0]
            subprocess.run(["osascript", "-e", f'tell application "System Events" to set frontmost of (first process whose unix id is {pid}) to true'])
            subprocess.run(["osascript", "-l", "JavaScript", "-e", 'ObjC.import("CoreGraphics"); $.CGWarpMouseCursorPosition({x:900, y:500}); 1'], capture_output=True)
        geo = self.ws("eval", "({sx:screenX, sy:screenY, w:innerWidth, h:innerHeight, oh:outerHeight})")
        top = geo["sy"] + (geo["oh"] - geo["h"])
        self.geo = geo
        self.region = f"-R{geo['sx']},{top},{geo['w']},{geo['h']}"
        mov = os.path.join(self.out, "screen.mov")
        if os.path.exists(mov):
            os.remove(mov)
        self.rec = None if os.environ.get("DRY") else subprocess.Popen(["screencapture", "-v", "-x", "-V", str(self.duration), self.region, mov])
        self.T0 = time.time()
        if not self.visible():
            if self.rec: self.rec.kill()
            raise RuntimeError("tab is not the visible tab in the window — aborting")

    def finish(self):
        end = self.now()
        if not self.visible():
            print("WARNING: tab not visible at the end — check the recording")
        if self.rec:
            self.rec.wait()
        json.dump({"t0": self.T0, "endMs": end, "region": self.region, "geo": self.geo, "log": self.log, "pii": self.pii},
                  open(os.path.join(self.out, "tour-log.json"), "w"), indent=1)
        print(json.dumps({"endMs": round(end), "actions": len(self.log), "piiSnapshots": len(self.pii)}))
