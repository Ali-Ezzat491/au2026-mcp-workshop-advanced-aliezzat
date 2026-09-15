// Desktop connector entry point: MCP over stdio for Claude Desktop (and other local MCP clients).
//
// Claude Desktop launches this file directly (see README.md), so it cannot rely on the
// working directory or on `--env-file`; credentials are read from the .env next to this file.
// Never write to stdout here: it carries the MCP protocol.

import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createMcpServer } from './mcp.js';
import { PersistentUserAuthenticationProvider } from './local-auth.js';

try {
    process.loadEnvFile(fileURLToPath(new URL('./.env', import.meta.url)));
} catch {
    // no .env next to the script: rely on the environment the client passes in
}

const { APS_CLIENT_ID, APS_CLIENT_SECRET } = process.env;
if (!APS_CLIENT_ID || !APS_CLIENT_SECRET) {
    console.error('APS_CLIENT_ID and APS_CLIENT_SECRET are required (put them in .env next to stdio.js).');
    process.exit(1);
}

// Must match a callback URL registered on the APS app. The workshop default is http://localhost:3000/auth/callback.
const CALLBACK_URL = process.env.APS_CALLBACK_URL || 'http://localhost:3000/auth/callback';
const TOKEN_FILE = process.env.APS_TOKEN_FILE
    || join(process.env.APPDATA || join(homedir(), '.config'), 'aps-mcp-connector', 'tokens.json');

const auth = new PersistentUserAuthenticationProvider(APS_CLIENT_ID, APS_CLIENT_SECRET, CALLBACK_URL, TOKEN_FILE);

const command = process.argv[2];
if (command === '--login') {
    if (auth.isSignedIn()) {
        console.error('Already signed in. Run `node stdio.js --logout` first to switch accounts.');
    } else {
        await auth.signIn({ waitMs: 10 * 60 * 1000 });
        console.error(`Signed in. Tokens saved to ${TOKEN_FILE}`);
    }
    process.exit(0);
} else if (command === '--logout') {
    auth.signOut();
    console.error('Signed out and removed saved tokens.');
    process.exit(0);
}

serveStdio(() => createMcpServer(auth, undefined, { localAuth: true }), {
    onerror: (err) => console.error('[aps-mcp]', err),
});
console.error(`[aps-mcp] stdio server ready (signed in: ${auth.isSignedIn()}, tokens: ${TOKEN_FILE})`);
