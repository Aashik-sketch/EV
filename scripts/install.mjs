#!/usr/bin/env node
// `npm run app` : installs EV as a desktop app for this operating system.
//   Windows: Start menu + desktop shortcut (EV opens in its own window).  npm run app -- --login  also starts EV's companion at sign-in.
//   macOS:   ~/Applications/EV.app.                                    npm run app -- --login  adds a LaunchAgent.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const login = process.argv.includes('--login');
let r;
if (process.platform === 'win32') {
  r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'install-windows.ps1'), ...(login ? ['-Login'] : [])], { stdio: 'inherit' });
} else if (process.platform === 'darwin') {
  r = spawnSync('sh', [path.join(dir, 'install-mac-app.sh'), ...(login ? ['--login'] : [])], { stdio: 'inherit' });
} else {
  console.log('Linux: run `npm start`, then open http://127.0.0.1:7777 in Chrome and choose "Install app" from the address bar.');
  process.exit(0);
}
process.exit(r.status ?? 1);
