/**
 * Linux Pluggable ComputerDriver (X11 / Wayland) (Wave 9 · CU-055 ~ CU-058)
 *
 * Implements the pluggable `ComputerDriver` contract for Linux desktops:
 *  - Auto-detects Wayland (`WAYLAND_DISPLAY`) vs X11 (`DISPLAY`)
 *  - Input backend: `xdotool` (X11) or `ydotool` / `wtype` (Wayland)
 *  - Capture backend: `grim` (Wayland) or `scrot` / `import` (X11)
 *  - Optional OCR grounding via `tesseract` when installed
 */

import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  computerExtensionRegistry,
  type ComputerDriver,
  type DriverCapabilities,
} from './computerExtensionRegistry.js';

const execFileAsync = promisify(execFile);

export type LinuxDisplayServer = 'wayland' | 'x11' | 'headless';

export interface LinuxToolchainProbe {
  displayServer: LinuxDisplayServer;
  hasXdotool: boolean;
  hasYdotool: boolean;
  hasWtype: boolean;
  hasGrim: boolean;
  hasScrot: boolean;
  hasTesseract: boolean;
}

function commandExists(cmd: string): boolean {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore', timeout: 800 });
    return true;
  } catch {
    return false;
  }
}

export function probeLinuxComputerToolchain(env: NodeJS.ProcessEnv = process.env): LinuxToolchainProbe {
  const displayServer: LinuxDisplayServer = env.WAYLAND_DISPLAY
    ? 'wayland'
    : env.DISPLAY
      ? 'x11'
      : 'headless';
  return {
    displayServer,
    hasXdotool: commandExists('xdotool'),
    hasYdotool: commandExists('ydotool'),
    hasWtype: commandExists('wtype'),
    hasGrim: commandExists('grim'),
    hasScrot: commandExists('scrot'),
    hasTesseract: commandExists('tesseract'),
  };
}

export interface LinuxDriverCommandSpec {
  bin: string;
  args: string[];
}

/** Pure planner for Linux OS input/capture commands (easy to unit-test on any OS!) */
export function buildLinuxActionCommand(
  req: Record<string, unknown>,
  probe: LinuxToolchainProbe,
): LinuxDriverCommandSpec | null {
  const op = String(req.op ?? '');
  const x = typeof req.x === 'number' ? Math.round(req.x) : undefined;
  const y = typeof req.y === 'number' ? Math.round(req.y) : undefined;

  if (op === 'screenshot' && typeof req.path === 'string' && req.path) {
    if (probe.displayServer === 'wayland' && probe.hasGrim) {
      return { bin: 'grim', args: [req.path] };
    }
    if (probe.hasScrot) {
      return { bin: 'scrot', args: ['-o', req.path] };
    }
    return null;
  }

  if (op === 'click_at' && x !== undefined && y !== undefined) {
    if (probe.displayServer === 'wayland' && probe.hasYdotool) {
      return { bin: 'ydotool', args: ['mousemove', '--absolute', '-x', String(x), '-y', String(y)] };
    }
    if (probe.hasXdotool) {
      return { bin: 'xdotool', args: ['mousemove', '--sync', String(x), String(y), 'click', '1'] };
    }
    return null;
  }

  if (op === 'double_click' && x !== undefined && y !== undefined && probe.hasXdotool) {
    return { bin: 'xdotool', args: ['mousemove', '--sync', String(x), String(y), 'click', '--repeat', '2', '1'] };
  }

  if (op === 'type' && typeof req.text === 'string') {
    if (probe.displayServer === 'wayland' && probe.hasWtype) {
      return { bin: 'wtype', args: ['--', req.text] };
    }
    if (probe.hasXdotool) {
      return { bin: 'xdotool', args: ['type', '--clearmodifiers', '--', req.text] };
    }
    return null;
  }

  if (op === 'key' && typeof req.key === 'string') {
    const mods = Array.isArray(req.modifiers) ? req.modifiers.map(String) : [];
    const chord = [...mods, req.key].join('+');
    if (probe.hasXdotool) {
      return { bin: 'xdotool', args: ['key', '--clearmodifiers', chord] };
    }
    return null;
  }

  return null;
}

export function createLinuxComputerDriver(
  probeOverride?: LinuxToolchainProbe,
): ComputerDriver {
  const getProbe = () => probeOverride ?? probeLinuxComputerToolchain();
  const capabilities: DriverCapabilities = {
    axTree: false,
    ocr: getProbe().hasTesseract,
    setOfMarks: false,
    regionZoom: false,
    visualHash: false,
    pointerStream: false,
    inputLock: false,
  };

  return {
    id: 'builtin-linux-x11-wayland',
    pluginName: 'computer-use',
    platforms: ['linux'],
    priority: 50,
    capabilities,
    async request(req: Record<string, unknown>): Promise<Record<string, unknown>> {
      const probe = getProbe();
      if (req.op === 'probe') {
        return {
          ok: probe.displayServer !== 'headless',
          platform: 'linux',
          displayServer: probe.displayServer,
          capabilities,
        };
      }
      const cmd = buildLinuxActionCommand(req, probe);
      if (!cmd) {
        return {
          ok: false,
          code: 'unsupported_op',
          error: `Linux driver (${probe.displayServer}) has no backend tool available for op=${String(req.op ?? '')}`,
        };
      }
      try {
        await execFileAsync(cmd.bin, cmd.args, { timeout: 10_000 });
        return { ok: true, via: `${probe.displayServer}:${cmd.bin}` };
      } catch (err: any) {
        return { ok: false, code: 'linux_driver_error', error: err?.message ?? String(err) };
      }
    },
  };
}

let linuxRegistered = false;
export function ensureLinuxComputerDriverRegistered(): void {
  if (linuxRegistered || process.platform !== 'linux') return;
  linuxRegistered = true;
  computerExtensionRegistry.registerDriver(createLinuxComputerDriver());
}
