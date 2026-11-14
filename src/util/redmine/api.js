// util/redmine/api.js - Redmine REST API wrapper
import { getRedmineConfig } from "./getRedmineConfig.js";

export async function redmineRequest(endpoint, options = {}, gitGuiFriendly = false) {
    const { baseUrl, apiKey } = getRedmineConfig(gitGuiFriendly);
    const url = `${baseUrl}${endpoint}`;
    const res = await fetch(url, {
        headers: {
            "X-Redmine-API-Key": apiKey,
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        ...options,
    });

    if (!res.ok) {
        const text = await res.text();
        throw new Error(`Redmine API ${res.status}: ${text}`);
    }

    const text = await res.text();
    if (!text) return null;
    return JSON.parse(text);
}

export async function createIssue(payload, gitGuiFriendly = false) {
    const data = await redmineRequest("/issues.json", {
        method: "POST",
        body: JSON.stringify(payload),
    }, gitGuiFriendly);
    return data.issue.id;
}

export async function updateIssue(ticketId, payload, gitGuiFriendly = false) {
    await redmineRequest(`/issues/${ticketId}.json`, {
        method: "PUT",
        body: JSON.stringify(payload),
    }, gitGuiFriendly);
}