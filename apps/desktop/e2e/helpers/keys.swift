// Test helper: posts ONE real macOS key chord (CGEvent) for the global-shortcut
// e2e test, e.g. `keys cmd+shift+r`. This is an explicit test action (it only
// SENDS a chord); it never reads or records keyboard input.
//
// Exit codes: 0 posted, 2 usage error, 3 not allowed to post events
// (the launching terminal needs Accessibility / "post event" access).
import CoreGraphics
import Foundation

let keyCodes: [String: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
  "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32,
  "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
]

let args = CommandLine.arguments
guard args.count == 2 else {
  FileHandle.standardError.write("usage: keys <cmd+shift+r>\n".data(using: .utf8)!)
  exit(2)
}
var flags: CGEventFlags = []
var key: CGKeyCode? = nil
for part in args[1].lowercased().split(separator: "+") {
  switch part {
  case "cmd", "command": flags.insert(.maskCommand)
  case "shift": flags.insert(.maskShift)
  case "alt", "option": flags.insert(.maskAlternate)
  case "ctrl", "control": flags.insert(.maskControl)
  default: key = keyCodes[String(part)]
  }
}
guard let code = key else {
  FileHandle.standardError.write("unknown key in \(args[1])\n".data(using: .utf8)!)
  exit(2)
}
if #available(macOS 10.15, *), !CGPreflightPostEventAccess() {
  FileHandle.standardError.write("not allowed to post events\n".data(using: .utf8)!)
  exit(3)
}
let src = CGEventSource(stateID: .hidSystemState)
guard let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true),
  let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false)
else {
  FileHandle.standardError.write("could not create CGEvent\n".data(using: .utf8)!)
  exit(1)
}
down.flags = flags
up.flags = flags
down.post(tap: .cghidEventTap)
usleep(40_000)
up.post(tap: .cghidEventTap)
usleep(40_000)
print("{\"posted\":\"\(args[1])\",\"epochMs\":\(Date().timeIntervalSince1970 * 1000)}")
