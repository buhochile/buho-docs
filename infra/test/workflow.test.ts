import { readFileSync } from "fs";
import { join } from "path";

// Normalised to LF: a Windows checkout (git autocrlf) has CRLF, which the multi-line patterns below would not match.
const workflow = readFileSync(join(__dirname, "..", "..", ".github", "workflows", "deploy.yml"), "utf8").replace(/\r\n/g, "\n");

describe("deploy workflow", () => {
  // Text between a "  <key>:" line at two spaces of indentation and the next such key.
  const block = (name: string, text = workflow) =>
    text.match(new RegExp(`^  ${name}:\\n((?:    .*\\n|\\s*\\n)*)`, "m"))?.[1] ?? "";
  const on = workflow.slice(workflow.indexOf("\non:"), workflow.indexOf("\njobs:"));
  const jobs = workflow.slice(workflow.indexOf("\njobs:"));
  const testJob = jobs.slice(jobs.indexOf("\n  test:"), jobs.indexOf("\n  deploy:"));
  const deployJob = jobs.slice(jobs.indexOf("\n  deploy:"));
  // The trigger lines only, without the comments that explain them.
  const onWithoutComments = on
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

  it("tests every pull request into main, with no path filter so a required check always reports", () => {
    const pr = block("pull_request", onWithoutComments);
    expect(pr).toMatch(/branches:\s*\[main\]/);
    expect(pr).not.toMatch(/paths/);
  });

  it("deploys on a merge to main, except for changes that only touch docs, markdown or deployment/", () => {
    const push = block("push", onWithoutComments);
    expect(push).toMatch(/branches:\s*\[main\]/);
    expect(push).toMatch(/paths-ignore:/);
    for (const ignored of ["docs/**", "**/*.md", "deployment/**"]) expect(push).toContain(`"${ignored}"`);
    // An allow-list would skip a change to app code that the image is built from.
    expect(push).not.toMatch(/^\s+paths:/m);
    expect(onWithoutComments).toMatch(/^\s*workflow_dispatch:/m);
  });

  it("steps aside when a newer commit on main changes deployable files, so an older push cannot deploy last", () => {
    const freshAt = deployJob.indexOf("id: fresh");
    expect(freshAt).toBeGreaterThan(-1);
    // Full history, so the commit can be compared with the tip of main.
    expect(deployJob).toMatch(/fetch-depth:\s*0/);
    const fresh = deployJob.slice(freshAt, deployJob.indexOf("- uses: actions/setup-node", freshAt));
    expect(fresh).toContain('[ "$GITHUB_EVENT_NAME" = "push" ]');
    expect(fresh).toContain('git diff --name-only "$GITHUB_SHA" origin/main');
    // The same set the push trigger ignores: a later docs-only push must not hide an undeployed app change.
    for (const ignored of ["docs/**", "deployment/**", "**/*.md"]) expect(fresh).toContain(`':(exclude,glob)${ignored}'`);
    // Everything after it is gated, and the deploy comes after the check.
    const after = deployJob.slice(deployJob.indexOf("- uses: actions/setup-node"));
    const gated = (after.match(/if: steps\.fresh\.outputs\.skip != 'true'/g) ?? []).length;
    expect(gated).toBe(6); // setup-node, placeholder guard, AWS sign-in, wait for the stack, snapshot, deploy
  });

  it("snapshots the database before the deploy, fails closed, and keeps only the newest ten", () => {
    const snapAt = deployJob.indexOf("- name: Snapshot the database before deploying");
    const deployAt = deployJob.indexOf("- name: Deploy");
    expect(snapAt).toBeGreaterThan(-1);
    // After the AWS sign-in and the wait for the stack, before the deploy.
    expect(snapAt).toBeGreaterThan(deployJob.indexOf("configure-aws-credentials"));
    expect(snapAt).toBeGreaterThan(deployJob.indexOf("- name: Wait for any stack operation"));
    expect(snapAt).toBeLessThan(deployAt);
    const snap = deployJob.slice(snapAt, deployAt);
    expect(snap).toContain("aws rds create-db-snapshot");
    expect(snap).toContain("aws rds wait db-snapshot-available");
    expect(snap).toContain("buho-docs-predeploy-");
    // The instance is read from the stack, and anything but "stack does not exist" stops the deploy.
    expect(snap).toContain("OutputKey=='DatabaseEndpoint'");
    expect(snap).toContain('"does not exist"');
    expect(snap).toContain("exit 1");
    // Pruning keeps ten and only ever names snapshots with the pre-deploy prefix.
    expect(snap).toContain("head -n -10");
    // JSON, not text: text output runs the query once per page of results, so the sort would not cover them all.
    expect(snap).toContain("--output json | jq -r '.[]' | head -n -10");
    const listing = snap.slice(snap.indexOf("aws rds describe-db-snapshots"), snap.indexOf("for s in"));
    expect(listing).not.toContain("--output text");
    expect(snap).toContain('grep -vxF -e "$snap" -e "$keep"');
    // The snapshot the config restores from (what a rollback points at) is never pruned either.
    expect(snap).toContain("infra/lib/config.ts");
    expect(snap).toContain("snapshotIdentifier");
    expect(snap).toContain("starts_with(DBSnapshotIdentifier, 'buho-docs-predeploy-')");
  });

  it("never deploys from a pull request, and keeps the deploy queue off the pull request runs", () => {
    expect(deployJob).toMatch(/^\s+if:\s*github\.event_name != 'pull_request'/m);
    expect(deployJob).toMatch(/concurrency:\s*\n\s+group: deploy-prod\s*\n\s+cancel-in-progress: false/);
    // A workflow-level concurrency group would let a pull request's test run replace a queued deploy.
    expect(workflow.slice(0, workflow.indexOf("\njobs:"))).not.toMatch(/^concurrency:/m);
  });

  it("gives the pull request test job read-only access and no AWS sign-in (the repository is public)", () => {
    expect(testJob).not.toContain("id-token");
    expect(testJob).not.toContain("configure-aws-credentials");
    expect(workflow).toMatch(/^permissions:\n  contents: read/m);
  });

  it("signs in as the deploy role without stored keys", () => {
    expect(workflow).toContain("role-to-assume: arn:aws:iam::844907194222:role/buho-docs-github-deploy");
    expect(workflow).toContain("id-token: write");
    expect(workflow).not.toMatch(/AWS_SECRET_ACCESS_KEY:\s*\$\{\{\s*secrets/);
  });

  it("refuses to deploy while the snapshot identifier is still the placeholder", () => {
    expect(workflow).toContain("snapshotIdentifier:[[:space:]]*SNAPSHOT_PLACEHOLDER");
    expect(workflow).toContain("infra/lib/config.ts");
  });

  it("waits for a stack operation still in progress, then deploys without asking", () => {
    expect(deployJob).toContain("--stack-name buho-docs-prod");
    const waitAt = deployJob.indexOf("describe-stacks");
    const deployAt = deployJob.indexOf("--require-approval never");
    expect(waitAt).toBeGreaterThan(-1);
    expect(deployAt).toBeGreaterThan(waitAt);
  });

  it("type-checks and tests the infra app before anything else", () => {
    expect(testJob).toContain("npm ci");
    expect(testJob).toContain("npx tsc --noEmit");
    expect(testJob).toContain("npm test");
    expect(deployJob).toMatch(/needs:\s*test/);
  });

  it("runs every job on one Node version, and types it with the same major", () => {
    const versions = [...workflow.matchAll(/^\s*node-version:\s*(\S+)/gm)].map((m) => m[1]);
    expect(versions).toHaveLength(2);
    expect(new Set(versions).size).toBe(1);
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8"));
    expect(pkg.devDependencies["@types/node"]).toMatch(new RegExp(`^\\^${versions[0]}\\.`));
  });

  it("pins every action to a commit SHA", () => {
    const uses = workflow.split("\n").filter((l) => /^\s*-?\s*uses:/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) expect(line).toMatch(/uses:\s*\S+@[0-9a-f]{40}\b/);
  });
});
