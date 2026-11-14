// util/redmine/checklist.js - Redmine Checklist plugin API
import { getRedmineConfig } from "./getRedmineConfig.js";

async function redmineRequest(baseUrl, apiKey, endpoint, options = {}) {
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

/**
 * Clear all checklist items for a ticket using checklists_attributes with _destroy
 */
export async function clearChecklist(ticketId, gitGuiFriendly = false) {
    const { baseUrl, apiKey } = getRedmineConfig(gitGuiFriendly);
    try {
        const data = await redmineRequest(baseUrl, apiKey, `/issues/${ticketId}/checklists.json`);
        if (!data.checklists || data.checklists.length === 0) {
            return true;
        }

        const formData = new URLSearchParams();
        data.checklists.forEach((item, i) => {
            formData.append(`issue[checklists_attributes][${i}][id]`, item.id.toString());
            formData.append(`issue[checklists_attributes][${i}][_destroy]`, "1");
        });

        const url = `${baseUrl}/issues/${ticketId}.json`;
        const res = await fetch(url, {
            method: "PUT",
            headers: {
                "X-Redmine-API-Key": apiKey,
                "Content-Type": "application/x-www-form-urlencoded",
                "Accept": "application/json",
            },
            body: formData.toString(),
        });

        if (!res.ok) {
            const text = await res.text();
            throw new Error(`Redmine API ${res.status}: ${text}`);
        }
        return true;
    } catch (err) {
        if (err.message.includes("404")) {
            return false;
        }
        throw err;
    }
}

/**
 * Add a checklist item to a ticket
 */
export async function addChecklistItem(ticketId, subject, gitGuiFriendly = false) {
    const { baseUrl, apiKey } = getRedmineConfig(gitGuiFriendly);
    try {
        await redmineRequest(baseUrl, apiKey, `/issues/${ticketId}/checklists.json`, {
            method: "POST",
            body: JSON.stringify({ checklist: { subject } }),
        });
        return true;
    } catch (err) {
        if (err.message.includes("404")) {
            return false;
        }
        throw err;
    }
}

/**
 * Get all checklist items for a ticket
 */
export async function getChecklistItems(ticketId, gitGuiFriendly = false) {
    const { baseUrl, apiKey } = getRedmineConfig(gitGuiFriendly);
    const data = await redmineRequest(baseUrl, apiKey, `/issues/${ticketId}/checklists.json`);
    return data.checklists || [];
}