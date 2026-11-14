// util/redmine/parseTicketMarkdown.js - Parse markdown ticket files
import { readFileSync } from "fs";

/**
 * Extract checklist items from markdown content
 */
export function extractChecklist(content) {
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    const checklist = [];
    let inChecklist = false;

    for (const line of lines) {
        if (line.startsWith("## ")) {
            inChecklist = line.slice(3).trim().toLowerCase() === "checklist";
            continue;
        }
        if (inChecklist) {
            const match = line.match(/^-\s*\[\s*[xX]?\s*\]\s*(.+)$/);
            if (match) {
                checklist.push(match[1].trim());
            }
        }
    }
    return checklist;
}

/**
 * Parse markdown ticket file
 * @returns {Object} { ticketId, title, description, developer, qa, checklist }
 */
export function parseTicketMarkdown(content) {
    // Normalize line endings
    content = content.replace(/\r\n/g, "\n");

    // Normalize em dashes to regular dashes
    content = content.replace(/—/g, "-");

    const lines = content.split("\n");
    let ticketId = null;

    // Check if first line has ticket number: # 123 - Title
    if (lines[0] && lines[0].startsWith("# ")) {
        const match = lines[0].match(/^# (\d+)\s*[—-]\s*(.+)$/);
        if (match) {
            ticketId = parseInt(match[1], 10);
            lines[0] = `# ${match[2]}`; // Normalize for title extraction
        }
    }

    const title = lines[0]?.replace(/^#\s*/, "").trim() || "";

    const sections = {
        description: [],
        developer: [],
        qa: [],
    };
    let currentSection = "";

    for (const line of lines.slice(1)) {
        if (line.startsWith("## ")) {
            currentSection = line.slice(3).trim().toLowerCase();
            continue;
        }

        if (currentSection === "description") {
            sections.description.push(line);
        } else if (currentSection === "developer") {
            sections.developer.push(line);
        } else if (currentSection === "qa") {
            sections.qa.push(line);
        }
    }

    return {
        ticketId,
        title,
        description: sections.description.join("\n").trim(),
        developer: sections.developer.join("\n").trim(),
        qa: sections.qa.join("\n").trim(),
    };
}

/**
 * Read and parse a ticket markdown file
 */
export function readTicketFile(filepath) {
    const content = readFileSync(filepath, "utf-8");
    const parsed = parseTicketMarkdown(content);
    parsed.checklist = extractChecklist(content);
    return { content, ...parsed };
}