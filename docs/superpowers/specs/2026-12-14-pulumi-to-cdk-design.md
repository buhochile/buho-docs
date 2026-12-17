# Pulumi to AWS CDK: buho-docs (Docmost)

Date: 2026-12-14
Status: approved by Dan on 2026-12-14

## Why

buho-docs runs in the company AWS account (844907194222, us-east-1) from a
Pulumi stack held on a team member's personal Pulumi Cloud account
(`elevyg/deploy-buho-docs/prod`). Nobody else can change the infrastructure.
The team is moving every Pulumi stack to AWS CDK so that infrastructure is
owned through the AWS account and follows each person's AWS permissions.

## Programme context

buho-mcp-ops and buho-analytics are migrated, strix was shut down, buho-kart
is cut over and soaking. buho-docs is next, then distribuho and
buho-catalog-manager. The approach for the whole programme, chosen by Dan on
2026-12-01: rebuild alongside the old stack, cut over by DNS in a short
window, then remove the old stack.

The reference implementation is **buho-analytics**, the first repo with a
database, in the sibling checkout `../buho-analytics` on its default branch:
`infra/` (`lib/database.ts`, `lib/deploy-role.ts`, `scripts/snapshot*.ts`,
`scripts/pre-deploy-snapshot.ts`, tests), `.github/workflows/deploy.yml`,
`docs/CDK_DEPLOYMENT.md`, and its design
`docs/superpowers/specs/2026-12-04-pulumi-to-cdk-design.md`. Copy its
structure unless this document says otherwise.

Dan's Pulumi Cloud access ends about 2026-12-23. If the old stack cannot be
removed with Pulumi by then, it is removed by hand from the list in this
document.

## What is live today

Pulumi stack `elevyg/deploy-buho-docs/prod`, 71 resources, created November
2024, last changed 2025-07-24. Code in `deployment/`. The app is a fork of
Docmost 0.4.1.

- **App.** One Fargate task (256 CPU / 512 MB, port 3000, container
  `docs-app-prod`) in cluster `buho-docs-prod-cluster-436cacb`, service
  `buho-docs-prod-service-cb67a80`. The image is built from the repo's
  `Dockerfile` during `pulumi up`. There is no CI. `https://docs.buhochile.com/api/health`
  returns 200.
- **Network.** Its own VPC `vpc-0f2a01c298b6b1ce8` (`20.0.0.0/16`, three
  public and three private subnets, one NAT gateway). The task runs in the
  public subnets with a public IP. Port 3000 is open to the internet on the
  app security group. Nothing else lives in this VPC any more (checked
  2026-12-14: only the load balancer, the task, the database, Redis and the
  NAT gateway have network interfaces there).
- **Database.** RDS Postgres 16.13, `buho-docs-postgres-prod9576f2b`,
  `db.t3.micro`, 20 GB gp2, private. Database and user `docmost`.
  **Unencrypted, backup retention 0 days, no deletion protection**, and
  Pulumi is set to skip the final snapshot. Parameter group sets
  `log_statement=all` and `rds.force_ssl=0`.
- **Redis.** ElastiCache `redis-buho-docs`, Redis 7.1, one `cache.t3.micro`
  node, no encryption, no snapshots. The app uses it for its job queue and
  for websocket fan-out. Nothing in it has to survive.
- **Files.** S3 bucket `buho-docs-prod-s3`: 39 objects, 4.2 MB. Public access
  blocked, default encryption, versioning off. The app reaches it with a
  static access key for IAM user `buho-docs-prod-s3-user` (key created
  2024-11-06, never rotated).
- **Load balancer.** ALB `buho-docs-lb-e93c949`, 80 and 443, target group
  health check `/api/health`. Certificate
  `77bb4cc2-0c54-4e30-a74b-ff9f10130ac5` for `docs.buhochile.com`.
- **DNS** (zone `Z09570143ACTNAATPDJLS`). A `docs.buhochile.com`; CNAME
  `_049f4a6d6e04525783b24675d8ba4029.docs.buhochile.com` (certificate
  validation; the Pulumi code does not declare it).
- **Environment.** 22 variables, **all plain text in the task definition**,
  four of them secrets: `DATABASE_URL` (contains the database password),
  `APP_SECRET`, `SMTP_PASSWORD`, `AWS_S3_SECRET_ACCESS_KEY`. Do not print the
  task definition's environment. The other 18: `REDIS_URL`, `APP_URL`,
  `PORT`, `JWT_TOKEN_EXPIRES_IN`, `STORAGE_DRIVER`, `FILE_UPLOAD_SIZE_LIMIT`,
  `MAIL_DRIVER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_SECURE`,
  `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME`, `AWS_S3_ACCESS_KEY_ID`,
  `AWS_S3_REGION`, `AWS_S3_BUCKET`, `AWS_S3_ENDPOINT`,
  `AWS_S3_FORCE_PATH_STYLE`. Their values are in `deployment/index.ts`.
- **Side effects.** The app sends email only when a user acts (invitations,
  password resets). It has no scheduler, so a second copy running beside the
  first sends nothing on its own. (Checked in the code, 2026-12-14.)
- **What the app does with its settings** (checked in the code, 2026-12-14):
  - It runs its database migrations on every start. None are pending while
    the version stays the same.
  - It connects to Postgres without TLS, so `rds.force_ssl=0` is required.
  - Login sessions are tokens signed with `APP_SECRET`; none are stored in
    Redis.
  - Attachments are stored in the database as object keys, with no bucket
    name.
  - `APP_URL` is used only for the links in invitation and password-reset
    emails. The live value has no `https://`, so those links are probably
    broken today. The browser side takes its address from the page it is on,
    and the app ignores the hostname it is served under (`CLOUD` is unset).
  - Live editing keeps each open document in the memory of one process. Two
    tasks running at once can each hold the same page, and the later save
    wins.
- **CDK bootstrap.** `CDKToolkit` version 34, qualifier `hnb659fds`. The
  GitHub OIDC provider exists in the account.

## Goals

- buho-docs runs from a CloudFormation stack that any team member with the
  right AWS permissions can deploy from this repo.
- `https://docs.buhochile.com` keeps working with the same pages, files,
  users and sessions.
- The database is encrypted, backed up daily and protected from deletion.
- No secret is plain text in a task definition, and the app has no static
  AWS access key.
- A merge to `main` deploys through GitHub Actions.
- The dedicated VPC and its NAT gateway are gone.
- The repo has no Pulumi code left once the old stack is gone.

## Non-goals

- Changing app code or the Dockerfile.
- Bringing the fork up to date with upstream Docmost. See step 9.
- High availability (a second task, Multi-AZ database, Redis replica).
- Changing how mail is sent.

## Anti-goals

- A secret value printed to a terminal, written to a file in the repo, or
  placed in a CloudFormation template or parameter.
- Losing pages or files at cutover: the old app must be stopped before the
  final snapshot and the final file copy.
- A later deploy silently replacing the database (see "The snapshot pin").
- Removing the old stack in a way that deletes the live DNS record, the
  certificate validation record, or the old database before a final snapshot
  of it exists.
- Any step that cannot be rolled back by pointing DNS at the old load
  balancer and restarting the old service, until the old stack is
  deliberately removed.

## Approaches

**Migration.** Rebuild alongside and cut over, as decided for the programme.

**Database.** Snapshot, encrypted copy, restore into a new instance owned by
the stack, exactly as in buho-analytics. Dump-and-restore and keeping the old
instance were considered and rejected there for the same reasons that apply
here: the old database is private, unencrypted and in the VPC being removed.

**Files.** My call:

1. **New bucket owned by the stack, copy the 39 objects** (chosen). The copy
   is 4 MB and takes seconds. The old bucket stays intact for rollback, and
   the new one gets versioning.
2. Keep `buho-docs-prod-s3` and refer to it by name. No copy, but the bucket
   stays outside CloudFormation and the old and new apps would write to the
   same place during the rehearsal.

**S3 access.** My call:

1. **The task role** (chosen). The app's storage code already falls back to
   the default AWS credentials when no access key is set
   (`apps/server/src/integrations/storage/providers/storage.provider.ts`), so
   no code changes. Two secrets and the IAM user disappear.
2. Keep the IAM user and its access key, moved to SSM.

**Deploys.** GitHub Actions runs `cdk deploy` on merge to `main`, the
programme's pattern (Dan's choice for buho-kart on 2026-12-14, already used
in buho-mcp-ops and buho-analytics).

## Design

### Layout and conventions

As in buho-analytics: CDK app in TypeScript in `infra/` with its own
`package.json` (npm; the app keeps pnpm); stack `buho-docs-prod` with account
and region explicit, termination protection, and tags `Project=buho-docs`,
`Environment=prod`, `ManagedBy=CDK`; typed, committed `infra/lib/config.ts`;
`cdk synth` without AWS credentials; Jest tests on the synthesized template;
deploy guide at `docs/CDK_DEPLOYMENT.md`. It replaces `deployment/`.

### Where it runs

The account's default VPC (`vpc-0cabc803a736d3f97`). The task runs in its
public subnets with a public IP. The database and Redis go in the same
subnets with no public access, reachable only from the app's security group.
No NAT gateway and no new subnets.

### The stack `buho-docs-prod`

- **Database.** Postgres 16 (the exact minor version is read from the
  snapshot, not from the Pulumi code, which still says 16.1), `db.t3.micro`,
  20 GB gp3, created from the encrypted snapshot copy. Encrypted, 7 days of automated backups, deletion
  protection, retain on delete, minor version upgrades on, not public.
  Parameter group with `rds.force_ssl=0` (the app connects without TLS
  today; changing that is not part of this move). `log_statement=all` is
  dropped. (My call: it writes every statement, with its data, to the
  database log.)
- **Password.** CDK generates a new password into Secrets Manager and sets it
  on the restored instance, as in buho-analytics. The password is generated
  without punctuation so it is safe inside a URL.
- **`DATABASE_URL`.** The app only accepts a full connection URL. The task
  receives the host, user, password and database name as separate values
  (the password from the secret), and the container command builds
  `DATABASE_URL` from them before starting the app (`pnpm start`, as in the
  Dockerfile). The command is set in the task definition; the Dockerfile and
  the app are unchanged. No person or script handles the password. The image
  has no entrypoint, so the command replaces `CMD` and must end in `exec pnpm
  start`. The app expands `$` inside environment values, which is one more
  reason the password has no punctuation.
- **Redis.** One `cache.t3.micro` node, Redis 7.1, in the default VPC,
  reachable only from the app's security group. No data is copied.
- **Bucket.** New private bucket, public access blocked, encrypted,
  versioning on, retain on delete. The task role may list it and read, write
  and delete its objects, and nothing else in S3.
- **Secrets.** `APP_SECRET` and `SMTP_PASSWORD` as SSM SecureString
  parameters `/buho-docs/prod/<NAME>`, injected at task start. A script in
  `infra/scripts/` copies both values from the live task definition without
  echoing them, safe to re-run, as buho-mcp-ops did. `APP_SECRET` must keep
  its value: it signs the login tokens. The execution role can read those
  two parameters and the database secret, nothing else.
- **Environment.** The same variables as today, minus `DATABASE_URL`,
  `APP_SECRET`, `SMTP_PASSWORD` (now secrets) and `AWS_S3_ACCESS_KEY_ID`,
  `AWS_S3_SECRET_ACCESS_KEY` (replaced by the task role). `REDIS_URL` and
  `AWS_S3_BUCKET` point at the new resources. `APP_URL` becomes
  `https://docs.buhochile.com`, which fixes the email links (my call), and
  keeps that value during the rehearsal too. `CLOUD` stays unset.
- **Service.** ECS cluster with Container Insights, one Fargate task,
  256 / 512, port 3000, ECS Exec on, deployment circuit breaker with
  rollback, health check grace 120 s (a start includes the migration check
  and database retries). Deploys stop the old task before starting the new
  one (minimum healthy 0 %, maximum 100 %), so two tasks never hold the same
  page; the cost is about a minute of downtime per deploy. Today the two
  overlap briefly. (My call.) Desired count is a config value. Logs with 30
  days retention.
- **Image.** Built from the repo's `Dockerfile` for `linux/amd64` at deploy
  time and pushed to the CDK asset repository. The asset excludes what the
  image does not use (`infra`, `deployment`, `docs`, `.github`, `cdk.out`),
  so infra and docs changes do not rebuild the image.
- **Load balancer.** Internet-facing ALB, 80 redirects to 443, 443 forwards
  to an IP target group (health check `/api/health`). Port 3000 reachable
  only from the ALB's security group.
- **Certificate.** One ACM certificate for `docs.buhochile.com` and a
  temporary second name, `docs-next.buhochile.com`, DNS-validated in zone
  `Z09570143ACTNAATPDJLS`, declared the way buho-analytics declared its
  two-name certificate. The validation CNAME for the main name exists and
  must survive: the stack never declares it, so it can neither fail on it nor
  delete it. Confirm the certificate is issued in the first deploy.
- **Subnets.** Selected as buho-analytics selects them in the default VPC.
- **DNS.** `docs-next.buhochile.com` points at the new ALB from the first
  deploy, for the rehearsal. The A record for `docs.buhochile.com` exists
  only when `dnsCutover` is on. No `deleteExisting`: at cutover the old
  record is deleted by hand immediately before the deploy that creates the
  new one.
- **Deploy role.** `buho-docs-github-deploy`: GitHub OIDC, this repo's `main`
  only, allowed only to assume the CDK bootstrap roles.
- **Snapshot before deploy.** Not included. buho-analytics takes a snapshot
  before each deploy because a Metabase version change migrates the
  database. Here automated daily backups with point-in-time restore cover
  ordinary deploys. Step 9 revisits this.
- **Outputs.** URL, ALB DNS name, cluster, service, log group, database
  endpoint, secret ARN, bucket name, deploy role ARN.

**Names.** The old stack holds these fixed names while it exists: bucket
`buho-docs-prod-s3`, Redis cluster `redis-buho-docs`, cache subnet group
`cache-buho-docs`. The new stack must not reuse them. Let CloudFormation
name what it can.

### The snapshot pin

As in buho-analytics. CloudFormation ties a restored instance to its
snapshot identifier; changing or removing the identifier replaces the
database. So the identifier lives in `config.ts` with a warning comment, a
unit test fails if the database loses it, deletion protection and the retain
policy are the backstop, and the guide explains how to read a `cdk diff` for
a database replacement. It changes exactly once on purpose: from the
rehearsal snapshot to the final one, at cutover. During the rehearsal phase
the instance is disposable (no protection, no retain); the cutover deploy
makes it final.

### Migration steps

Steps 0 to 3, 6 and 8 change production. Each needs Dan's explicit go-ahead
at the time. Until step 7, deploys run from a laptop on the migration branch.

0. **Safety snapshot now.** A manual snapshot of the old database. It is the
   first backup this database has ever had. Optional alongside it, by Dan:
   `pulumi stack export` to a file outside any git repo.
1. **Rehearsal.**
   - Run the secrets copy script.
   - Run the snapshot script (snapshot the old database, encrypted copy,
     print the copy's identifier), put the identifier in the config, and
     deploy with `dnsCutover` off and desired count 1.
   - Copy the files: `aws s3 sync` from the old bucket to the new one.
   - Check in a browser at `https://docs-next.buhochile.com`: sign in with an
     existing account, open several pages, open a page with an image or
     attachment, edit a page with two browser windows open to see live
     collaboration work, upload a file. Dan does the browser part.
   - Do not invite anyone or request a password reset in the rehearsal: it
     holds real users and real mail settings, so those emails would reach
     real people.
   - The old app keeps serving users throughout. Anything done in the
     rehearsal copy is thrown away.
2. **Park.** Desired count 0 and deploy.
3. **Cutover**, in the agreed window:
   1. Scale the old ECS service to 0. The app is down and its data frozen.
   2. Run the snapshot script for the final encrypted copy.
   3. Empty the new bucket's rehearsal contents and sync again from the old
      bucket, so the files match the final database exactly.
   4. Final identifier in the config, desired count 1, `dnsCutover` on.
      Review `cdk diff`: the database replaced (rehearsal copy by the final
      one), the A record added, nothing else unexpected.
   5. Save the old A record to a file outside the repo, delete it, then
      deploy.
   6. Check `https://docs.buhochile.com`: sign in, pages, an image, live
      editing, an upload, and one page known to have been edited recently.
   Expect 30 to 45 minutes of downtime, most of it the snapshot copy and the
   restore.
4. **Rollback, until step 6.** Point the A record back at the old ALB with
   one Route 53 change and scale the old service to 1. The old database and
   bucket were never modified. Never turn `dnsCutover` off to roll back; that
   deletes the record. After a rollback the record differs from the
   template, which is accepted; do not deploy until it is pointed back at
   the new ALB. Pages and files created in the new app after cutover are lost
   by a rollback, so it is a decision for the window or the same day.
5. **Soak** for two working days. The old service stays at 0; the old
   database, Redis and bucket stay up.
6. **Remove the old stack.**
   - First: a final manual snapshot of the old database (Pulumi skips it),
     kept 35 days at least, and confirm the new bucket holds every object
     the old one does.
   - Never deleted: the A record `docs.buhochile.com` (by now
     CloudFormation's, though Pulumi's state still lists a record of that
     name) and the CNAME
     `_049f4a6d6e04525783b24675d8ba4029.docs.buhochile.com`.
   - With Pulumi access: remove the A record from Pulumi's state (`pulumi
     state delete`), review `pulumi preview --destroy` to confirm no Route 53
     record is listed, then `pulumi destroy` and `pulumi stack rm`. The old
     bucket is not empty, so the destroy stops there: empty it by hand after
     the check above, then run the destroy again. Dan runs `pulumi login`
     himself.
   - Without it: delete by hand, in this order: service, cluster, load
     balancer and listeners, target groups, database (after the snapshot),
     Redis, both subnet groups, parameter group, old certificate, ECR
     repository, log group, the two task roles, IAM user with its access key
     and policy, the old bucket (emptied), security groups, NAT gateway and
     its elastic IP, subnets, route tables, internet gateway, VPC, task
     definitions (delete, not only deregister: they hold the secrets in
     plain text).
   - Either way, delete the old task definition revisions afterwards, and
     confirm both DNS records exist, the certificate is issued and the site
     works.
7. **Clean up.** Drop the `docs-next` name and record. Turn on deploy on
   merge: it runs unattended, as in the other repos, so check branch
   protection on `main` first and report to Dan (in buho-analytics and
   buho-kart it was missing; what to require is his decision). Delete
   `deployment/`.
   Update the README. Merge the migration branch.
8. **Rotate what was exposed.** The database password is already new. The
   SMTP password and `APP_SECRET` sat in plain text in the old task
   definition. Dan decides whether to rotate the SMTP password (a Google app
   password; he replaces the SSM value and the service restarts). Rotating
   `APP_SECRET` signs everyone out, so that is his call too.
9. **Update the libraries**, once the above is done. Two separate changes:
   - The `infra/` npm dependencies, with tests passing and a `cdk diff`
     showing no resource changes.
   - The app. It is a fork of Docmost and upstream has moved far ahead.
     Catching up is its own project with its own design; this document only
     records that it is next, and what was found on 2026-12-14 (read-only
     comparison with `https://github.com/docmost/docmost.git`, which the
     local checkout has as the remote `upstream`):
     - Fork point: upstream commit `978fadd6` of 2024-10-26, version 0.4.1.
       Upstream is at 0.98.1, 1,067 commits ahead. The fork has 20 commits
       of its own.
     - Most of the fork's commits are `deployment/`, which step 7 deletes.
       Its changes to the app are six client files (app name, some Spanish
       text): `apps/client/index.html`, `app-header.tsx`, `home-tabs.tsx`,
       `space-grid.tsx`, `space-home-tabs.tsx` and
       `apps/client/src/lib/config.ts`. Besides those: small edits to
       `Dockerfile`, `docker-compose.yml`, `package.json`,
       `pnpm-workspace.yaml`, the lockfile, `README.md`, and a new `.nvmrc`.
     - Suggested route (my call, for that design to confirm): start from the
       upstream release and re-apply the fork's few edits on top, rather
       than merging 1,067 commits into the old code. `infra/` exists only in
       the fork, so it should not conflict.
     - Database: the fork has 14 migrations, upstream 70. The app migrates
       on every start, so the first start of the new version applies 56
       migrations to production data, and they cannot be undone. So:
       rehearse on a database restored from a snapshot, and add a
       snapshot-before-deploy step like the one buho-analytics has.
       Rollback is a restore from that snapshot.
     - Not checked: whether a jump of this size migrates cleanly; new or
       changed required environment variables; whether 512 MB is still
       enough; the Node version the newer Dockerfile needs; and upstream's
       git submodule (`.gitmodules`), including what it contains and under
       what licence.

### Differences from today (my calls)

- Default VPC instead of a dedicated one; the NAT gateway goes.
- Database encrypted, backed up, protected; new password; `log_statement=all`
  dropped.
- Secrets out of the task definition; S3 through the task role; the IAM user
  and its key are not recreated.
- New bucket with versioning.
- Port 3000 only from the load balancer.
- `APP_URL` gets its `https://`.
- Deploys stop the old task first, instead of overlapping.
- Deploys from GitHub Actions; the image goes to the CDK asset repository.

### Testing

- Jest on the synthesized template: database encrypted, backed up, not
  public, snapshot identifier present; no A record for the main name without
  `dnsCutover`, one with it; no plain-text secret among the environment
  variables and no `AWS_S3_ACCESS_KEY_ID`; the three secret sources on the
  container; port 3000 ingress only from the ALB security group; 5432 and
  6379 only from the app security group; bucket private and versioned; task
  role limited to that bucket; deploy role trusts only this repo's `main`.
- A test of the command that builds `DATABASE_URL`, run in a shell with
  sample values, including that it does not print the value.
- Unit tests for the copy script and snapshot script logic with fake AWS
  clients, as in the reference repos.
- `cdk diff` reviewed before every deploy.
- The browser checks in steps 1 and 3.

## Left to the builder

- Exact constructs and file layout inside `infra/`, taken from
  buho-analytics unless there is a reason to differ.
- The new bucket's and other resources' names.
- The exact form of the container command, and whether the database values
  arrive as one JSON secret's keys or as separate entries.
- Path filters and job details of the workflow; the exact commands in the
  deploy guide.
