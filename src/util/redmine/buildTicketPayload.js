// util/redmine/buildTicketPayload.js - Build Redmine ticket payload from parsed data

/**
 * Build description from description and developer sections
 */
export function buildDescription(description, developer) {
    const parts = [];
    if (description) parts.push(`## Description\n${description}`);
    if (developer) parts.push(`## Developer\n${developer}`);
    return parts.join("\n\n");
}

/**
 * Build Redmine issue payload
 */
export function buildTicketPayload(parsed, parentId, qaFieldId, isCreate, projectId, trackerId, statusId) {
    const description = buildDescription(parsed.description, parsed.developer);
    const payload = {
        issue: {
            subject: parsed.title,
            description,
            parent_issue_id: parentId,
            custom_fields: [
                { id: qaFieldId, value: parsed.qa },
            ],
        },
    };

    // Add required fields for CREATE
    if (isCreate) {
        payload.issue.project_id = projectId;
        payload.issue.tracker_id = trackerId;
        if (statusId) payload.issue.status_id = statusId;
    }

    return payload;
}