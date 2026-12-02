#!/usr/bin/env python3
"""Edit-to-narration planner.
  plan_edit.py <rec_dir> <name> <end_s>
- cuts dead time between actions (each beat starts LEAD s before its action)
- when a line needs more time than the footage has, ONLY the still hold after
  the action is stretched (cursor travel + click + UI animation stay real-time)
"""
import json, os, sys
H = os.path.expanduser(sys.argv[1]); NAME = sys.argv[2]; END = float(sys.argv[3])
N = os.path.expanduser(os.environ.get('SCREENFLOW_NARRATION', os.path.join(os.environ.get('SCREENFLOW_HOME', '~/.screenflow'), 'narration')))
os.makedirs(N, exist_ok=True)
beats = json.load(open(f'{H}/beats.json'))
durs = [float(x) for x in open(f'{H}/durations.txt').read().split()]
LEAD, SETTLE, MINK = 0.8, 0.7, 0.4
BREATH = float(os.environ.get('BREATH', '0.45'))
it = iter(durs)
for b in beats: b['v'] = next(it) if b['text'] else 0.0
clips, segs, out = [], [], 0.0
for i, b in enumerate(beats):
    start = 0.0 if i == 0 else b['a'] - LEAD
    nxt = beats[i + 1]['a'] - LEAD if i + 1 < len(beats) else END
    avail = nxt - start
    lead = b['a'] - start
    vo = 0.4 if i == 0 else max(0.0, lead - 0.25)       # voice starts as the cursor arrives
    need_out = max(lead + b['ui'], vo + b['v'] + BREATH if b['v'] else 0)
    if i == len(beats) - 1:
        keep = avail; parts = [(start, start + keep, 1.0)]
    elif need_out <= avail:
        keep = need_out; parts = [(start, start + keep, 1.0)]
    else:
        # real-time up to the action + UI settle, then stretch the still hold
        rt = min(avail, lead + SETTLE)
        hold_src = avail - rt
        hold_out = need_out - rt
        k = max(MINK, min(1.0, hold_src / hold_out)) if hold_src > 0.05 else 1.0
        parts = [(start, start + rt, 1.0)] + ([(start + rt, nxt, k)] if hold_src > 0.05 else [])
    if b['text']:
        out_len = sum((e - s) / k for s, e, k in parts)
        segs.append({"start": round((out + vo) * 1000), "maxEnd": round((out + out_len) * 1000) - 50, "text": b['text']})
    for s, e, k in parts:
        clips.append([round(s * 1000), round(e * 1000), round(k, 3)])
        out += (e - s) / k
merged = []
for s, e, k in clips:
    if merged and merged[-1][1] == s and abs(merged[-1][2] - k) < 1e-6: merged[-1][1] = e
    else: merged.append([s, e, k])
o = 0.0; nclips = []
for s, e, k in merged:
    nclips.append([s, e, round(o * 1000), k]); o += (e - s) / 1000 / k
json.dump({"outputDurationMs": round(o * 1000), "clips": nclips, "segments": segs}, open(f'{N}/{NAME}.json', 'w'), indent=1)
json.dump({"clips": [{"start": s, "end": e, **({"speed": k} if k != 1 else {})} for s, e, _, k in nclips]}, open(f'{H}/clips.json', 'w'))
print('output %.1fs, %d clips' % (o, len(nclips)))
for s, e, oo, k in nclips: print(f'  src {s/1000:6.2f}-{e/1000:6.2f}  out@{oo/1000:6.2f}  x{k}')
st = [x['start'] / 1000 for x in segs]
en = [(x['start'] / 1000) + durs[j] for j, x in enumerate(segs)]
print('silences >2s:', [(round(en[j], 1), round(st[j + 1] - en[j], 1)) for j in range(len(st) - 1) if st[j + 1] - en[j] > 2])
