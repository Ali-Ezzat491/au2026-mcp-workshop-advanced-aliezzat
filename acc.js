// Read-only access to ACC (Autodesk Construction Cloud) Issues and RFIs.
// Both APIs accept the same 3-legged data:read token the rest of the server uses.
// They are ACC-only: BIM 360 projects are not supported by these endpoints.

const BASE = 'https://developer.api.autodesk.com/construction';

/** Data Management project IDs carry a "b." prefix; the ACC APIs want the bare UUID. */
export function accProjectId(projectId) {
    return projectId.startsWith('b.') ? projectId.slice(2) : projectId;
}

async function accRequest(authenticationProvider, method, path, { query, body, region } = {}) {
    const token = await authenticationProvider.getAccessToken();
    const url = new URL(BASE + path);
    for (const [key, value] of Object.entries(query ?? {})) {
        if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    const headers = { Authorization: `Bearer ${token}` };
    if (region && region !== 'US') headers['x-ads-region'] = region; // routed automatically when unset, just slower
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
        const text = await response.text().catch(() => '');
        const hint = response.status === 403
            ? ' (the signed-in user may lack access to this module, or the app is not added under ACC Account Admin → Custom Integrations)'
            : response.status === 404
                ? ' (check the project ID; these endpoints only work for ACC projects, not BIM 360)'
                : '';
        throw new Error(`ACC API ${method} ${url.pathname} failed: ${response.status} ${response.statusText}${hint}. ${text.slice(0, 500)}`);
    }
    return response.json();
}

// ---------- Issues ----------

export async function listIssueTypes(authenticationProvider, projectId, region) {
    const result = await accRequest(authenticationProvider, 'GET', `/issues/v1/projects/${accProjectId(projectId)}/issue-types`, {
        query: { include: 'subtypes', limit: 200 },
        region,
    });
    return (result.results ?? []).map(type => ({
        id: type.id,
        title: type.title,
        isActive: type.isActive,
        subtypes: (type.subtypes ?? []).map(sub => ({ id: sub.id, title: sub.title, code: sub.code, isActive: sub.isActive })),
    }));
}

async function issueTypeNames(authenticationProvider, projectId, region) {
    try {
        const types = await listIssueTypes(authenticationProvider, projectId, region);
        const names = new Map();
        for (const type of types) {
            names.set(type.id, type.title);
            for (const sub of type.subtypes) names.set(sub.id, sub.title);
        }
        return names;
    } catch {
        return new Map(); // names are a convenience; never fail the listing over them
    }
}

function summarizeIssue(issue, typeNames) {
    return {
        id: issue.id,
        displayId: issue.displayId,
        title: issue.title,
        status: issue.status,
        type: typeNames.get(issue.issueTypeId) ?? issue.issueTypeId,
        subtype: typeNames.get(issue.issueSubtypeId) ?? issue.issueSubtypeId,
        assignedTo: issue.assignedTo,
        assignedToType: issue.assignedToType,
        dueDate: issue.dueDate,
        locationDetails: issue.locationDetails,
        createdBy: issue.createdBy,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
        closedAt: issue.closedAt,
        commentCount: issue.commentCount,
        linkedDocuments: (issue.linkedDocuments ?? []).map(doc => doc.urn),
    };
}

export async function listIssues(authenticationProvider, projectId, options = {}) {
    const { region, status, assignedTo, issueTypeId, dueDate, search, displayId, sortBy, limit = 50, offset = 0 } = options;
    const [result, typeNames] = await Promise.all([
        accRequest(authenticationProvider, 'GET', `/issues/v1/projects/${accProjectId(projectId)}/issues`, {
            query: {
                'filter[status]': Array.isArray(status) ? status.join(',') : status,
                'filter[assignedTo]': assignedTo,
                'filter[issueTypeId]': issueTypeId,
                'filter[dueDate]': dueDate,
                'filter[search]': search,
                'filter[displayId]': displayId,
                sortBy,
                limit,
                offset,
            },
            region,
        }),
        issueTypeNames(authenticationProvider, projectId, region),
    ]);
    return {
        totalResults: result.pagination?.totalResults,
        offset: result.pagination?.offset ?? offset,
        limit: result.pagination?.limit ?? limit,
        issues: (result.results ?? []).map(issue => summarizeIssue(issue, typeNames)),
    };
}

export async function getIssue(authenticationProvider, projectId, issueId, { region, includeComments = true } = {}) {
    const id = accProjectId(projectId);
    const [issue, typeNames, comments] = await Promise.all([
        accRequest(authenticationProvider, 'GET', `/issues/v1/projects/${id}/issues/${issueId}`, { region }),
        issueTypeNames(authenticationProvider, projectId, region),
        includeComments
            ? accRequest(authenticationProvider, 'GET', `/issues/v1/projects/${id}/issues/${issueId}/comments`, { query: { limit: 100 }, region })
            : Promise.resolve(null),
    ]);
    return {
        ...summarizeIssue(issue, typeNames),
        description: issue.description,
        startDate: issue.startDate,
        watchers: issue.watchers,
        rootCauseId: issue.rootCauseId,
        customAttributes: issue.customAttributes,
        closedBy: issue.closedBy,
        ...(comments ? {
            comments: (comments.results ?? []).map(c => ({ body: c.body, createdBy: c.createdBy, createdAt: c.createdAt })),
        } : {}),
    };
}

// ---------- RFIs (v3) ----------

function summarizeRfi(rfi) {
    return {
        id: rfi.id,
        customIdentifier: rfi.customIdentifier,
        title: rfi.title,
        question: rfi.question,
        status: rfi.status,
        assignedTo: rfi.assignedTo,
        dueDate: rfi.dueDate,
        priority: rfi.priority,
        discipline: rfi.discipline,
        category: rfi.category,
        location: rfi.location,
        createdBy: rfi.createdBy,
        createdAt: rfi.createdAt,
        updatedAt: rfi.updatedAt,
        closedAt: rfi.closedAt,
        officialResponse: rfi.officialResponse,
    };
}

export async function listRfis(authenticationProvider, projectId, options = {}) {
    const { region, search, status, filter, limit = 50, offset = 0 } = options;
    const body = { limit, offset };
    if (search) body.search = search;
    const mergedFilter = { ...(filter ?? {}) };
    if (status?.length) mergedFilter.status = Array.isArray(status) ? status : [status];
    if (Object.keys(mergedFilter).length) body.filter = mergedFilter;

    const result = await accRequest(authenticationProvider, 'POST', `/rfis/v3/projects/${accProjectId(projectId)}/search:rfis`, { body, region });
    return {
        totalResults: result.pagination?.totalResults,
        offset: result.pagination?.offset ?? offset,
        limit: result.pagination?.limit ?? limit,
        rfis: (result.results ?? []).map(summarizeRfi),
    };
}

export async function getRfi(authenticationProvider, projectId, rfiId, { region } = {}) {
    const rfi = await accRequest(authenticationProvider, 'GET', `/rfis/v3/projects/${accProjectId(projectId)}/rfis/${rfiId}`, { region });
    return { ...summarizeRfi(rfi), ...rfi }; // single RFI: return everything, summary fields first
}
