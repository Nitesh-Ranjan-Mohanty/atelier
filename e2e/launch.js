'use strict';
// Starts the app for a test without a visible window, so a person using the computer cannot
// disturb it (or be disturbed). SHOW=1 shows it.
const path = require('node:path');
const { _electron } = require('playwright-core');

module.exports = ({ args, env = {}, executablePath = require('electron'), dev = true }) => _electron.launch({
  executablePath,
  args: [...(process.env.SHOW || process.platform !== 'linux' ? [] : ['--ozone-platform=headless', '--ozone-override-screen-size=1600,1000']), ...(dev ? ['.'] : []), ...args],
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, ...env },
});
