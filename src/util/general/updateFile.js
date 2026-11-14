// util/general/updateFile.js - File update utilities

import { writeFileSync } from "fs";

/**
 * Update markdown file with ticket ID in first line
 */
export function updateFileWithTicketId(filepath, ticketId, originalContent) {
    const lines = originalContent.split("\n");
    if (lines[0] && !lines[0].match(/^# \d+/)) {
        lines[0] = `# ${ticketId} - ${lines[0].replace(/^#\s*/, "").trim()}`;
        writeFileSync(filepath, lines.join("\n"), "utf-8");
    }
}