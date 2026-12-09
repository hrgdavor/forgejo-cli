#!/usr/bin/env bun
// fg-force-check.js
import { getRepoContext, getHeaders, fetchAllPages } from "./forgejo-utils.js";

const { baseUrl, owner, repo } = getRepoContext();

async function checkPr(prNumber) {
    const commits = [];
    let page = 1;
    while (true) {
        const cres = await fetch(`${baseUrl}/repos/${owner}/${repo}/pulls/${prNumber}/commits?page=${page}&limit=50`, { headers: getHeaders() });
        if (!cres.ok) break;
        const batch = await cres.json();
        commits.push(...batch);
        if (batch.length < 50) break;
        page++;
    }
    const current = new Set(commits.map(c => c.sha));

    const eventsRes = await fetch(`${baseUrl}/repos/${owner}/${repo}/issues/${prNumber}/timeline`, { headers: getHeaders() });
    if (!eventsRes.ok) return [];
    const events = (await eventsRes.json()).sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));

    const results = [];
    let prevLast = null;
    for (const e of events) {
        if (e.type !== "pull_push") continue;
        let body; try { body = JSON.parse(e.body); } catch { body = {}; }
        const commits = body.commit_ids || [];
        const isForce = body.is_force_push === true || (prevLast && !commits.includes(prevLast));
        if (isForce && prevLast && !commits.includes(prevLast) && !current.has(prevLast)) {
            results.push({ sha: prevLast, ev: e });
        }
        if (commits.length) prevLast = commits[0];
    }
    return results;
}

const arg = process.argv[2];

if (arg === "debug") {
    const prNumber = process.argv[3];
    const commits = [];
    let page = 1;
    while (true) {
        const cres = await fetch(`${baseUrl}/repos/${owner}/${repo}/pulls/${prNumber}/commits?page=${page}&limit=50`, { headers: getHeaders() });
        if (!cres.ok) break;
        const batch = await cres.json();
        commits.push(...batch);
        if (batch.length < 50) break;
        page++;
    }
    const eventsRes = await fetch(`${baseUrl}/repos/${owner}/${repo}/issues/${prNumber}/timeline`, { headers: getHeaders() });
    const events = await eventsRes.json();
    console.log("COMMITS:", commits.map(c=>c.sha));
    console.log("EVENTS:", JSON.stringify(events));
    process.exit(0);
}
if (arg === "all") {
    const prs = await fetchAllPages(`${baseUrl}/repos/${owner}/${repo}/pulls?state=all`);
    for (const pr of prs) {
        const missing = await checkPr(pr.number);
        for (const m of missing) console.log(`PR #${pr.number}: ${m.sha} MISSING from current commits (event ${m.ev.id} ${m.ev.created_at})`);
    }
} else {
    const prNumber = arg;
    if (!prNumber) { console.log("Usage: bun run src/fg-force-check.js <PR-number>|all"); process.exit(1); }
    const missing = await checkPr(prNumber);
    if (!missing.length) console.log(`No force-pushed commits missing from PR #${prNumber}.`);
    else for (const m of missing) console.log(`PR #${prNumber}: ${m.sha} MISSING from current commits (event ${m.ev.id} ${m.ev.created_at})`);
}
