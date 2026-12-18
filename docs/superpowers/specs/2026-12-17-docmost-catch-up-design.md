# Catching up with upstream Docmost: buho-docs

Date: 2026-12-17
Status: **licence decision taken by Dan on 2026-12-17: option A (latest release, `ee` directories kept, no
subscription).** Nothing has been rehearsed or deployed yet.
Follows step 9 of `2026-12-14-pulumi-to-cdk-design.md` (its first half, the `infra/` npm dependencies, is
PR 10).

All facts below come from a read-only comparison of this repository with `https://github.com/docmost/docmost.git`
(remote `upstream`, fetched 2026-12-17), unless a line says it was not checked.

## The decision that came first: a licence

> **Decided 2026-12-17 (Dan): option A.** The risk that remains is his: the licence text reads as requiring a
> subscription for production use of the `ee` files, and Docmost's public pages do not say whether merely
> bundling them, unused, in a community build is allowed (the pricing page calls Community "free and
> open-source"). The server half of `ee` is a private repository, so those features cannot run in this build. Asking
> Docmost in writing was suggested and is still open.

Since upstream v0.9.0 the repository contains directories under a separate **Docmost Enterprise Edition
licence**, not the AGPL that covers the rest:

- `apps/client/src/ee` (655 files in v0.98.1), `packages/ee`, and `apps/server/src/ee`, which is a git
  submodule of `https://github.com/docmost/ee`. That repository is **private** (`git ls-remote` answers
  "Repository not found"), so a build from this repo has an empty `apps/server/src/ee`; the server code
  loads it only if it exists (`app.module.ts` does `require('./ee/ee.module')` in a guard).
- The licence text (`apps/client/src/ee/LICENSE`) says the software "may only be used in production" under the
  Docmost Subscription Terms with "a valid Docmost Enterprise Edition subscription for the correct number of
  user seats", and forbids copying or distributing it, except for development and testing. The upstream
  README says the same for the three directories.
- The fork today has none of this: v0.4.1 and every release up to **v0.8.4 (2025-02-27)** have no `ee`
  directory at all.

So taking a recent release puts 655+ files under that licence into this repository and into the production
image. I cannot judge what that means for a company deploying the open-source edition; **that is Dan's call,
and probably one for whoever handles the company's licences.** The options:

| Option | What it means | Cost |
| --- | --- | --- |
| A. Latest release, keep `ee` in | Same files as upstream's published image | Needs a licence decision |
| B. Latest release, strip the three `ee` directories | AGPL core only | Unknown: the client may not build without them. Not tried. Every upstream update needs the strip redone |
| C. Stop at v0.8.4 | Last release without any `ee` code; 1 more migration than today (15 vs 14) | About 22 months behind: no fixes or features since Feb 2025 |
| D. Stay on 0.4.1 | Nothing changes | Falls further behind; the same exposure as today |

Recommendation at the time: decide A, B, C or D before anything else. C is the cheapest safe step if the licence
question cannot be answered soon: it avoids the licence problem, but it only moves the fork from v0.4.1
(2024-10-11) to v0.8.4 (2025-02-27), about four and a half months of upstream work, and leaves it about 22
months behind today. It is a dead end, not a catch-up.

## What was found

- **Fork point:** upstream `978fadd6` (2024-10-26), five commits after the v0.4.1 tag (2024-10-11). Upstream v0.98.1 is **1,072 commits ahead**
  (the number in the 2026-12-14 note was 1,067; upstream moved).
- **The fork's own changes to the app are tiny:** 24 changed lines across six client files (app name, some
  Spanish text): `apps/client/index.html`, `app-header.tsx`, `home-tabs.tsx`, `space-grid.tsx`,
  `space-home-tabs.tsx`, `apps/client/src/lib/config.ts`. All six still exist upstream, but each has had 3 to 17
  upstream commits since, so expect small conflicts. Besides those: three Dockerfile edits (the image label,
  `NX_DAEMON=false`, `pnpm editor-ext:build` before the full build), `docker-compose.yml`, `package.json`,
  `pnpm-workspace.yaml`, `.nvmrc`, and `infra/`, which exists only in the fork.
- **Suggested route (unchanged from 2026-12-14):** start from the chosen upstream release and re-apply the
  fork's edits on top, rather than merging 1,000 commits into old code. `infra/` and `docs/` do not exist
  upstream and cannot conflict.
- **Database:** 14 migrations today; v0.98.1 has 68. The app migrates on every start, so the first start of
  the new version applies about 54 migrations to production data, and they cannot be undone. The migrations
  create two PostgreSQL extensions, `unaccent` (first in v0.22.0) and `pg_trgm`, that today's database has never
  had. Both are standard extensions that RDS PostgreSQL 16 supports (I did not try creating them on this
  instance, and whether the app's database user is allowed to is **not checked**). Whether the whole jump
  applies cleanly to this data is also **not checked**; only a rehearsal shows that.
- **Runtime:**
  - Upstream's Dockerfile is on `node:26-slim` and `pnpm 12.21.0`. The fork's is on `node:21-alpine`. The
    build runs on the GitHub runner (CDK builds the image there), so a newer Node needs no change to AWS, but
    the image changes from Alpine to Debian slim, and the `docker-compose.yml` upstream now suggests
    PostgreSQL 18 and Redis 8. **Production is PostgreSQL 16 and Redis 7.1, and whether 0.98.x accepts
    them is not checked** (I searched the migrations only for extensions, not for PostgreSQL 17 or 18
    features).
  - **Redis eviction policy:** upstream's compose starts Redis with `--maxmemory-policy noeviction`. The
    stack's ElastiCache uses the default parameter group (no custom one in `infra/lib`), whose default policy
    is `volatile-lru`. The job queue (BullMQ) library asks for `noeviction`. That would be a small stack
    change (a custom parameter group for the cache). Not checked whether it
    matters for this small workload, but it is cheap to do.
  - **Memory:** the task has 512 MB. Whether v0.98.x runs in that (it has far more features than 0.4.1) is **not checked**; the rehearsal measures it. The task size is one line in `infra/lib/config.ts`.
- **Environment variables:** the server reads many new variables (AI, Azure storage, Gotenberg, Stripe,
  ClickHouse, search driver and so on). I found nothing the open-source server **requires** that the stack
  does not already set (the validation file only names the AI keys, and only for AI use), but the list was
  read from the code, not run. The rehearsal shows it.
- **Patches:** upstream applies five pnpm patches (`patches/`); the new Dockerfile copies them. Nothing for
  us to do beyond taking the upstream Dockerfile.

## Proposed route (after the licence decision)

1. **Branch from the chosen upstream tag** (`git switch -c catch-up/v0.x upstream tag`), then bring over:
   the six client edits, the three Dockerfile edits (re-check each is still needed; the Nx and `editor-ext`
   ones may be fixed upstream), `.nvmrc` if still useful, `infra/`, `docs/`, `.github/`, `deployment/` is
   already gone. Keep `README.md` and `docker-compose.yml` as upstream has them unless a fork edit still matters.
2. **Build the image locally** and in CI. Fix what breaks. No AWS yet.
3. **Rehearse on a copy of production.** This needs Dan's go-ahead because it writes to AWS: restore the
   latest snapshot to a throwaway instance (the encrypted final copy, as in the cutover rehearsal), run the
   new image against it with a separate task or a temporary second stack, watch the 54 migrations apply,
   click through the app (sign in, open and edit pages, attachments, search, live editing), watch memory. Then
   delete the rehearsal resources.
4. **Add a snapshot-before-deploy step** to `.github/workflows/deploy.yml`: a manual RDS snapshot with a
   fixed naming scheme before `cdk deploy`, so a failed catch-up can be undone by a restore. Without it, rollback
   of the migrations means restoring from the nightly backup and losing the day's edits. **Order matters:** the
   step runs before `cdk deploy`, but the deploy role only gets the permission (`rds:CreateDBSnapshot`,
   `rds:DescribeDBSnapshots` and a prefix-limited `rds:DeleteDBSnapshot`) from a `cdk deploy`, so the pipeline
   cannot grant it to itself in the same run. It is therefore two pull requests: PR 13 adds the permissions
   (merge it and let its deploy finish), then PR 14 adds the step. A manual `npx cdk deploy` with an
   operator's credentials would also work. (buho-analytics has a comparable step.)

   **Write boundary: decided by Dan on 2026-12-18: (a), accept the loss.** The snapshot does not stop writes: the deploy runs `cdk deploy`
   while the old task is still serving, so edits saved between the snapshot and the moment the new version
   takes over are lost if the deploy is rolled back by restoring the snapshot. Either (a) **accept that loss**
   and record it: the window is the snapshot (a few minutes) plus the deploy, on a quiet evening after an
   announcement; or (b) **stop writes first**: set `desiredCount: 0` (or announce a freeze) before the snapshot
   and keep the service stopped until the migrations have succeeded, which makes the downtime longer but the
   rollback lossless. Dan accepted (a) ("what is done is ok"): PR 14's step does (a), the default for every deploy. Choose (b) again only for a deploy that
   changes the database in ways that cannot be undone, and only by deciding so beforehand.
5. **Deploy on a quiet evening**, announced the way the cutover was. Deploy-on-merge means the merge is the
   deploy, so the catch-up PR should say so loudly, as PR 9 did. The first start migrates 54 migrations; the
   rehearsal (below) took about 3 seconds on a copy of the real data, far inside the 120 s health-check grace
   period, so raising it is not expected to be needed. (If the migration ever outlasted the grace period, ECS
   would kill the task mid-migration; the rehearsal data suggests it will not.)
6. **Rollback:** stop the service (`desiredCount: 0`), restore the pre-deploy snapshot to a new instance,
   point the config at it (changing `snapshotIdentifier` replaces the database, per the guide), redeploy the old
   image. Rehearse this once too. Edits saved after the snapshot are lost (see the write boundary in step 4).

## Not done / not checked

- Nothing was built, run or rehearsed. No AWS resource was touched for this document.
- Not checked: whether the 54-migration jump applies cleanly; PostgreSQL 16 and Redis 7.1 support in 0.98.x;
  memory at 512 MB; whether the client builds without the `ee` directories (option B); the fork's own
  behaviour changes in the six client files after rebasing (needs a look in a browser); the full list of
  breaking changes in upstream's release notes (not read: 62 tagged releases).
- The licence reading above is mine, from the licence text and README in the repository. It is not legal advice.

## What I need from Dan

1. The licence decision (A, B, C or D above).
2. If A, B or C: a go-ahead for the rehearsal (restoring a snapshot into a throwaway instance and running a
   second task against it). It costs a few hours of a `db.t3.micro` and a Fargate task.
3. Whether to start now or after the quarter's busiest weeks; the deploy is a planned outage of several
   minutes either way.

## Rehearsal result (2026-12-17, with Dan's go-ahead)

What was done: the encrypted cutover snapshot (`buho-docs-final-20261217-1533-enc`; it does not hold edits made after
the cutover) was restored to a throwaway `db.t3.micro` (same parameter group as production, private, own security
group). The new image (v0.98.1 merged into the fork, PR 12) ran as a standalone 256 CPU / 512 MB Fargate task
against it, with its own Redis container, local file storage, no mail settings and throwaway credentials. A
`psql` task counted rows before and after. Everything was deleted afterwards and the deletion was checked (database,
two security groups, log group, ECR repository, secret, IAM role, task definitions); production was untouched
(service 1 of 1, health 200). The logs and counts are in the shared notes folder, `rehearsal-098/`.

| Question | Answer |
| --- | --- |
| Do the 54 migrations apply to real data? | **Yes.** 14 to 68 applied, no error. |
| How long? | About 3 seconds (process start to "Listening"), on 0.25 vCPU and a 12 MB database. The 120 s health-check grace period is ample for this data. |
| Is data intact? | Row counts identical before and after in all ten tables checked: workspaces 1, users 11, spaces 5, pages 100, page_history 290, comments 0, attachments 39, groups 6, group_users 21, space_members 15. The database grew from 11.8 to 15.1 MB. |
| Extensions? | `pg_trgm` and `unaccent` were created by the app's own database user on RDS PostgreSQL 16.13. |
| PostgreSQL 16 and Redis 7 accepted? | Yes (the rehearsal ran on 16.13 and Redis 7.2; production's ElastiCache is 7.1, **not run**). |
| Memory at 512 MB? | App about 270 MB at start, about 222 MB steady, peak 280 MB, idle with no users; Redis 10 MB. Fits, with no load tested. |
| Starts with the new command? | Yes: `exec node dist/main` after building DATABASE_URL (the old `pnpm start` cannot work in this image). |
| Responds? | `/api/health`, `/` and `POST /api/workspace/public` all returned 200 for 8 consecutive samples. |
| Redis eviction policy? | The app logged "Eviction policy is volatile-lru. It should be noeviction" on every connection. PR 12 adds a parameter group with `noeviction` (cdk diff: in-place cache update). |

Not covered by the rehearsal, still open:

- **Signing in and using the app.** Nobody logged in, so editing, live collaboration through the load balancer,
  search, comments and permissions are untested on the new version.
- **The real `APP_SECRET`.** The rehearsal used a throwaway one (an attempt to reuse the production secrets was
  blocked, correctly). Whether the production value meets the new 32-character minimum is unchecked. Dan can check
  its length himself with `aws ssm get-parameter --name /buho-docs/prod/APP_SECRET --with-decryption` and counting
  the characters without pasting it anywhere; the app refuses to start if it is shorter.
- **S3 uploads, mail and the real ElastiCache and ALB.** The rehearsal used local storage, no mail and a Redis
  container.
- **Edits made since the cutover**, and behaviour under real load.
- Whether the 512 MB task survives a busy day; 222 MB steady idle leaves headroom but is not a load test.

Still needed before merging PR 12: a snapshot-before-deploy step in the workflow (and the deploy role's permission
for it), a quiet evening, and an announcement. Expect a task restart of one to two minutes, as in every deploy.
