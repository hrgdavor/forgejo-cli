#!/usr/bin/env bun
// fg-align.js
import { getRepoContext, getHeaders, fetchAllPages } from "./forgejo-utils.js";
import { runForgejoAuthOnly } from "./util/forgejo/authReport.js";
import { spawnSync } from "bun";
import { fail, info, ok } from "./utils.js";

const { baseUrl, owner, repo } = getRepoContext();

function printHelp() {
    console.log("Usage:");
    console.log("  bun run src/fg-align.js                - list open PRs with mergeable status");
    console.log("  bun run src/fg-align.js all            - merge base into all mergeable PR branches and push");
    console.log("  bun run src/fg-align.js wip            - try to merge base into all WIP PR branches and push");
    console.log("  bun run src/fg-align.js <PR-numbers>   - merge base into specific PR branches and push");
    console.log("  bun run src/fg-align.js --help         - show this help message");
    console.log("");
    console.log("Alignment means merging the base branch into the PR branch");
    console.log("so the PR is no longer behind. It does NOT merge the PR into base.");
    console.log("");
    console.log("Flags:");
    console.log("  all                    Merge base into every open PR that is mergeable and push");
    console.log("  wip                    Try to merge base into all WIP PRs (mergeable=false), report conflicts");
    console.log("  <PR-numbers>           Numeric PR IDs, comma-separated (e.g. 123,456,789)");
    console.log("  --auth-only            Verify Forgejo auth for this repository, then exit");
    console.log("  --as <actor>           Act as a named Gitea actor (e.g. a bot)");
    console.log("  --help, -h             Show this help");
    console.log("");
    console.log("Environment variables:");
    console.log("  FORGEJO_TOKEN  - Forgejo/Gitea personal access token");
    process.exit(0);
}

function isMergeable(details) {
    return details.mergeable === true;
}

function hasInProgressMerge() {
    const pathResult = spawnSync(["git", "rev-parse", "--git-path", "MERGE_HEAD"],
        { stdio: ["pipe", "pipe", "pipe"] });
    if (pathResult.exitCode !== 0) return false;
    const mergeHeadPath = pathResult.stdout.toString().trim();
    const exists = spawnSync(["test", "-f", mergeHeadPath],
        { stdio: ["pipe", "pipe", "pipe"] });
    return exists.exitCode === 0;
}

function abortInProgressMerge(context) {
    if (!hasInProgressMerge()) return;
    console.error(`⚠️  Detected in-progress merge${context ? ` on "${context}"` : ""} — aborting it.`);
    const abort = spawnSync(["git", "merge", "--abort"], { stdio: ["pipe", "pipe", "pipe"] });
    if (abort.exitCode !== 0) {
        fail(`Found in-progress merge that cannot be auto-aborted. Resolve manually.`);
    }
}

function classifyPr(details) {
    if (details.mergeable === false) {
        return { kind: "blocked", reason: "mergeable=false" };
    }
    if (!details.base?.ref) {
        return { kind: "unknown", reason: "missing base.ref" };
    }
    if (!details.base?.sha) {
        return { kind: "unknown", reason: "missing base.sha" };
    }
    if (!details.merge_base) {
        return { kind: "unknown", reason: "missing merge_base" };
    }
    if (details.merge_base !== details.base.sha) {
        return { kind: "behind", baseRef: details.base.ref, baseSha: details.base.sha };
    }
    return { kind: "clean", baseRef: details.base.ref };
}

function assertBaseRefFetched(baseRef, prNumber) {
    const verify = spawnSync(["git", "rev-parse", "--verify", "--quiet", `origin/${baseRef}`],
        { stdio: ["pipe", "pipe", "pipe"] });
    if (verify.exitCode !== 0) {
        console.error(`❌ PR #${prNumber}: base branch '${baseRef}' not found on origin — skipping.`);
        return false;
    }
    return true;
}

async function fetchPrDetails(prNumber) {
    const res = await fetch(`${baseUrl}/repos/${owner}/${repo}/pulls/${prNumber}`, { headers: getHeaders() });
    if (!res.ok) throw new Error(`Failed to fetch PR #${prNumber}: ${res.statusText}`);
    return await res.json();
}

function runGit(args, label = `git ${args.join(" ")}`) {
    const result = spawnSync(["git", ...args]);
    if (result.exitCode !== 0) {
        const msg = result.stderr.toString().trim() || result.stdout.toString().trim();
        throw new Error(`${label}: ${msg}`);
    }
    return result.stdout.toString().trim();
}

async function alignPr(prNumber) {
    const details = await fetchPrDetails(prNumber);
    const headRef = details.head.ref;
    const baseRef = details.base.ref;

    const currentBranch = runGit(["branch", "--show-current"], "get current branch");

    abortInProgressMerge(currentBranch);

    const statusResult = spawnSync(["git", "status", "--porcelain"], { stdio: ["pipe", "pipe", "pipe"] });
    if (statusResult.exitCode === 0 && statusResult.stdout.toString().trim()) {
        fail(`Working tree is not clean on "${currentBranch}". Stash or commit changes before aligning.`);
    }

    const headBranch = runGit(["branch", "--list", headRef], "branch check");
    if (!headBranch) {
        const remoteHead = runGit(["branch", "-r", "--list", `origin/${headRef}`], "remote branch check");
        if (!remoteHead) {
            fail(`Branch "${headRef}" not found locally or on origin. Cannot merge.`);
        }
        runGit(["branch", headRef, `origin/${headRef}`], "create local branch");
    }

    info(`Fetching all refs from origin...`);
    spawnSync(["git", "fetch", "origin"], { stdio: ["pipe", "pipe", "pipe"] });
    spawnSync(["git", "reset", "--hard", `origin/${headRef}`], { stdio: ["pipe", "pipe", "pipe"] });
    const checkout = spawnSync(["git", "checkout", headRef], { stdio: ["pipe", "pipe", "pipe"] });
    if (checkout.exitCode !== 0) {
        fail(`Failed to checkout ${headRef}: ${checkout.stderr.toString().trim()}`);
    }

    info(`Fetching ${baseRef} from origin...`);
    spawnSync(["git", "fetch", "origin", baseRef], { stdio: ["pipe", "pipe", "pipe"] });

    if (!assertBaseRefFetched(baseRef, prNumber)) {
        return false;
    }

    info(`Merging ${baseRef} into ${headRef}...`);
    const merge = spawnSync([
        "git", "merge", `origin/${baseRef}`,
        "--no-ff",
        "-Xignore-space-change",
        "-m", `Merge branch '${baseRef}' into ${headRef}`
    ], { stdio: ["pipe", "pipe", "pipe"] });

    if (merge.exitCode !== 0) {
        const mergeErr = merge.stderr.toString().trim();
        if (/already up to date/i.test(mergeErr)) {
            console.log(`✅ PR #${prNumber} is already up to date with ${baseRef}.`);
            return true;
        }
        const abort = spawnSync(["git", "merge", "--abort"], { stdio: ["pipe", "pipe", "pipe"] });
        if (abort.exitCode !== 0) {
            console.error(`⚠️  Failed to abort merge after conflict on PR #${prNumber}:`);
            console.error(`   ${abort.stderr.toString().trim()}`);
            console.error(`   Repository may be in a conflicted state. Aborting the run.`);
            process.exit(1);
        }
        console.error(`❌ Merge of PR #${prNumber} produced conflicts — aborted locally.`);
        console.error(`   The PR branch is unchanged on origin. You can re-attempt after resolving on the PR itself.`);
        console.error(`   ${mergeErr}`);
        return false;
    }

    info(`Pushing ${headRef}...`);
    const push = spawnSync(["git", "push", "origin", headRef], { stdio: ["pipe", "pipe", "pipe"] });
    if (push.exitCode !== 0) {
        const pushErr = push.stderr.toString().trim();
        if (/permission|protected|fork/i.test(pushErr)) {
            console.error(`⚠️  Cannot push to "${headRef}" — this PR is from a fork or branch is protected.`);
            console.error(`   Please merge and push locally:`);
            console.error(`   git checkout ${headRef} && git merge ${baseRef} --no-ff -Xignore-space-change -m "Merge branch '${baseRef}' into ${headRef}" && git push origin ${headRef}`);
        } else {
            console.error(`❌ Push failed for PR #${prNumber}: ${pushErr}`);
        }
        return false;
    }

    return true;
}

async function main() {
    const args = Bun.argv.slice(2);

    const allArgs = args.flatMap(a => a.split(","));
    const firstArg = allArgs[0] || "list";

    if (firstArg === "--help" || firstArg === "-h") {
        printHelp();
    }

    if (args.includes("--auth-only")) {
        process.exit(await runForgejoAuthOnly());
    }

    // Keep local refs up to date - required for accurate merge-base checks
    info("Fetching from origin...");
    runGit(["fetch", "origin"]);

    const listOnly = firstArg === "list";
    const shouldAlignAll = firstArg === "all";
    const shouldAlignWip = firstArg === "wip";

    let targetPrIds = [];
    if (!listOnly && !shouldAlignAll && !shouldAlignWip) {
        targetPrIds = allArgs.filter(a => /^\d+$/.test(a));
        if (targetPrIds.length === 0) {
            fail(`Invalid PR IDs. Expected numeric PR IDs, comma-separated list, "all", or "wip".`);
        }
    }

    let prs = [];
    if (listOnly) {
        info(`Fetching open PRs for ${owner}/${repo}...`);
        prs = await fetchAllPages(`${baseUrl}/repos/${owner}/${repo}/pulls?state=open`);
    }

    if (listOnly) {
        if (prs.length === 0) {
            console.log("✅ No open pull requests found.");
            process.exit(0);
        }

        prs.sort((a, b) => (a.user?.login || "").localeCompare(b.user?.login || ""));

        console.log(`  found ${prs.length} PRs, fetching details...`);

        const t0 = performance.now();
        const prDetails = await Promise.all(prs.map(pr => fetchPrDetails(pr.number)));
        const t1 = performance.now();
        console.log(`  fetched all PR details in ${(t1 - t0).toFixed(0)}ms`);

        const prDetailsMap = new Map();
        for (const [idx, pr] of prs.entries()) {
            prDetailsMap.set(pr.number, prDetails[idx]);
        }

        console.log(`📊 Open PRs for ${owner}/${repo}:\n`);
        const behindPrs = [];
        const unknownPrs = [];
        let lastAuthor
        prs.forEach(pr => {
            const details = prDetailsMap.get(pr.number);
            const classification = classifyPr(details);
            const hasConflict = classification.kind === "blocked";
            const isBehind = classification.kind === "behind";
            if (isBehind) behindPrs.push(pr.number);
            if (classification.kind === "unknown") unknownPrs.push(`${pr.number} (${classification.reason})`);
            const icon = classification.kind === "blocked" ? "❌"
                : classification.kind === "unknown" ? "❔"
                : isBehind ? "📉" : "✅";
            const reasonSuffix = classification.kind === "unknown" ? ` | ${classification.reason}` : "";
            const author = details.user ? details.user.login : "unknown";
            const updated = details.updated_at ? new Date(details.updated_at).toLocaleString() : "";
            const created = details.created_at ? new Date(details.created_at).toLocaleDateString() : "";
            const ageMonths = details.created_at
                ? Math.round((Date.now() - new Date(details.created_at).getTime()) / (1000 * 60 * 60 * 24 * 30.44))
                : 0;

            if(lastAuthor != author) console.log('\n'+author+':')
            console.log(`  ${icon} ${(pr.number+'').padStart(5,' ')} | ${updated} | ${created} | ${(ageMonths+'').padStart(2,' ')}m | ${pr.title}${reasonSuffix}`);
            lastAuthor = author
        });
        if (behindPrs.length > 0) {
            console.log(`\nBehind PRs: ${behindPrs.join(",")}`);
        }
        if (unknownPrs.length > 0) {
            console.log(`\nUnknown state PRs: ${unknownPrs.join(", ")}`);
        }
        process.exit(0);
    }

    let prsToProcess = [];
    if (shouldAlignAll || shouldAlignWip) {
        info(`Fetching open PRs for ${owner}/${repo}...`);
        prs = await fetchAllPages(`${baseUrl}/repos/${owner}/${repo}/pulls?state=open`);
        if (prs.length === 0) {
            console.log("✅ No open pull requests found.");
            process.exit(0);
        }
        
        if (shouldAlignWip) {
            // For wip mode, we need to fetch details to check mergeable status
            info(`Checking ${prs.length} PRs for WIP status...`);
            const details = await Promise.all(prs.map(pr => fetchPrDetails(pr.number)));
            prsToProcess = [];
            for (let i = 0; i < prs.length; i++) {
                const pr = prs[i];
                const detail = details[i];
                // WIP PRs have mergeable === false
                if (detail.mergeable === false) {
                    prsToProcess.push(pr);
                }
            }
            console.log(`📋 Found ${prsToProcess.length} WIP PR(s) out of ${prs.length} open PR(s)`);
        } else {
            prsToProcess = prs;
        }
        prsToProcess.sort((a, b) => (a.user?.login || "").localeCompare(b.user?.login || ""));
    } else {
        for (const prId of targetPrIds) {
            const details = await fetchPrDetails(parseInt(prId, 10));
            if (details.state !== "open") {
                console.error(`⚠️  PR #${prId} is not open (state: ${details.state}). Skipping.`);
                continue;
            }
            prsToProcess.push({ number: details.number, title: details.title, head: { ref: details.head.ref }, base: { ref: details.base.ref } });
        }
        if (prsToProcess.length === 0) {
            fail("No open PRs to process.");
        }
    }

    const prDetails = await Promise.all(prsToProcess.map(pr => fetchPrDetails(pr.number)));
    const prDetailsMap = new Map();
    for (const [idx, pr] of prsToProcess.entries()) {
        prDetailsMap.set(pr.number, prDetails[idx]);
    }

    let alignedCount = 0;
    const notReadyPrs = [];
    const mergeFailedPrs = [];
    const alignedPrs = [];

    for (const pr of prsToProcess) {
        const details = prDetailsMap.get(pr.number);
        const classification = classifyPr(details);

        // In wip mode, blocked PRs (mergeable=false, typically WIP) are exactly
        // what we want to attempt alignment on, so only skip them in other modes.
        if (!shouldAlignWip && classification.kind === "blocked") {
            console.log(`🚫 Skipping PR #${pr.number} (state: blocked): ${pr.title}`);
            notReadyPrs.push({ number: pr.number, reason: "blocked", title: pr.title });
            continue;
        }

        if (classification.kind === "unknown") {
            console.error(`⚠️  PR #${pr.number}: cannot determine alignment state (${classification.reason}) — skipping: ${pr.title}`);
            notReadyPrs.push({ number: pr.number, reason: `unknown:${classification.reason}`, title: pr.title });
            continue;
        }

        if (classification.kind === "clean") {
            if (shouldAlignAll || shouldAlignWip) {
                continue;
            }
            console.log(`✅ PR #${pr.number} is already up to date with ${classification.baseRef}. Nothing to do.`);
            continue;
        }

        // For wip mode, skip the isMergeable check since we want to try WIP PRs anyway
        if (!shouldAlignWip && !isMergeable(details)) {
            console.log(`🚫 Skipping PR #${pr.number} (state: not mergeable per API): ${pr.title}`);
            notReadyPrs.push({ number: pr.number, reason: "not-mergeable", title: pr.title });
            continue;
        }

        console.log(`🔄 Aligning PR #${pr.number}: "${pr.title}"...`);
        const success = await alignPr(pr.number);
        if (success) {
            ok(`PR #${pr.number} successfully aligned with base and pushed!`);
            alignedCount++;
            alignedPrs.push({ number: pr.number, title: pr.title });
        } else {
            mergeFailedPrs.push({ number: pr.number, title: pr.title });
        }
    }

    console.log(`\n🏁 Done! Successfully aligned ${alignedCount} PR(s).`);

    if (shouldAlignWip && alignedPrs.length > 0) {
        console.log("\n✅ WIP PRs successfully aligned (no conflicts):");
        for (const entry of alignedPrs) {
            console.log(`  #${entry.number} ${entry.title}`);
        }
    }

    if (notReadyPrs.length > 0) {
        console.log("\n📋 Not ready / skipped:");
        for (const entry of notReadyPrs) {
            console.log(`  #${entry.number} [${entry.reason}] ${entry.title}`);
        }
    }
    if (mergeFailedPrs.length > 0) {
        console.log("\n❌ Merge attempted but failed:");
        for (const entry of mergeFailedPrs) {
            console.log(`  #${entry.number} ${entry.title}`);
        }
    }
}

main().catch(err => {
    console.error("❌ Error running script:", err.message);
    process.exit(1);
});

















