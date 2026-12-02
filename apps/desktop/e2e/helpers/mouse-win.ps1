# Test helper: posts REAL Windows mouse events for the click-tracking e2e test
# (the Windows counterpart of mouse.swift).
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File mouse-win.ps1 <intervalMs> <pid> <x1:y1> [<x2:y2> ...]
#   Coordinates are PHYSICAL screen pixels (Electron screen.dipToScreenPoint).
#   For each point: glide the cursor there, check that the window under it
#   belongs to process <pid> (the recorder), then press + release the left
#   button and wait so presses are spaced by <intervalMs>. If any other
#   window is under the point, nothing is clicked and the helper exits 3.
#   Prints one JSON line per press: {"i":n,"x":..,"y":..,"downEpochMs":..}.
param(
  [Parameter(Mandatory = $true)][int]$IntervalMs,
  [Parameter(Mandatory = $true)][int]$TargetPid,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Points
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class SfMouse {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);

  const uint LEFTDOWN = 0x0002, LEFTUP = 0x0004, GA_ROOT = 2;

  static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }

  public static int Run(int interval, int targetPid, string[] points) {
    // Per-monitor DPI aware (v2): coordinates are physical pixels on every display.
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    POINT cur;
    GetCursorPos(out cur);
    for (int i = 0; i < points.Length; i++) {
      string[] parts = points[i].Split(':');
      int x = int.Parse(parts[0]), y = int.Parse(parts[1]);
      long started = Now();
      // Glide in 8 steps so pointer polling sees real movement.
      for (int s = 1; s <= 8; s++) {
        SetCursorPos(cur.X + (x - cur.X) * s / 8, cur.Y + (y - cur.Y) * s / 8);
        Thread.Sleep(15);
      }
      cur.X = x; cur.Y = y;
      Thread.Sleep(120);

      POINT p; p.X = x; p.Y = y;
      uint owner;
      GetWindowThreadProcessId(GetAncestor(WindowFromPoint(p), GA_ROOT), out owner);
      if (owner != (uint)targetPid) {
        Console.Error.WriteLine("refusing to click at " + x + "," + y + ": the window there belongs to process " + owner + ", not the recorder (" + targetPid + ")");
        return 3;
      }

      long down = Now();
      mouse_event(LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
      Thread.Sleep(60);
      mouse_event(LEFTUP, 0, 0, 0, UIntPtr.Zero);
      Console.Out.WriteLine("{\"i\":" + i + ",\"x\":" + x + ",\"y\":" + y + ",\"downEpochMs\":" + down + "}");
      Console.Out.Flush();
      long rest = interval - (Now() - started);
      if (rest > 0) Thread.Sleep((int)rest);
    }
    return 0;
  }
}
'@

exit [SfMouse]::Run($IntervalMs, $TargetPid, $Points)
