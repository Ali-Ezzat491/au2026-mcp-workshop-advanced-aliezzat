import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getHubsProjects, getFolderContents, getItemTip, listDesigns } from './aps.js';

const VIEWER_HTML = readFileSync(new URL('./viewer.html', import.meta.url), 'utf-8');

const VIEWER_RESOURCE_URI = 'ui://aps-mcp/viewer.html';
const VIEWER_RESOURCE_MIME_TYPE = 'text/html;profile=mcp-app';
const VIEWER_DOMAINS = [
    'https://developer.api.autodesk.com',
    'https://cdn.derivative.autodesk.com',
    'https://fonts.autodesk.com',
];
const VIEWER_SCRIPT_DOMAINS = ['https://cdn.jsdelivr.net'];

/**
 * @param authenticationProvider  object with getAccessToken(); in local mode also isSignedIn()/signIn()/signOut()
 * @param publicUrl               public origin of the HTTP server (used as the viewer's sandbox domain); omit for stdio
 * @param options.localAuth       register sign-in/sign-out tools for the desktop (stdio) connector
 */
export function createMcpServer(authenticationProvider, publicUrl, { localAuth = false } = {}) {
    const server = new McpServer({
        name: 'aps-mcp-server',
        title: 'Autodesk Design Hubs',
        version: '1.1.0'
    }, {
        instructions: [
            "Browse and preview designs stored in the user's Autodesk hubs (Fusion Team, ACC / BIM 360, Forma).",
            'Start with list-hubs-projects to get hub and project IDs; use list-designs to find models across a whole project,',
            'list-folder-contents to browse folder by folder, and preview-design to show a model in the 3D viewer.',
            "Pass the hub's region to preview-design.",
            localAuth ? 'If a tool reports that sign-in is required, tell the user to finish signing in in their browser, then call the tool again.' : '',
        ].filter(Boolean).join(' '),
    });

    if (localAuth) {
        server.registerTool(
            'sign-in',
            {
                title: 'Sign in to Autodesk',
                description: "Opens the Autodesk sign-in page in the user's browser. Only needed to switch accounts; other tools sign in automatically on first use.",
                inputSchema: z.object({
                    switchAccount: z.boolean().optional().describe('Sign out first so a different Autodesk account can be used.'),
                }),
            },
            async ({ switchAccount = false }) => {
                if (switchAccount) authenticationProvider.signOut();
                if (authenticationProvider.isSignedIn()) {
                    return { content: [{ type: 'text', text: 'Already signed in to Autodesk.' }] };
                }
                await authenticationProvider.signIn();
                return { content: [{ type: 'text', text: 'Signed in to Autodesk.' }] };
            }
        );

        server.registerTool(
            'sign-out',
            {
                title: 'Sign out of Autodesk',
                description: 'Signs out and deletes the saved Autodesk session from this computer.',
            },
            async () => {
                authenticationProvider.signOut();
                return { content: [{ type: 'text', text: 'Signed out of Autodesk.' }] };
            }
        );
    }

    server.registerTool(
        'list-hubs-projects',
        {
            title: 'List hubs and projects',
            description: "Lists all hubs (Fusion Team, ACC / BIM 360, Forma, personal) and their projects available to the signed-in user, with each hub's region.",
            annotations: { readOnlyHint: true }
        },
        async () => {
            const hubs = await getHubsProjects(authenticationProvider);
            return { content: [{ type: 'text', text: JSON.stringify(hubs, null, 2) }] };
        }
    );

    server.registerTool(
        'list-folder-contents',
        {
            title: 'List folder contents',
            description: 'Lists the contents of a folder in a project, or top-level folders if no folder ID is provided.',
            inputSchema: z.object({
                hubId: z.string().describe('Hub ID.'),
                projectId: z.string().describe('Project ID.'),
                folderId: z.string().optional().describe('Folder ID. Omit to list top-level folders.'),
            }),
            annotations: { readOnlyHint: true }
        },
        async ({ hubId, projectId, folderId }) => {
            const items = await getFolderContents(authenticationProvider, hubId, projectId, folderId);
            return { content: [{ type: 'text', text: JSON.stringify(items, null, 2) }] };
        }
    );

    server.registerTool(
        'list-designs',
        {
            title: 'List designs in a project',
            description: "Walks a project's folder tree and lists the design files (Fusion designs, Revit models, drawings, etc.) it contains, optionally filtered by name. Use this to answer \"what models are in this project\" instead of browsing folder by folder.",
            inputSchema: z.object({
                hubId: z.string().describe('Hub ID.'),
                projectId: z.string().describe('Project ID.'),
                folderId: z.string().optional().describe('Start from this folder instead of the project root.'),
                query: z.string().optional().describe('Case-insensitive substring to match against file names.'),
                maxResults: z.number().int().min(1).max(500).optional().describe('Maximum number of designs to return (default 100).'),
            }),
            annotations: { readOnlyHint: true }
        },
        async ({ hubId, projectId, folderId, query, maxResults }) => {
            const result = await listDesigns(authenticationProvider, hubId, projectId, { folderId, query, maxResults });
            return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
        }
    );

    server.registerTool(
        'preview-design',
        {
            title: 'Preview design',
            description: 'Displays an interactive 3D preview of a design in APS Viewer. Use this when the user wants to visualise, inspect, or explore a design file.',
            inputSchema: z.object({
                projectId: z.string().describe('Project ID the design belongs to.'),
                designId: z.string().describe('Item ID of the design to preview.'),
                region: z.string().optional().describe('Hub region (e.g. "US", "EMEA"). Defaults to "US".'),
            }),
            _meta: {
                ui: { resourceUri: VIEWER_RESOURCE_URI },
            },
            annotations: { readOnlyHint: true }
        },
        async ({ projectId, designId, region = 'US' }) => {
            const accessToken = await authenticationProvider.getAccessToken();
            const tip = await getItemTip(authenticationProvider, projectId, designId);
            const config = {
                accessToken,
                env: 'AutodeskProduction2',
                api: region === 'US' ? 'streamingV2' : `streamingV2_${region}`,
            };
            return {
                structuredContent: { name: tip.name, urn: tip.derivativeUrn, config },
                content: [{ type: 'text', text: `Here is the preview of ${tip.name}.` }],
            };
        }
    );

    server.registerResource(
        'viewer',
        VIEWER_RESOURCE_URI,
        { mimeType: VIEWER_RESOURCE_MIME_TYPE },
        async (uri) => ({
            contents: [{
                uri: uri.toString(),
                mimeType: VIEWER_RESOURCE_MIME_TYPE,
                text: VIEWER_HTML,
                _meta: {
                    ui: {
                        ...(publicUrl ? { domain: publicUrl } : {}),
                        csp: {
                            resourceDomains: [...VIEWER_DOMAINS, ...VIEWER_SCRIPT_DOMAINS, 'blob:', 'data:'],
                            connectDomains: [...VIEWER_DOMAINS, 'wss://cdn.derivative.autodesk.com'],
                        },
                    },
                },
            }]
        })
    );

    return server;
}
