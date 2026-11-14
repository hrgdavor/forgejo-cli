#!/usr/bin/env bun
// red-ticket.js - Sync markdown ticket to Redmine (create or update)
//
// Usage:
//   bun run src/red-ticket.js <markdown-file> <parent-id> --qa-field <field-id> [options]
//
// The markdown file format:
//   # TITLE (or # 123 — TITLE for existing ticket)
//   ## Description
//   ...
//   ## Developer
//   ...
//   ## QA
//   ... (goes to custom field defined by --qa-field)
//   ## Checklist
//   - [ ] Item 1
//   - [ ] Item 2
//
// On create: posts to Redmine, adds checklist, updates file with ticket number
// On update: updates ticket, clears checklist, re-adds checklist

import { getRedmineConfig } from "./util/redmine/getRedmineConfig.js";
import { fail } from "./util/general/fail.js";
import { info } from "./util/general/info.js";
import { ok } from "./util/general/ok.js";
import { readPackageJson } from "./util/general/readPackageJson.js";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname } from "path";

import { readTicketFile } from "./util/redmine/parseTicketMarkdown.js";
import { buildTicketPayload } from "./util/redmine/buildTicketPayload.js";
import { clearChecklist, addChecklistItem } from "./util/redmine/checklist.js";
import { createIssue, updateIssue } from "./util/redmine/api.js";
import { updateFileWithTicketId } from "./util/general/updateFile.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function printHelp() {
    console.log("Usage:");
    console.log("  bun run src/red-ticket.js <markdown-file> <parent-id> --qa-field <field-id> [options]");
    console.log("");
    console.log("Arguments:");
    console.log("  <markdown-file>   Path to markdown ticket file");
    console.log("  <parent-id>       Parent ticket ID (numeric)");
    console.log("");
    console.log("Required options:");
    console.log("  --qa-field <id>   Custom field ID for QA section");
    console.log("");
    console.log("Required for CREATE (new tickets):");
    console.log("  --project-id <id>     Redmine project ID");
    console.log("  --tracker-id <id>     Redmine tracker ID");
    console.log("  --status-id <id>      Redmine status ID (optional, uses default if omitted)");
    console.log("");
    console.log("Or set in package.json:");
    console.log('  "redmine_default_project_id"  - default project ID');
    console.log('  "redmine_default_tracker_id"  - default tracker ID');
    console.log('  "redmine_default_status_id"   - default status ID');
    console.log("");
    console.log("Secrets (env var → ~/.forgejo-cli.env → OS vault):");
    console.log("  REDMINE_URL       - Base URL of your Redmine instance");
    console.log("  REDMINE_API_KEY   - Your Redmine API key");
    console.log("");
    console.log("Markdown format:");
    console.log("  # Title                    (or # 123 - Title for existing ticket)");
    console.log("  ## Description");
    console.log("  ...description...");
    console.log("  ## Developer");
    console.log("  ...developer notes...");
    console.log("  ## QA");
    console.log("  ...test cases...           (goes to custom field --qa-field)");
    console.log("  ## Checklist");
    console.log("  - [ ] Item 1");
    console.log("  - [ ] Item 2");
    process.exit(0);
}

async function main() {
    const args = Bun.argv.slice(2);

    if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
        printHelp();
    }

    const { pkg } = { pkg: readPackageJson() };

    // Parse arguments
    const positional = [];
    let qaFieldId = null;
    let projectId = pkg.redmine_default_project_id || null;
    let trackerId = pkg.redmine_default_tracker_id || null;
    let statusId = pkg.redmine_default_status_id || null;

    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--qa-field") {
            qaFieldId = parseInt(args[i + 1], 10);
            i++;
        } else if (args[i] === "--project-id") {
            projectId = parseInt(args[i + 1], 10);
            i++;
        } else if (args[i] === "--tracker-id") {
            trackerId = parseInt(args[i + 1], 10);
            i++;
        } else if (args[i] === "--status-id") {
            statusId = parseInt(args[i + 1], 10);
            i++;
        } else {
            positional.push(args[i]);
        }
    }

    if (positional.length < 2) {
        console.error("❌ Missing arguments. Need <markdown-file> <parent-id>");
        printHelp();
    }

    if (!qaFieldId) {
        console.error("❌ --qa-field is required");
        printHelp();
    }

    const [markdownFile, parentIdStr] = positional;
    const parentId = parseInt(parentIdStr, 10);

    if (isNaN(parentId)) {
        console.error("❌ Parent ID must be a number");
        process.exit(1);
    }

    // Read and parse markdown file
    let ticket;
    try {
        ticket = readTicketFile(markdownFile);
    } catch {
        console.error(`❌ Cannot read file: ${markdownFile}`);
        process.exit(1);
    }

    // For CREATE, need project_id and tracker_id
    if (!ticket.ticketId) {
        if (!projectId) {
            console.error("❌ --project-id is required for creating new tickets (or set redmine_default_project_id in package.json)");
            printHelp();
        }
        if (!trackerId) {
            console.error("❌ --tracker-id is required for creating new tickets (or set redmine_default_tracker_id in package.json)");
            printHelp();
        }
    }

    // Get Redmine config
    const { baseUrl, apiKey } = getRedmineConfig();

    // Build payload
    const payload = buildTicketPayload(ticket, parentId, qaFieldId, !ticket.ticketId, projectId, trackerId, statusId);

    if (ticket.ticketId) {
        // UPDATE existing ticket
        info(`Updating ticket #${ticket.ticketId}...`);
        await updateIssue(ticket.ticketId, payload);

        // Clear and re-add checklist (only if plugin available)
        const cleared = await clearChecklist(ticket.ticketId);
        if (cleared) {
            info(`Adding ${ticket.checklist.length} checklist items...`);
            for (const item of ticket.checklist) {
                await addChecklistItem(ticket.ticketId, item);
            }
        } else {
            info("Checklist plugin not available - skipping checklist update (would create duplicates)");
        }

        ok(`Updated ticket #${ticket.ticketId}`);
    } else {
        // CREATE new ticket
        info("Creating new ticket...");
        const ticketId = await createIssue(payload);

        if (ticket.checklist.length > 0) {
            const added = await addChecklistItem(ticketId, ticket.checklist[0]);
            if (added) {
                info(`Adding ${ticket.checklist.length} checklist items...`);
                for (const item of ticket.checklist) {
                    await addChecklistItem(ticketId, item);
                }
            } else {
                info("Checklist plugin not available - skipping checklist");
            }
        }

        // Update file with ticket number
        updateFileWithTicketId(markdownFile, ticketId, ticket.content);
        ok(`Created ticket #${ticketId} and updated ${markdownFile}`);
    }
}

main().catch(err => {
    console.error("❌ Unexpected error:", err.message);
    process.exit(1);
});