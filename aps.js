import { AuthenticationClient, Scopes, ResponseType } from '@aps_sdk/authentication';
import { DataManagementClient } from '@aps_sdk/data-management';

const SCOPES = [Scopes.DataRead];

export class UserAuthenticationProvider {
    constructor(clientId, clientSecret, callbackUrl) {
        this.authClient = new AuthenticationClient();
        this.clientId = clientId;
        this.clientSecret = clientSecret;
        this.callbackUrl = callbackUrl;
        this.cache = {
            accessToken: null,
            refreshToken: null,
            expiresAt: 0
        };
    }

    getAuthorizationUrl() {
        return this.authClient.authorize(this.clientId, ResponseType.Code, this.callbackUrl, SCOPES);
    }

    async exchangeAuthCode(code) {
        const credentials = await this.authClient.getThreeLeggedToken(this.clientId, code, this.callbackUrl, { clientSecret: this.clientSecret });
        this.cache.accessToken = credentials.access_token;
        this.cache.refreshToken = credentials.refresh_token;
        this.cache.expiresAt = Date.now() + credentials.expires_in * 1000;
    }

    async refreshAccessToken(refreshToken) {
        const credentials = await this.authClient.refreshToken(refreshToken, this.clientId, { clientSecret: this.clientSecret });
        this.cache.accessToken = credentials.access_token;
        this.cache.refreshToken = credentials.refresh_token;
        this.cache.expiresAt = Date.now() + credentials.expires_in * 1000;
    }

    async getAccessToken() {
        if (this.cache.accessToken && this.cache.expiresAt > Date.now() + 60 * 1000) { // refresh a minute early to absorb clock skew and request latency
            return this.cache.accessToken;
        } else if (this.cache.refreshToken) {
            await this.refreshAccessToken(this.cache.refreshToken);
            return this.cache.accessToken;
        } else {
            throw new Error('Not authenticated');
        }
    }
}

const HUB_KINDS = {
    'hubs:autodesk.core:Hub': 'Fusion Team',
    'hubs:autodesk.bim360:Account': 'ACC / BIM 360',
    'hubs:autodesk.a360:PersonalHub': 'Personal (A360)',
};

// Data Management pages are capped at 200 entries; follow links.next until exhausted.
async function allPages(fetchPage) {
    const results = [];
    for (let pageNumber = 0; ; pageNumber++) {
        const { data = [], links } = await fetchPage(pageNumber);
        results.push(...data);
        if (!links?.next || data.length === 0) return results;
    }
}

export async function getHubsProjects(authenticationProvider) {
    const client = new DataManagementClient({ authenticationProvider });
    const { data: hubs = [] } = await client.getHubs();
    return Promise.all(hubs.map(async hub => {
        const projects = await allPages(pageNumber => client.getHubProjects(hub.id, { pageNumber, pageLimit: 200 }));
        return {
            id: hub.id,
            name: hub.attributes.name,
            kind: HUB_KINDS[hub.attributes.extension?.type] ?? hub.attributes.extension?.type,
            region: hub.attributes.region,
            projects: projects.map(p => ({ id: p.id, name: p.attributes.name }))
        };
    }));
}

function summarizeEntry(item) {
    return {
        type: item.type,
        id: item.id,
        name: item.attributes.displayName,
        extensionType: item.attributes.extension?.type, // e.g. items:autodesk.fusion360:Design, items:autodesk.core:File
        modifiedAt: item.attributes.lastModifiedTime,
        modifiedBy: item.attributes.lastModifiedUserName
    };
}

export async function getFolderContents(authenticationProvider, hubId, projectId, folderId) {
    const client = new DataManagementClient({ authenticationProvider });
    const items = folderId
        ? await allPages(pageNumber => client.getFolderContents(projectId, folderId, { pageNumber, pageLimit: 200 }))
        : (await client.getProjectTopFolders(hubId, projectId)).data ?? [];
    return items
        .filter(item => !item.attributes.hidden) // skip entries the product UI hides, e.g. system folders
        .map(summarizeEntry);
}

/**
 * Walks a project's folder tree breadth-first and returns the design files it finds, so the agent
 * can answer "what models are in this project" without browsing folder by folder.
 */
export async function listDesigns(authenticationProvider, hubId, projectId, { folderId, query, maxResults = 100, maxDepth = 6 } = {}) {
    const needle = query?.toLowerCase();
    const designs = [];
    let queue = [{ folderId, path: '' }];
    let depth = 0;
    let truncated = false;
    while (queue.length && depth <= maxDepth && designs.length < maxResults) {
        const next = [];
        for (const { folderId: currentFolder, path } of queue) {
            const entries = await getFolderContents(authenticationProvider, hubId, projectId, currentFolder);
            for (const entry of entries) {
                if (entry.type === 'folders') {
                    next.push({ folderId: entry.id, path: path ? `${path}/${entry.name}` : entry.name });
                } else if (!needle || entry.name.toLowerCase().includes(needle)) {
                    if (designs.length >= maxResults) { truncated = true; break; }
                    designs.push({ ...entry, folder: path || '(root)' });
                }
            }
        }
        queue = next;
        depth++;
    }
    if (queue.length && depth > maxDepth) truncated = true;
    return { designs, truncated };
}

export async function getItemTip(authenticationProvider, projectId, itemId) {
    const client = new DataManagementClient({ authenticationProvider });
    const { data } = await client.getItemTip(projectId, itemId);
    const derivativeUrn = data.relationships?.derivatives?.data?.id;
    if (!derivativeUrn) {
        throw new Error(`"${data.attributes.displayName}" has no viewable derivative (it may still be processing, or the file type is not viewable).`);
    }
    return {
        name: data.attributes.displayName,
        derivativeUrn
    };
}
