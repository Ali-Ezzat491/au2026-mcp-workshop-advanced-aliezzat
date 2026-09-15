// Registers (or refreshes) this connector in Claude Desktop's config.
//
// Claude Desktop rewrites claude_desktop_config.json from memory whenever a preference changes,
// so edits made while the app is running can be lost. Run this with Claude Desktop fully quit
// (tray icon -> Quit), then start the app again:
//
//   npm run install:desktop

import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { homedir } from 'node:os';

const SERVER_NAME = 'autodesk-hubs';
const stdioPath = fileURLToPath(new URL('./stdio.js', import.meta.url)).replaceAll('\\', '/');

const configPath = process.platform === 'win32'
    ? join(process.env.APPDATA, 'Claude', 'claude_desktop_config.json')
    : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
        : join(homedir(), '.config', 'Claude', 'claude_desktop_config.json');

const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf-8')) : {};
if (existsSync(configPath)) {
    const backup = configPath.replace(/\.json$/, `.backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    copyFileSync(configPath, backup);
    console.log(`Backed up existing config to ${backup}`);
}

config.mcpServers ??= {};
config.mcpServers[SERVER_NAME] = { command: 'node', args: [stdioPath] };
writeFileSync(configPath, JSON.stringify(config, null, 2));

console.log(`Registered "${SERVER_NAME}" in ${configPath}`);
console.log(`  command: node ${stdioPath}`);
console.log('Now start Claude Desktop. If the entry disappears again, quit the app completely and re-run this script.');
