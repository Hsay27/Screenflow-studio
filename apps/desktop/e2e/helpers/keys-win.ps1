# Test helper: posts ONE real Windows key chord for the global-shortcut e2e
# test (the Windows counterpart of keys.swift), e.g. `ctrl+shift+r`. It only
# SENDS a chord; it never reads or records keyboard input.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File keys-win.ps1 <chord> <pid>
#   The chord is sent only while the foreground window belongs to process
#   <pid> (the recorder), so it cannot type into another program.
# Exit codes: 0 posted, 2 usage error, 3 another program is in front.
param(
  [Parameter(Mandatory = $true)][string]$Chord,
  [Parameter(Mandatory = $true)][int]$TargetPid
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public static class SfKeys {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  const uint KEYUP = 0x0002;

  public static int Run(string chord, int targetPid) {
    List<byte> mods = new List<byte>();
    byte key = 0;
    foreach (string raw in chord.ToLowerInvariant().Split('+')) {
      string part = raw.Trim();
      if (part == "ctrl" || part == "control") mods.Add(0x11);
      else if (part == "shift") mods.Add(0x10);
      else if (part == "alt") mods.Add(0x12);
      else if (part.Length == 1 && part[0] >= 'a' && part[0] <= 'z') key = (byte)char.ToUpperInvariant(part[0]);
      else { Console.Error.WriteLine("unknown key in " + chord); return 2; }
    }
    if (key == 0) { Console.Error.WriteLine("no key in " + chord); return 2; }

    uint owner;
    GetWindowThreadProcessId(GetForegroundWindow(), out owner);
    if (owner != (uint)targetPid) {
      Console.Error.WriteLine("not sending " + chord + ": the foreground window belongs to process " + owner + ", not the recorder (" + targetPid + ")");
      return 3;
    }

    foreach (byte m in mods) keybd_event(m, 0, 0, UIntPtr.Zero);
    keybd_event(key, 0, 0, UIntPtr.Zero);
    Thread.Sleep(40);
    keybd_event(key, 0, KEYUP, UIntPtr.Zero);
    for (int i = mods.Count - 1; i >= 0; i--) keybd_event(mods[i], 0, KEYUP, UIntPtr.Zero);
    Thread.Sleep(40);
    Console.Out.WriteLine("{\"posted\":\"" + chord + "\",\"epochMs\":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "}");
    return 0;
  }
}
'@

exit [SfKeys]::Run($Chord, $TargetPid)
