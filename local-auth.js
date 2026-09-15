// Local (desktop) sign-in for the stdio connector.
//
// Unlike the HTTP server, which relies on the OAuth proxy in proxy.js, the stdio
// server runs on the user's own machine. Sign-in works like a desktop app:
//   1. open the Autodesk login page in the default browser,
//   2. catch the redirect on a short-lived local HTTP listener,
//   3. exchange the code and persist the refresh token on disk so later
//      launches do not ask again (APS refresh tokens last ~15 days and rotate on use).

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { UserAuthenticationProvider } from './aps.js';

const LOGIN_PAGE_TTL_MS = 10 * 60 * 1000; // how long the callback listener waits for the user
const DEFAULT_WAIT_MS = 90 * 1000; // how long a tool call blocks waiting for sign-in before giving up

const log = (...args) => console.error('[aps-mcp]', ...args); // stdout is the MCP wire in stdio mode

export class PersistentUserAuthenticationProvider extends UserAuthenticationProvider {
    constructor(clientId, clientSecret, callbackUrl, tokenFile) {
        super(clientId, clientSecret, callbackUrl);
        this.tokenFile = tokenFile;
        this.pendingLogin = null;
        this.#load();
    }

    #load() {
        try {
            const saved = JSON.parse(readFileSync(this.tokenFile, 'utf-8'));
            if (saved.refreshToken) {
                this.cache = { accessToken: saved.accessToken ?? null, refreshToken: saved.refreshToken, expiresAt: saved.expiresAt ?? 0 };
            }
        } catch {
            // no token file yet, or unreadable: start signed out
        }
    }

    #save() {
        mkdirSync(dirname(this.tokenFile), { recursive: true });
        writeFileSync(this.tokenFile, JSON.stringify(this.cache), { mode: 0o600 });
    }

    isSignedIn() {
        return Boolean(this.cache.refreshToken);
    }

    signOut() {
        this.cache = { accessToken: null, refreshToken: null, expiresAt: 0 };
        rmSync(this.tokenFile, { force: true });
    }

    async exchangeAuthCode(code) {
        await super.exchangeAuthCode(code);
        this.#save();
    }

    async refreshAccessToken(refreshToken) {
        try {
            await super.refreshAccessToken(refreshToken);
            this.#save();
        } catch (err) {
            // Refresh tokens expire after ~15 days of inactivity and are single-use; a failed refresh means we must start over.
            log('Token refresh failed, clearing saved session:', err.message);
            this.signOut();
            throw new Error('Your Autodesk session has expired. Use the sign-in tool (or run `npm run login`) and try again.');
        }
    }

    async getAccessToken() {
        if (!this.isSignedIn()) {
            await this.signIn();
        }
        return super.getAccessToken();
    }

    /**
     * Starts (or joins) an interactive sign-in and waits up to `waitMs` for it to finish.
     * If the user has not completed the login by then, throws an error that carries the URL,
     * while the local callback listener keeps waiting so a late completion still lands.
     */
    async signIn({ waitMs = DEFAULT_WAIT_MS } = {}) {
        if (!this.pendingLogin) {
            this.pendingLogin = this.#startLogin();
            this.pendingLogin.promise.finally(() => { this.pendingLogin = null; });
        }
        const { promise, url } = this.pendingLogin;
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(
                `Autodesk sign-in is required. A browser window should have opened; if not, open this link and sign in, then retry: ${url}`
            )), waitMs);
        });
        try {
            await Promise.race([promise, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    #startLogin() {
        const callback = new URL(this.callbackUrl);
        const port = Number(callback.port || (callback.protocol === 'https:' ? 443 : 80));
        const state = randomBytes(16).toString('base64url');
        const url = `${this.getAuthorizationUrl()}&state=${state}`;

        let settle;
        const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });

        const server = createServer(async (req, res) => {
            const reqUrl = new URL(req.url, `http://${req.headers.host}`);
            if (reqUrl.pathname !== callback.pathname) {
                res.writeHead(404).end();
                return;
            }
            const code = reqUrl.searchParams.get('code');
            const error = reqUrl.searchParams.get('error');
            if (reqUrl.searchParams.get('state') !== state) {
                res.writeHead(400, { 'Content-Type': 'text/plain' }).end('State mismatch. Please retry the sign-in.');
                return;
            }
            try {
                if (error || !code) throw new Error(reqUrl.searchParams.get('error_description') || error || 'No authorization code returned.');
                await this.exchangeAuthCode(code);
                res.writeHead(200, { 'Content-Type': 'text/html' }).end(page('Signed in to Autodesk', 'You can close this tab and go back to Claude.'));
                finish();
                settle.resolve();
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'text/html' }).end(page('Sign-in failed', err.message));
                finish();
                settle.reject(err);
            }
        });

        const ttl = setTimeout(() => { finish(); settle.reject(new Error('Sign-in timed out.')); }, LOGIN_PAGE_TTL_MS);
        function finish() {
            clearTimeout(ttl);
            server.close();
        }

        server.once('error', (err) => {
            finish();
            const hint = err.code === 'EADDRINUSE'
                ? `Port ${port} is already in use (is the HTTP server from index.js running?). Stop it, or set APS_CALLBACK_URL to a different registered callback.`
                : err.message;
            settle.reject(new Error(`Could not start the local sign-in listener: ${hint}`));
        });
        server.listen(port, () => {
            log(`Waiting for Autodesk sign-in on ${this.callbackUrl}`);
            openBrowser(url);
        });

        return { promise, url };
    }
}

function page(title, body) {
    return `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#111;color:#eee">
<div style="text-align:center"><h1>${title}</h1><p>${body}</p></div></body>`;
}

function openBrowser(url) {
    try {
        const [cmd, args] = process.platform === 'win32'
            ? ['rundll32', ['url.dll,FileProtocolHandler', url]] // handles "&" in the query string without a shell
            : process.platform === 'darwin'
                ? ['open', [url]]
                : ['xdg-open', [url]];
        spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
    } catch (err) {
        log('Could not open a browser automatically:', err.message);
    }
    log('Sign-in URL:', url);
}
