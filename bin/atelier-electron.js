'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function isWsl() {
  if (process.env.WSL_DISTRO_NAME) return true;
  try {
    return fs.readFileSync('/proc/version', 'utf8').includes('Microsoft');
  } catch {
    return false;
  }
}

// WSLg exposes Wayland; Electron's X11 backend places new windows off-screen at (-32768, …).
// WSLg’s GPU process is flaky; software rendering avoids intermittent “GPU process isn't usable” exits.
const wsl = isWsl();
// ATELIER_OZONE_PLATFORM=x11 runs the window through XWayland instead, which has its own focus and clipboard handling. It is an
// escape hatch for a window that freezes under Wayland; the app moves a window that lands off-screen back into view.
const forced = process.env.ATELIER_OZONE_PLATFORM;
const waylandArgs = forced === 'x11' ? ['--ozone-platform=x11', ...(wsl ? ['--disable-gpu', '--disable-gpu-sandbox'] : [])]
  : process.env.WAYLAND_DISPLAY
    ? ['--ozone-platform=wayland', ...(wsl ? ['--disable-gpu', '--disable-gpu-sandbox'] : [])]
    : [];
const args = [...waylandArgs, ...process.argv.slice(2)];
const result = spawnSync(require('electron'), args, {
  stdio: 'inherit',
  cwd: path.join(__dirname, '..'),
});
process.exit(result.status ?? (result.signal ? 1 : 0));