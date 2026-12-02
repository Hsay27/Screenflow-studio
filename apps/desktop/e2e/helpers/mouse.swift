// Test helper: posts REAL macOS mouse events (CGEvent) for the click-tracking
// e2e test. Requires the launching terminal to be Accessibility-trusted.
//
// Usage: mouse <intervalMs> <x1,y1> [<x2,y2> ...]
//   Coordinates are global screen points (same space as Electron DIP on macOS).
//   For each point: glide the cursor there, press + release the left button,
//   then wait so presses are spaced by <intervalMs>. Prints one JSON line per
//   press: {"i":n,"x":..,"y":..,"downEpochMs":..}.
import CoreGraphics
import Foundation

func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }
func sleepMs(_ ms: Double) { if ms > 0 { usleep(useconds_t(ms * 1000)) } }

func post(_ type: CGEventType, _ p: CGPoint) {
  guard let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
  else { fatalError("could not create CGEvent") }
  // Always single clicks (avoid OS double-click coalescing semantics).
  e.setIntegerValueField(.mouseEventClickState, value: 1)
  e.post(tap: .cghidEventTap)
}

let args = CommandLine.arguments
guard args.count >= 3, let interval = Double(args[1]) else {
  FileHandle.standardError.write("usage: mouse <intervalMs> <x,y>...\n".data(using: .utf8)!)
  exit(2)
}
let points: [CGPoint] = args.dropFirst(2).map { s in
  let parts = s.split(separator: ",").compactMap { Double($0) }
  precondition(parts.count == 2, "bad point \(s)")
  return CGPoint(x: parts[0], y: parts[1])
}

var current = CGEvent(source: nil)?.location ?? points[0]
for (i, p) in points.enumerated() {
  let started = nowMs()
  // Glide in 8 steps so pointer polling sees real movement.
  let from = current
  for step in 1...8 {
    let t = Double(step) / 8
    post(.mouseMoved, CGPoint(x: from.x + (p.x - from.x) * t, y: from.y + (p.y - from.y) * t))
    sleepMs(15)
  }
  current = p
  sleepMs(120)
  let down = nowMs()
  post(.leftMouseDown, p)
  sleepMs(60)
  post(.leftMouseUp, p)
  print("{\"i\":\(i),\"x\":\(p.x),\"y\":\(p.y),\"downEpochMs\":\(down)}")
  fflush(stdout)
  sleepMs(interval - (nowMs() - started))
}
