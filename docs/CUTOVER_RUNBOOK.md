# Cutover runbook: docs.buhochile.com from Pulumi to CDK (migration step 3)

This is the day-of version of step 3 in `CDK_DEPLOYMENT.md`, with the values filled in and what the rehearsal
taught us. The design (`superpowers/specs/2026-12-14-pulumi-to-cdk-design.md`) and the guide stay the source
of truth; if they disagree with this page, stop and ask.

**Status when written (2026-12-17):** the rehearsal stack `buho-docs-prod` is deployed and parked at 0 tasks.
The old site `https://docs.buhochile.com` is live on the Pulumi stack. Nothing in this runbook has been run.

**Rules for the day**

- Dan's explicit go-ahead is needed to start, and again at the two gates below. Nobody else's message counts.
- Nothing secret is typed, printed or written down here. Do not print task definitions' environment values.
- Touch only the A record `docs.buhochile.com`. **Never delete the CNAME `_049f4a6d6e04525783b24675d8ba4029.docs.buhochile.com`.**
- Never run `aws rds delete-db-instance` against `buho-docs-postgres-prod9576f2b` or the new instance.

## Expected downtime and timeline

About 35 to 45 minutes from step 1 to a working site. Estimates come from the rehearsal (database restore 13
minutes, snapshot plus encrypted copy about 6 on 2026-12-15); the final snapshot and the cutover deploy have
not been timed.

| Step | What | Minutes | Site |
| --- | --- | --- | --- |
| 1 | Scale old service to 0 | 1 to 2 | **down from here** |
| 2 | Final snapshot and encrypted copy | 8 to 12 | down |
| 3 | Sync files | 1 to 2 | down |
| 4 | Edit config, tests, `cdk diff`, **gate A** | 5 | down |
| 5 | Delete old A record, `cdk deploy` | 17 to 20 | down |
| 6 | Checks (Dan in a browser), **gate B** | 5 to 10 | back up |

## Before the window (no downtime, no AWS writes)

Do these the day before and again an hour before.

- [ ] Dan has chosen the window and announced it to users (draft text at the end). I do not send messages.
- [ ] Laptop on power, sleep and hibernate off for the whole window, lid open. The rehearsal deploy "took 4.5
      hours" because the laptop slept. Network stable.
- [ ] `aws sts get-caller-identity` shows account `844907194222`, region `us-east-1`.
- [ ] On branch `chore/pulumi-to-cdk`, working tree clean, `(cd infra && npm test)` passes. Every command in
      this runbook is run from the repo root; `(cd infra && ...)` in parentheses runs in a subshell and
      leaves you in the root.
- [ ] `(cd infra && npx cdk diff)` says "There were no differences". Anything else means the stack drifted since
      the park: find out why before the window.
- [ ] Old app healthy: `curl -s https://docs.buhochile.com/api/health`, old database `available`.
- [ ] The rollback files exist outside the repo, in
      `C:\Users\DanUs\AppData\Local\Claude-Data\anthropicpbc.claude_fnn82j28hfe8t\side-session-notes\local_5e8c2887-ef3c-4482-a1f8-4dc8e2881d4b\cutover\`:
      `rollback.json` (UPSERT), `delete-old-record.json` (DELETE) and `old-record-as-read-2026-12-17.json`.
      They were prepared on 2026-12-17 from the live record (alias to
      `buho-docs-lb-e93c949-784183001.us-east-1.elb.amazonaws.com.`, zone `Z35SXDOTRQ7X7K`,
      `EvaluateTargetHealth: true`, no TTL). **Re-read the live record at step 4.4 and compare**: a DELETE must
      match the existing record exactly.
- [ ] Someone (Dan) is ready to do the browser checks at step 6.

Shell setup used by every command below (Git Bash; the `MSYS_NO_PATHCONV` line stops it rewriting `/` paths):

```bash
export MSYS_NO_PATHCONV=1
CUT="/c/Users/DanUs/AppData/Local/Claude-Data/anthropicpbc.claude_fnn82j28hfe8t/side-session-notes/local_5e8c2887-ef3c-4482-a1f8-4dc8e2881d4b/cutover"
ZONE=Z09570143ACTNAATPDJLS
OLDC=buho-docs-prod-cluster-436cacb
OLDS=buho-docs-prod-service-cb67a80
OLDDB=buho-docs-postgres-prod9576f2b
OLDB=buho-docs-prod-s3
NEWB=buho-docs-prod-storagefiles48c02c92-ial1v2fcycg2
```

## The window

### 1. Scale the old service to 0 (production change: the site goes down)

```bash
aws ecs update-service --cluster $OLDC --service $OLDS --desired-count 0 --query "service.desiredCount"
aws ecs wait services-stable --cluster $OLDC --services $OLDS
curl -s -o /dev/null -w '%{http_code}\n' https://docs.buhochile.com/api/health   # expect 503
```

**Abort here:** scale back to 1 (`--desired-count 1`, wait stable). Nothing else has changed.

### 2. Final snapshot and encrypted copy

Do it by hand, not with `npm run snapshot`: the script hung twice after the snapshot was `available`.

The block has no `set -e` and no `&&` between lines (do not add `set -e` to an interactive shell: a failure
can close the session). **If a `wait` line fails or times out (30 minutes), do not run the line after it.**
Poll the snapshot that `wait` was for until it says `available`, then carry on:

```bash
aws rds describe-db-snapshots --db-snapshot-identifier $SNAP --query "DBSnapshots[0].Status" --output text
```

- First `wait` (on `$SNAP`): poll `$SNAP`, and only then run `copy-db-snapshot`.
- Second `wait` (on `$SNAP-enc`): poll `$SNAP-enc` instead (same command with `$SNAP-enc`), and only then
  run the `describe-db-snapshots` check and the final `echo`.

```bash
SNAP=buho-docs-final-$(date -u +%Y%m%d-%H%M)
aws rds create-db-snapshot --db-instance-identifier $OLDDB --db-snapshot-identifier $SNAP
aws rds wait db-snapshot-available --db-snapshot-identifier $SNAP
aws rds copy-db-snapshot --source-db-snapshot-identifier $SNAP --target-db-snapshot-identifier $SNAP-enc \
  --kms-key-id alias/aws/rds
aws rds wait db-snapshot-available --db-snapshot-identifier $SNAP-enc
aws rds describe-db-snapshots --db-snapshot-identifier $SNAP-enc \
  --query "DBSnapshots[0].[DBSnapshotIdentifier,Status,Encrypted,EngineVersion,AllocatedStorage]" --output text | tr -d '\r'
echo "$SNAP-enc"
```

Expect `available True 16.13 20`. Write the `-enc` name down. If a snapshot sits at 99% for a while, that is
normal; wait. If `aws rds wait` gives up (30 minutes) poll `describe-db-snapshots` yourself instead.

**Abort here:** scale back to 1. Nothing else has changed.

### 3. Make the new bucket match the old one

The files must match the final database exactly. `--delete` removes what the rehearsal left behind (on the
versioned bucket those become delete markers, which is harmless).

```bash
aws s3 sync s3://$OLDB s3://$NEWB --delete --dryrun | tail -20
aws s3 sync s3://$OLDB s3://$NEWB --delete
aws s3 ls s3://$OLDB --recursive --summarize | tail -2
aws s3 ls s3://$NEWB --recursive --summarize | tail -2     # same object count and bytes as the line above
```

On 2026-12-15 both buckets held 39 objects and 4,201,802 bytes; the final numbers may differ if people wrote
files since, but old and new must be equal.

### 4. Config, tests, `cdk diff` (gate A)

1. Re-read the live record and compare with `$CUT/old-record-as-read-2026-12-17.json`; also the old load balancer:

   ```bash
   aws route53 list-resource-record-sets --hosted-zone-id $ZONE \
     --query "ResourceRecordSets[?Name=='docs.buhochile.com.' && Type=='A']"
   aws elbv2 describe-load-balancers --names buho-docs-lb-e93c949 \
     --query "LoadBalancers[0].[DNSName,CanonicalHostedZoneId]" --output text | tr -d '\r'
   ```

   If anything differs, fix `delete-old-record.json` and `rollback.json` to match before going on.
2. In `infra/lib/config.ts` set:
   - `snapshotIdentifier`: the `$SNAP-enc` name from step 2
   - `dbEngineVersion`: `"16.13"` (the version printed in step 2; change only if it differs)
   - `databaseMode`: `"final"`
   - `desiredCount`: `1` (and drop the "parked" comment)
   - `dnsCutover`: `true`
3. In `infra/test/config.test.ts` update the test that pins the rehearsal values (the one named "is in
   rehearsal mode ... parked at desired count 0") to the final ones: the new snapshot id, `"final"`, `true`, `1`.
   Run `(cd infra && npm test && npx tsc --noEmit)`.
4. `(cd infra && npx cdk diff)`. It must show, and only show:
   - `AWS::RDS::DBInstance` **replaced**: `DBSnapshotIdentifier` rehearsal copy to the final copy, deletion
     protection on, retain policies (`CDK_DEPLOYMENT.md`, "Reading `cdk diff` for a database replacement");
   - the new A record `docs.buhochile.com` (`ServiceRecord`);
   - the new database endpoint reaching the task definition and service, and `DesiredCount` 0 to 1.

   Anything else (a new load balancer, certificate, bucket, Redis, subnet, security group change, or the
   database replaced for any other reason): **stop**, put the config back, and tell Dan.
5. **Gate A: show Dan the diff summary and get his go-ahead for step 5.**

**Abort here:** `git checkout infra/` to drop the config edits, scale the old service back to 1 (and nothing
else has changed in DNS).

### 5. Delete the old A record and deploy (production change)

```bash
(cd "$CUT" && aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://delete-old-record.json)
(cd infra && npx cdk deploy --require-approval never)
```

Go straight from the delete to the deploy; the app is down anyway.

- The delete touches one record. If Route 53 refuses it ("not found" or "values do not match") nothing was
  deleted: re-read the record and fix the file. If CloudFormation later says the record already exists, the
  delete did not happen: stop and look.
- Why the name is unreachable for only a minute or two: the new A record depends on the load balancer only, not
  on the database, so CloudFormation creates it near the start of the deploy. The load balancer answers 503
  until the new database is up and the task passes its health check (about 17 minutes). Resolvers that asked
  for the name in that gap may remember "no such name" for up to 15 minutes (the zone's negative-cache time is
  900 seconds), which fits inside the restore time anyway.
- Do not let the laptop sleep. If the terminal drops, the deploy continues in CloudFormation: check the stack
  events (`aws cloudformation describe-stack-events --stack-name buho-docs-prod --max-items 15`), do not start a
  second deploy on top.
- **If the deploy fails or rolls back, the new A record is rolled back with it and the name is left with no
  record.** Immediately run the rollback block below (UPSERT `rollback.json`, scale the old service to 1). Then
  investigate with the old site live.

### 6. Check the new site (gate B)

```bash
curl -s https://docs.buhochile.com/api/health    # expect 200, database up, redis up
aws rds describe-db-instances --query "DBInstances[?contains(DBInstanceIdentifier,'buho-docs')].[DBInstanceIdentifier,StorageEncrypted,PubliclyAccessible,BackupRetentionPeriod,DeletionProtection,DBInstanceStatus]" --output text | tr -d '\r'
aws ecs describe-services --cluster buho-docs-prod --services buho-docs-prod-Service9571FDD8-yA7IZE2NmmSq \
  --query "services[0].[desiredCount,runningCount,deployments[0].rolloutState]" --output text | tr -d '\r'
```

Expect: the new instance `True False 7 True available` (the old `buho-docs-postgres-prod9576f2b` is listed too
and is not part of this check), the service `1 1 COMPLETED`.

Dan in a browser at `https://docs.buhochile.com`: sign in with an existing account (it should still be signed in:
the app secret was copied, so existing sessions should stay valid; this has not been tested), open pages, open
a page with an image or attachment, edit a page in two windows (live editing), upload a file, and open **one
page known to have been edited recently** (it proves the final snapshot, not the rehearsal one, is the data).

**Gate B: Dan says the site is good, or says roll back.**

### 7. After a good cutover (each deletion needs Dan's go-ahead)

- The deploy should have deleted the rehearsal database instance. Check with the list above; a stale one still
  listed is unused and may be deleted with `--skip-final-snapshot` after Dan agrees (never the old or the new
  instance, see the rules).
- Delete the rehearsal snapshots (`buho-docs-rehearsal-*`). **Keep the final `-enc` copy indefinitely**: the
  stack is pinned to it. Keep the unencrypted final snapshot and `buho-docs-safety-20261215-1936` until step 6
  of the migration.
- Commit the config change (`chore(infra): cut docs.buhochile.com over to the CDK stack`) on the migration
  branch. Do not push or merge without Dan.
- Old service stays at 0. Old database, Redis and bucket stay up through the soak (two working days).

## Rollback (until the old stack is removed)

The old database and bucket were not modified; the old Redis is just left running. Pages and files created in
the new app after cutover are lost by a rollback, so it is a decision for the window or the same day; after
that, fix forward.

```bash
# 1. Bring the old app back and wait until it is stable
aws ecs update-service --cluster $OLDC --service $OLDS --desired-count 1
aws ecs wait services-stable --cluster $OLDC --services $OLDS

# 2. Point the name back (works whether the record is missing or points at the new load balancer)
CHANGE=$(cd "$CUT" && aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://rollback.json \
  --query "ChangeInfo.Id" --output text | tr -d '\r')
aws route53 wait resource-record-sets-changed --id "$CHANGE"

# 3. Wait at least five minutes, then check the old app answers
curl -s https://docs.buhochile.com/api/health

# 4. Only then stop the new app
aws ecs update-service --cluster buho-docs-prod --service buho-docs-prod-Service9571FDD8-yA7IZE2NmmSq --desired-count 0
```

Never turn `dnsCutover` off to roll back: that deletes the record. After a rollback the record differs from the
template, which is accepted; do not deploy until it is pointed back at the new load balancer. The rest of the
rollback notes are in `CDK_DEPLOYMENT.md`, "4. Rollback".

## Left to decide

- **Date and time of the window**, and who tells users. The Pulumi Cloud access Dan has ends about 2026-12-23
  and the design wants two working days of soak before the old stack is removed (step 6). Counting the cutover
  day as the first soak day only if it happens in the morning:
  - cutover Thursday 12-17 evening or Friday 12-18 morning: soak Fri and Mon, remove on Tue 12-22;
  - cutover Friday 12-18 evening: soak Mon and Tue, remove on Wed 12-23, no margin;
  - later: the old stack would have to be removed by hand (the list is in the design, step 6) or the soak
    shortened. Both are Dan's call.
- Whether to fix `npm run snapshot` first. Not needed if the manual commands above are used.

## Draft announcement (Dan sends it, edit freely)

Español:

> Mañana [día] entre las [hora] y las [hora + 1 h] (hora de Chile) docs.buhochile.com estará en mantención y no
> estará disponible. Es un cambio de infraestructura: no se pierde contenido. Si estás editando una página a
> esa hora, guarda tu trabajo antes. Avisaremos cuando vuelva.

English:

> On [day] between [time] and [time + 1 h] (Chile time) docs.buhochile.com will be down for maintenance. It is an
> infrastructure change and no content is lost. If you are editing a page then, save your work first. We will
> say when it is back.

(The estimate is 35 to 45 minutes; the announcement asks for an hour.)
