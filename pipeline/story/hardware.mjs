#!/usr/bin/env node
// Inspect this machine (CPU, RAM, GPUs, free VRAM, disk, power) and choose
// render settings for the story engine. Writes the choice to
// ~/.screenflow/tools/render-profile.json, which the Blender render scripts read.
//
//   node pipeline/story/hardware.mjs            # inspect, write the profile, print it
//   node pipeline/story/hardware.mjs --json     # print the full report as JSON
//
// Windows only for now (CIM + nvidia-smi); elsewhere it writes a safe CPU profile.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, freemem, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SF_HOME } from './tools.mjs';

export const PROFILE_PATH = join(SF_HOME, 'tools', 'render-profile.json');
const GiB = 1024 ** 3;

function sh(file, args) {
  try {
    return execFileSync(file, args, {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return '';
  }
}

function windowsFacts() {
  // One PowerShell call; CIM is the supported replacement for wmic.
  const ps = `
    $c = Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed
    $g = @(Get-CimInstance Win32_VideoController | ForEach-Object { [pscustomobject]@{ name = $_.Name; driver = $_.DriverVersion } })
    $d = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{ drive = $_.DeviceID; freeBytes = [double]$_.FreeSpace; sizeBytes = [double]$_.Size } })
    $b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1 BatteryStatus,EstimatedChargeRemaining
    $o = Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version
    [pscustomobject]@{ cpu = $c; gpus = $g; disks = $d; battery = $b; os = $o } | ConvertTo-Json -Depth 4 -Compress`;
  const out = sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  return out ? JSON.parse(out) : {};
}

/** NVIDIA GPUs with real VRAM numbers (CIM caps AdapterRAM at 4 GiB). */
function nvidiaGpus() {
  const q = 'name,memory.total,memory.free,driver_version,compute_cap';
  const out = sh('nvidia-smi', [`--query-gpu=${q}`, '--format=csv,noheader,nounits']);
  return out
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, total, free, driver, cc] = line.split(',').map((s) => s.trim());
      return { name, vramTotalMiB: +total, vramFreeMiB: +free, driver, computeCap: cc };
    });
}

export function inspect() {
  const win = platform() === 'win32' ? windowsFacts() : {};
  const nv = nvidiaGpus();
  const battery = win.battery
    ? {
        percent: win.battery.EstimatedChargeRemaining,
        onAC: [2, 6, 7, 8, 9].includes(win.battery.BatteryStatus),
      }
    : null;
  return {
    os: win.os ? `${win.os.Caption} ${win.os.Version}` : platform(),
    cpu: {
      name: (win.cpu?.Name ?? cpus()[0]?.model ?? 'unknown').trim(),
      cores: win.cpu?.NumberOfCores ?? null,
      threads: win.cpu?.NumberOfLogicalProcessors ?? cpus().length,
      maxMHz: win.cpu?.MaxClockSpeed ?? null,
    },
    ramGiB: +(totalmem() / GiB).toFixed(1),
    ramFreeGiB: +(freemem() / GiB).toFixed(1),
    gpus: (win.gpus ?? []).map((g) => {
      const n = nv.find((x) => g.name.includes(x.name) || x.name.includes(g.name));
      return n
        ? { ...n, vendor: 'nvidia', windowsDriver: g.driver }
        : { name: g.name, vendor: vendorOf(g.name), windowsDriver: g.driver };
    }),
    disks: (win.disks ?? []).map((d) => ({
      drive: d.drive,
      freeGiB: +(d.freeBytes / GiB).toFixed(0),
      sizeGiB: +(d.sizeBytes / GiB).toFixed(0),
    })),
    battery,
  };
}

function vendorOf(name) {
  if (/nvidia|geforce|rtx|gtx/i.test(name)) return 'nvidia';
  if (/amd|radeon/i.test(name)) return 'amd';
  if (/intel/i.test(name)) return 'intel';
  return 'other';
}

/**
 * Turn the facts into settings. Measured on the reference machine (RTX 4060
 * Laptop 8 GB): EEVEE 720p 0.33 s/frame, Cycles OptiX 32 spp 3.3 s/frame.
 */
export function chooseProfile(hw) {
  const nv = hw.gpus.filter((g) => g.vendor === 'nvidia' && g.vramTotalMiB);
  const best = nv.sort((a, b) => b.vramTotalMiB - a.vramTotalMiB)[0];
  const amd = hw.gpus.find((g) => g.vendor === 'amd');
  const notes = [];
  // RTX (compute 7.5+) has OptiX; older NVIDIA falls back to CUDA; AMD to HIP.
  const cyclesDevice = best
    ? parseFloat(best.computeCap) >= 7.5
      ? 'OPTIX'
      : 'CUDA'
    : amd
      ? 'HIP'
      : 'CPU';
  const vram = best?.vramTotalMiB ?? 0;
  const tier = vram >= 12000 ? 'high' : vram >= 6000 ? 'mid' : best || amd ? 'low' : 'cpu';
  const preview = { engine: 'EEVEE', width: 1280, height: 720, fps: 24, samples: 16 };
  const final = {
    high: {
      engine: 'CYCLES',
      width: 1920,
      height: 1080,
      fps: 24,
      samples: 128,
      device: cyclesDevice,
      denoise: true,
    },
    mid: { engine: 'EEVEE', width: 1920, height: 1080, fps: 24, samples: 64, device: 'GPU' },
    low: { engine: 'EEVEE', width: 1280, height: 720, fps: 24, samples: 32, device: 'GPU' },
    cpu: { engine: 'EEVEE', width: 1280, height: 720, fps: 24, samples: 16, device: 'CPU' },
  }[tier];
  if (tier === 'mid')
    notes.push(
      `Cycles ${cyclesDevice} works too (measured 3.3 s/frame at 720p, 32 spp); EEVEE is ~10x faster.`,
    );
  if (tier === 'cpu') {
    preview.width = 960;
    preview.height = 540;
    notes.push('No supported GPU found: renders will be slow.');
  }
  if (best && best.vramFreeMiB < 2048)
    notes.push(
      `Only ${best.vramFreeMiB} MiB VRAM free right now: close GPU-heavy apps before a final render.`,
    );
  if (hw.ramGiB < 16)
    notes.push(
      `${hw.ramGiB} GiB RAM: keep scenes modest (Blender + Chrome editor + encoder share it).`,
    );
  if (hw.battery && !hw.battery.onAC)
    notes.push('On battery: plug in before long renders (the GPU throttles).');
  const threads = Math.max(1, (hw.cpu.threads ?? 2) - 2); // leave two for the editor and encoder
  const sfDrive = SF_HOME.slice(0, 2).toUpperCase();
  const disk = hw.disks.find((d) => d.drive.toUpperCase() === sfDrive);
  if (disk && disk.freeGiB < 20)
    notes.push(
      `Only ${disk.freeGiB} GiB free on ${disk.drive}: renders write PNG frames, keep 20 GiB free.`,
    );
  return {
    generatedAt: new Date().toISOString(),
    tier,
    gpu: best?.name ?? amd?.name ?? null,
    cyclesDevice,
    threads,
    preview,
    final,
    encoder: { codec: 'libx264', crf: 18, preset: 'medium', pixFmt: 'yuv420p' },
    notes,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const hw = inspect();
  const profile = chooseProfile(hw);
  mkdirSync(dirname(PROFILE_PATH), { recursive: true });
  writeFileSync(PROFILE_PATH, JSON.stringify({ ...profile, hardware: hw }, null, 2) + '\n');
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ hardware: hw, profile }, null, 2));
  } else {
    console.log(`CPU   ${hw.cpu.name} (${hw.cpu.cores} cores / ${hw.cpu.threads} threads)`);
    console.log(`RAM   ${hw.ramGiB} GiB (${hw.ramFreeGiB} free)`);
    for (const g of hw.gpus)
      console.log(
        `GPU   ${g.name}${g.vramTotalMiB ? ` — ${g.vramTotalMiB} MiB VRAM, ${g.vramFreeMiB} free, driver ${g.driver}, compute ${g.computeCap}` : ''}`,
      );
    for (const d of hw.disks) console.log(`Disk  ${d.drive} ${d.freeGiB} / ${d.sizeGiB} GiB free`);
    if (hw.battery)
      console.log(`Power ${hw.battery.onAC ? 'AC' : 'battery'} (${hw.battery.percent}%)`);
    console.log(
      `\nProfile: tier ${profile.tier}, Cycles device ${profile.cyclesDevice}, ${profile.threads} CPU threads`,
    );
    console.log(
      `  preview ${profile.preview.engine} ${profile.preview.width}x${profile.preview.height}@${profile.preview.fps}`,
    );
    console.log(
      `  final   ${profile.final.engine} ${profile.final.width}x${profile.final.height}@${profile.final.fps}, ${profile.final.samples} samples`,
    );
    for (const n of profile.notes) console.log(`  note: ${n}`);
    console.log(`wrote ${PROFILE_PATH}`);
  }
}
