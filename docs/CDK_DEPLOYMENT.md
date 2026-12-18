# CDK deployment guide

The infrastructure for `buho-docs` (Docmost, a fork of 0.4.1, at `https://docs.buhochile.com`) is an AWS
CDK app in `infra/`. It deploys one CloudFormation stack, `buho-docs-prod`, in account `844907194222`,
region `us-east-1`. Anyone with the right AWS permissions can deploy it; nothing depends on Pulumi Cloud.
Design and reasoning: `docs/superpowers/specs/2026-12-14-pulumi-to-cdk-design.md`. Build plan:
`docs/superpowers/plans/2026-12-14-pulumi-to-cdk-docs.md`.

What the stack creates: an ECS cluster with one Fargate service (256 CPU / 512 MB) running the image
built from the repo's `Dockerfile`, an internet-facing ALB (80 redirects to 443), an ACM certificate for
`docs.buhochile.com`, a Postgres 16 instance restored from an encrypted
snapshot copy (password generated into Secrets Manager), a Redis cache (`cache.t3.micro`, 7.1), a new
private versioned S3 bucket reached through the task role (no IAM user, no access key), SSM SecureString
parameters for `APP_SECRET` and `SMTP_PASSWORD`, a log group, the Route 53 records, and the role the GitHub
deploy workflow signs in as. It runs in the **default VPC** (public subnets, with security groups doing the
isolating); the old stack's own VPC and its NAT gateway are not recreated.

> **Status (2026-12-17): cut over, old stack removed.** `https://docs.buhochile.com` runs on the CDK stack
> `buho-docs-prod` (database restored from the final encrypted snapshot copy, one task).
> It was deployed from a local machine, not from CI.
>
> - **Done:** steps 0 to 3 (safety snapshot, rehearsal, park, cutover, with the browser checks) and step 6:
>   the old Pulumi stack `elevyg/deploy-buho-docs/prod` was destroyed and removed the same day, after one day
>   of soak instead of the two planned (Dan chose that). Its A record was taken out of the Pulumi state first,
>   so that record and the `_049f4a6d...` CNAME survived. The old task definitions, the rehearsal database
>   and the rehearsal snapshots are deleted too.
> - **Step 4 (rollback):** no longer possible as written (the old load balancer and service are gone). The only
>   way back is a restore from the snapshot `buho-docs-old-final-20261217` (keep it 35 days at least), with
>   new DNS.
> - **Kept on purpose:** snapshots `buho-docs-final-20261217-1533-enc` (keep indefinitely),
>   `buho-docs-final-20261217-1533`, `buho-docs-old-final-20261217` and `buho-docs-safety-20261215-1936`.
> - **Step 7 (clean up):** deploy on merge is on (PR 8). Dropping `docs-next`, deleting `deployment/` and the
>   README update are in a pull request that deploys when merged (it replaces the certificate and deletes the
>   `docs-next` record).
> - **Open:** step 8 (rotate exposed secrets, skipped for now on Dan's word), step 9 second half (the app; draft
>   design written; Dan chose licence option A on 2026-12-17, which keeps the enterprise-licensed `ee` code in the
>   image and accepts that licence risk; draft PR 12 holds the merge, rehearsed on a copy of the data). Also open, Dan decides on each: leftovers that
>   were never in Pulumi (IAM user `buho-docs-prod` with an active key, role `buho-docs-task-role-prod-6fd03f1`,
>   ECR repository `buho-docs-repo-prod-c9c6dcb`, DB subnet group `buho-docs-db-subnet-prod-3e0e69a`, bucket
>   `buho-docs-storage-prod-48e0e4e`).
>
> The step list below is kept as written for the record; read the steps already done as history.

## Prerequisites

- AWS credentials for account `844907194222` (default profile). Check with `aws sts get-caller-identity`.
- Node 22 or newer (the CDK CLI requires it); the workflow runs Node 24. The CDK CLI is not installed
  globally; use `npx`. The repo's `.nvmrc` (20.16) belongs to the app, not to `infra/`.
- **Docker running**, for `cdk deploy` only: the app image is built from the repo's `Dockerfile` as a CDK
  asset (`linux/amd64`, so an Apple Silicon or ARM machine needs buildx emulation). `cdk synth`, `cdk diff`
  and the tests do not need it.
- In Git Bash on Windows, run `export MSYS_NO_PATHCONV=1` first (a leading `/` in an argument is otherwise
  rewritten into a Windows path), and strip `\r` (`| tr -d '\r'`) from CLI text output before reusing it
  as an argument. PowerShell needs neither.

```bash
cd infra
npm ci
```

## Day to day

```bash
cd infra
npm test              # unit tests on the synthesized template
npx cdk diff          # review before every deploy
npx cdk deploy
```

`cdk synth` needs no AWS credentials (the default VPC lookup result is committed in
`infra/cdk.context.json`) and is always safe. `cdk diff` reads the deployed stack, so it needs credentials;
against a stack that does not exist yet it briefly creates and deletes an empty stack record. For a
comparison with no AWS access at all, run `npx cdk synth` on two commits and diff the two
`cdk.out/buho-docs-prod.template.json` files.

**A changed file inside the image's build context is a task restart.** The service stops the old task before
starting the new one, so an image hash change means a minute or more of downtime. Everything the image build
does not read is excluded from the context (`IMAGE_EXCLUDES` in `infra/lib/docs-stack.ts`), so editing
`infra/`, `docs/`, `.github/`, `deployment/`, the README, LICENSE, `.env.example`, `docker-compose.yml`,
`.nvmrc` or `.gitignore` does not change it. Any other file (the app, `package.json`, the lockfile, `nx.json`,
`.npmrc`, `patches/`, the `Dockerfile`) does. The hash covers the files left in the context, not the exclude
patterns themselves: excluding a file that exists changes it (so the list was settled before the first
deploy), dropping an entry that matches no file does not. `.dockerignore` is a file in the context, so editing
it restarts the task too. Re-run `npx cdk diff` after the last edit and before any merge, and read an
`AWS::ECS::TaskDefinition` change in it as "production restarts".

Non-secret settings are in `infra/lib/config.ts`. There are no secrets in the repo:

- The **database password** is generated by CloudFormation into Secrets Manager (stack output
  `DatabaseSecretArn`) and ECS injects it as `DB_PASSWORD` when a task starts. Nobody needs to read it.
  The container's start command builds `DATABASE_URL` from `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`
  and `DB_NAME` and then starts the app, so the connection string with the password is never stored
  anywhere (the generated password is letters, digits and underscores, so it needs no URL escaping).
- `APP_SECRET` and `SMTP_PASSWORD` are SSM SecureString parameters `/buho-docs/prod/APP_SECRET` and
  `/buho-docs/prod/SMTP_PASSWORD`. The stack refers to them by name; it never holds a value. The
  `copy-secrets` script (step 1, since removed) created them from the live task definition without printing
  anything.
  To change one later, put a new value with `aws ssm put-parameter --overwrite` and restart the service
  (`aws ecs update-service --force-new-deployment`); the value must not go into a command line you share.
- To look at the database or the app, use ECS Exec into the service container (the service has it on). The
  database has no public address and must not be given one.

### The settings that change during the migration

| Setting | Rehearsal (step 1) | Parked (step 2) | Cutover (step 3) | After |
| --- | --- | --- | --- | --- |
| `snapshotIdentifier` | rehearsal copy | rehearsal copy | **final copy** (changed once) | final copy, never touched again |
| `dbEngineVersion` | the snapshot's version | same | the final snapshot's version | same |
| `databaseMode` | `rehearsal` | `rehearsal` | `final` | `final` |
| `desiredCount` | 1 | 0 | 1 | 1 |
| `dnsCutover` (removed in step 7) | `false` | `false` | **`true`** | always on: the live record is always in the template |

`snapshotIdentifier` starts as a placeholder; `cdk synth` prints a warning and the deploy workflow refuses
to run while it is set. The `docs-next` name, its record and the `rehearsalSubdomain` and `dnsCutover` settings went away in step 7.

## Reading `cdk diff` for a database replacement

CloudFormation ties the restored instance to the snapshot it came from. If `snapshotIdentifier` changes or
is removed, the next deploy **replaces the database** with a new one restored from the new snapshot (or
nothing). A replacement looks like this in `cdk diff`:

```
[~] AWS::RDS::DBInstance Database/Instance DatabaseInstanceXXXX replace
 ├─ [~] DBSnapshotIdentifier (requires replacement)
 │   ├─ [-] buho-docs-rehearsal-...-enc
 │   └─ [+] buho-docs-final-...-enc
 └─ [~] DeletionProtection ...
```

Any property marked `(requires replacement)` on the `AWS::RDS::DBInstance` means the data in the running
instance is not what the new one will hold.

- **Expected exactly once**, at cutover (step 3), when the rehearsal copy is swapped for the final one.
- **Anywhere else, stop.** Do not deploy. Find out which config change did it (snapshot id, engine version,
  storage type, subnets) and put it back. In `final` mode the old instance is retained and has deletion
  protection, which limits the damage, but the replacement would be what the app talks to.
- The unit tests ("fails if the database loses its snapshot identifier" and the placeholder check) protect
  the pin; they cannot protect against changing it to another valid identifier. The diff is the check for
  that.
- A replaced instance gets a new endpoint, so `DB_HOST` changes and ECS replaces the task. That is part of
  the expected cutover diff.
- The instance inherits its encryption from the snapshot, so the template cannot assert it. The script
  makes an encrypted copy and aborts if the copy is not encrypted; after each database deploy, check the
  running instance too (commands in steps 1 and 3).

## Migration from Pulumi

> **Historical record.** The migration is finished. The helper scripts it used (`npm run snapshot`, `npm run
> copy-secrets`) and the `legacy` names in `infra/lib/config.ts` were removed afterwards, together with the SDK
> packages they needed. They are in the git history, at commit `47436ab9d` and earlier, if they are ever wanted
> again. Day-to-day snapshots are taken by the deploy workflow (see "Pre-deploy snapshots"); a manual one is a
> single `aws rds create-db-snapshot`. The commands below are kept as they were run.

Old and new stacks run side by side until the old one is removed. Steps 0 to 2 change nothing users can
see. Steps 0 to 3, 6 and 8 change production, and each needs Dan's explicit go-ahead at the time. Step 3
also needs an agreed window, announced to users. Until step 7, deploys run from a laptop on the migration
branch.

Old resources (read-only checks on 2026-12-14; re-read before use):

| What | Name |
| --- | --- |
| ECS cluster / service | `buho-docs-prod-cluster-436cacb` / `buho-docs-prod-service-cb67a80` (task definition `buho-docs-prod-service-c13603c8:1`) |
| Load balancer | `buho-docs-lb-e93c949` (canonical zone `Z35SXDOTRQ7X7K`) |
| Database | `buho-docs-postgres-prod9576f2b` (Postgres 16.13, `db.t3.micro`, 20 GB gp2, **unencrypted**, backup retention 0, no deletion protection, **no snapshot has ever existed**) |
| Redis | `redis-buho-docs` (7.1.0, `cache.t3.micro`, no snapshots) |
| Bucket | `buho-docs-prod-s3` (39 objects, 4,201,802 bytes, versioning off) |
| Certificate | `77bb4cc2-0c54-4e30-a74b-ff9f10130ac5` (`docs.buhochile.com`, in use by the old ALB) |
| VPC | `vpc-0f2a01c298b6b1ce8` |

The two DNS records that matter in zone `Z09570143ACTNAATPDJLS`: the A record `docs.buhochile.com` (alias to
the old ALB) and the CNAME `_049f4a6d6e04525783b24675d8ba4029.docs.buhochile.com` (the certificate
validation record, TTL 300). **The CNAME is never deleted, by anyone, at any step.** The stack never
declares it; it keeps validating `docs.buhochile.com` for the life of the certificate. No other record in
the zone is touched.

### 0. Safety snapshot now (go-ahead needed)

The first backup this database has ever had. It changes nothing else.

```bash
cd infra
npm run snapshot -- --label safety --no-copy
```

(`--db` defaults to the old instance in `config.ts`; `--help` prints usage and makes no AWS call.) Keep it
for at least 35 days after the old database is removed. Optional alongside, by Dan: `pulumi stack export` to
a file **outside any git repository** (the export contains secrets).

### 1. Rehearsal (go-ahead needed)

1. Copy the two secrets (it reads `APP_SECRET` and `SMTP_PASSWORD` from the live task definition and writes
   them to SSM; it prints parameter names only; `--dry-run` shows what it would do without writing):

   ```bash
   cd infra
   npm run copy-secrets -- --dry-run
   npm run copy-secrets
   ```

2. Snapshot, encrypt, wait (a few minutes for a database this size):

   ```bash
   npm run snapshot -- --label rehearsal
   ```

   The last line printed is the encrypted copy's identifier. The script aborts if the copy is not encrypted,
   and prints the engine version; if it is not `16.13`, set `dbEngineVersion` to what it prints (a restore
   cannot go to an older minor version).
3. In `infra/lib/config.ts` set `snapshotIdentifier` to that identifier. Leave `databaseMode: "rehearsal"`,
   `dnsCutover: false`, `desiredCount: 1`.
4. `npm test`, then `npx cdk diff`: expect only new resources (the stack is new, nothing to replace). Show
   the summary to Dan, then `npx cdk deploy` (Docker must be running).
5. The deploy waits for the certificate. CloudFormation creates the validation record for `docs-next`
   itself; `docs.buhochile.com` validates through the existing CNAME, which the stack neither declares nor
   deletes. If the deploy sits on the certificate for more than about 15 minutes, look at the certificate
   in ACM. If CloudFormation rejects the certificate's validation settings, stop and tell Dan.
6. Confirm the database is encrypted and backed up (the template cannot assert encryption):

   ```bash
   EP=$(aws cloudformation describe-stacks --stack-name buho-docs-prod \
     --query "Stacks[0].Outputs[?OutputKey=='DatabaseEndpoint'].OutputValue" --output text | tr -d '\r')
   aws rds describe-db-instances --db-instance-identifier "${EP%%.*}" \
     --query "DBInstances[0].[StorageEncrypted,PubliclyAccessible,BackupRetentionPeriod,DeletionProtection]" --output text
   # expect: True  False  7  False   (rehearsal mode has no deletion protection)
   ```

7. Copy the files into the new bucket (read the name from the `BucketName` output):

   ```bash
   NEWB=$(aws cloudformation describe-stacks --stack-name buho-docs-prod \
     --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue" --output text | tr -d '\r')
   aws s3 sync s3://buho-docs-prod-s3 "s3://$NEWB" --dryrun
   aws s3 sync s3://buho-docs-prod-s3 "s3://$NEWB"
   aws s3 ls "s3://$NEWB" --recursive --summarize | tail -2
   ```

   The count and total size must match the old bucket (39 objects, 4,201,802 bytes on 2026-12-14; it may
   have grown).
8. Dan, in a browser at `https://docs-next.buhochile.com`: sign in with an existing account, open several
   pages, open a page with an image or attachment, edit a page in two browser windows at once to see live
   collaboration work, upload a file. `APP_URL` is `https://docs.buhochile.com`, so if the app's own links
   or sign-in misbehave on the `docs-next` name, report it rather than changing `APP_URL` (not yet seen).
9. **Do not invite anyone or request a password reset in the rehearsal.** It holds real users and real mail
   settings, so those emails would reach real people. The old app keeps serving users throughout; anything
   done in the rehearsal copy is thrown away.

If the first deploy fails, CloudFormation leaves the stack in `ROLLBACK_COMPLETE`. Termination protection
blocks deleting it, so turn that off first, then delete and retry:

```bash
aws cloudformation update-termination-protection --no-enable-termination-protection --stack-name buho-docs-prod
aws cloudformation delete-stack --stack-name buho-docs-prod
aws cloudformation wait stack-delete-complete --stack-name buho-docs-prod
```

### 2. Park (go-ahead needed)

So the rehearsal copy is not left running: set `desiredCount: 0` in `config.ts`, run `npx cdk diff`
(expect only `DesiredCount`), show Dan, then `npx cdk deploy`. The rehearsal database stays.

### 3. Cutover (go-ahead needed, in the agreed and announced window)

Expect 30 to 45 minutes of downtime, most of it the snapshot copy and the restore. The day-of version of this
step, with the values filled in, gates and abort points, is `CUTOVER_RUNBOOK.md`.

1. Scale the old service to 0. The app is now down and its data frozen:

   ```bash
   aws ecs update-service --cluster buho-docs-prod-cluster-436cacb \
     --service buho-docs-prod-service-cb67a80 --desired-count 0 --query "service.desiredCount"
   aws ecs wait services-stable --cluster buho-docs-prod-cluster-436cacb --services buho-docs-prod-service-cb67a80
   ```

2. Final snapshot and encrypted copy:

   ```bash
   cd infra
   npm run snapshot -- --label final
   ```

3. Make the new bucket match the old one exactly (the files must match the final database). `--delete`
   removes what the rehearsal left that the old bucket does not have; on a versioned bucket those become
   delete markers with the old versions kept, which is harmless:

   ```bash
   aws s3 sync s3://buho-docs-prod-s3 "s3://$NEWB" --delete --dryrun
   aws s3 sync s3://buho-docs-prod-s3 "s3://$NEWB" --delete
   ```

4. Save the old record for rollback, **outside the repo** (re-read the values; the load balancer's zone is
   `Z35SXDOTRQ7X7K`):

   ```bash
   aws route53 list-resource-record-sets --hosted-zone-id Z09570143ACTNAATPDJLS \
     --query "ResourceRecordSets[?Name=='docs.buhochile.com.' && Type=='A']"
   aws elbv2 describe-load-balancers --names buho-docs-lb-e93c949 --query "LoadBalancers[0].[DNSName,CanonicalHostedZoneId]" --output text
   ```

   Write `rollback.json` (UPSERT, see "Rollback") and `delete-old-record.json` (the same body with
   `"Action": "DELETE"`; a DELETE must match the existing record exactly) to a folder outside the repo.
5. In `config.ts` set `snapshotIdentifier` to the final copy, `dbEngineVersion` to the version the script
   printed, `databaseMode: "final"`, `desiredCount: 1`, `dnsCutover: true`.
6. `npx cdk diff`. It must show:
   - the `AWS::RDS::DBInstance` **replaced** (`DBSnapshotIdentifier` rehearsal copy to final copy, plus
     deletion protection on and retain policies);
   - the new `docs.buhochile.com` A record;
   - the expected service change: the database's new endpoint reaching the task definition and service,
     and the desired count.

   **If it shows anything else, stop and tell Dan.** Show the summary and get the go-ahead.
7. Delete the old A record, then deploy straight away (the app is down for the data move anyway):

   ```bash
   aws route53 change-resource-record-sets --hosted-zone-id Z09570143ACTNAATPDJLS --change-batch file://delete-old-record.json
   npx cdk deploy
   ```

   The batch deletes only that one A record. **Never delete the `_049f4a6d...` CNAME.** If CloudFormation
   reports that the record already exists, the delete did not happen: stop and look.
8. Check `https://docs.buhochile.com`: sign in, pages, an image, live editing in two windows, an upload, and
   one page known to have been edited recently. Re-run the encryption check from step 1.6 on the new
   instance (expect `True False 7 True`).
9. Check whether the rehearsal instance still exists. The replacement should delete it; if it is still
   listed, it is a stale copy nothing uses. **With Dan's go-ahead**, delete it:

   ```bash
   aws rds describe-db-instances --query "DBInstances[?contains(DBInstanceIdentifier,'buho-docs')].[DBInstanceIdentifier,StorageEncrypted,DeletionProtection]" --output text
   aws rds delete-db-instance --db-instance-identifier <rehearsal instance id> --skip-final-snapshot
   ```

   Never use that command on `buho-docs-postgres-prod9576f2b` or the new instance.
10. Delete the rehearsal snapshot and its encrypted copy (`buho-docs-rehearsal-*`). Keep the final encrypted
    copy indefinitely: the stack is pinned to it.

### 4. Rollback (until step 6)

The old database and bucket were never modified (the old Redis is simply left running). Whoever runs the
cutover does both parts, on Dan's word. Pages and files created in the new app after cutover are lost by a
rollback, so it is a decision for the window or the same day; after that, fix forward.

`rollback.json` (re-read the load balancer's DNS name and zone before use):

```json
{
  "Comment": "Roll back docs.buhochile.com to the Pulumi-made load balancer",
  "Changes": [
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "docs.buhochile.com.",
        "Type": "A",
        "AliasTarget": {
          "HostedZoneId": "Z35SXDOTRQ7X7K",
          "DNSName": "<DNSName printed by the elbv2 command in step 3.4, with a trailing dot>",
          "EvaluateTargetHealth": true
        }
      }
    }
  ]
}
```

```bash
# 1. Bring the old app back
aws ecs update-service --cluster buho-docs-prod-cluster-436cacb \
  --service buho-docs-prod-service-cb67a80 --desired-count 1
aws ecs wait services-stable --cluster buho-docs-prod-cluster-436cacb --services buho-docs-prod-service-cb67a80

# 2. Point the name back, and wait until Route 53 has applied the change
CHANGE=$(aws route53 change-resource-record-sets --hosted-zone-id Z09570143ACTNAATPDJLS \
  --change-batch file://rollback.json --query "ChangeInfo.Id" --output text | tr -d '\r')
aws route53 wait resource-record-sets-changed --id "$CHANGE"

# 3. Let cached answers expire (wait at least five minutes), then check the name points at the old load
#    balancer and the old app answers (curl -s https://docs.buhochile.com/api/health).

# 4. Only then stop the new app, so nobody lands on a stopped service
NEW=$(aws cloudformation describe-stacks --stack-name buho-docs-prod \
  --query "Stacks[0].Outputs[?OutputKey=='ServiceName'].OutputValue" --output text | tr -d '\r')
CL=$(aws cloudformation describe-stacks --stack-name buho-docs-prod \
  --query "Stacks[0].Outputs[?OutputKey=='ClusterName'].OutputValue" --output text | tr -d '\r')
aws ecs update-service --cluster "$CL" --service "$NEW" --desired-count 0
```

The record now differs from the template, which is accepted. **Never remove the `ServiceRecord`
resource from the template to roll back: that deletes the record.** (There was a `dnsCutover` switch for it until
step 7.) Do not deploy until it is pointed back at the new ALB; when you do, set
`desiredCount: 0` in the config first if the new app is still parked.

**Going forward again loses what was written while the old app was live.** The old app keeps using the old
database and bucket, and the new ones know nothing about anything created there; pointing the name back at
the new ALB discards it, just as the rollback discarded what was created in the new app. Moving forward
again is Dan's explicit decision, taken knowing that. To go forward, first start the new app and wait until
it is healthy, then UPSERT the A record to the new ALB (output `LoadBalancerDnsName`; look up its zone with
`aws elbv2 describe-load-balancers`; alias name `dualstack.<ALB>.`, `EvaluateTargetHealth false`, as the
template declares it). Route 53 records are not covered by CloudFormation drift detection: read the record
directly to confirm.

### 5. Soak (two working days)

The old service stays at 0; the old database, Redis and bucket stay up. Look for target errors on the new
load balancer and for errors in the log group (output `LogGroupName`). Do not delete the old load balancer
while the record could still need to point at it.

### 6. Remove the old stack (go-ahead needed)

**First, in either path:**

- A final manual snapshot of the old database (Pulumi skips it), kept 35 days at least:

  ```bash
  aws rds create-db-snapshot --db-instance-identifier buho-docs-postgres-prod9576f2b \
    --db-snapshot-identifier buho-docs-old-final-<yyyymmdd>
  aws rds wait db-snapshot-available --db-snapshot-identifier buho-docs-old-final-<yyyymmdd>
  ```

- Confirm the new bucket holds every object the old one does. Compare the full key lists, not only counts and
  sizes (equal counts and sizes can hide one missing object and one different object of the same size):

  ```bash
  aws s3api list-objects-v2 --bucket <old-bucket> --query "Contents[].Key" --output json > old-keys.json &&
  aws s3api list-objects-v2 --bucket <new-bucket> --query "Contents[].Key" --output json > new-keys.json &&
  grep -qv "^null$" old-keys.json && diff old-keys.json new-keys.json && echo "same keys"
  ```

  The JSON output keeps each key whole (spaces included). The `&&` chain stops if either listing fails, so two
  failed listings cannot look like a match, and `grep` fails if the old bucket lists as empty (`null`).
  The new bucket may hold newer files uploaded since the cutover: lines marked `>` in the `diff` are fine,
  any line marked `<` is an object missing from the new bucket (stop and look). Keep the count and size check
  (`aws s3 ls --recursive --summarize`) as a second check. Empty the old bucket only when no `<` line remains.
- **Never deleted, by either path:** the A record `docs.buhochile.com` (by now CloudFormation's, though
  Pulumi's state still lists a record of that name) and the CNAME `_049f4a6d6e04525783b24675d8ba4029.docs.buhochile.com`.

**Pulumi access.** Dan's Pulumi Cloud access ends about 2026-12-23, and only he runs `pulumi login` (nobody
else asks for or handles his token). If the soak finishes with time to spare, the Pulumi path is cleaner:

1. `pulumi state delete` the Pulumi-managed A record for `docs.buhochile.com`, then review
   `pulumi preview --destroy` and confirm **no Route 53 record is listed**.
2. `pulumi destroy`. The old bucket is not empty, so it stops there: empty it by hand after the checks above,
   then run the destroy again. Then `pulumi stack rm`.

If the date is at risk, tell Dan early. Without Pulumi, delete by hand, in this order, **after a scan** (see
below). The ids are as found on 2026-12-14; re-check each before deleting:

| Order | Resource | Found as |
| --- | --- | --- |
| 1 | ECS service (already at 0), then cluster | `buho-docs-prod-service-cb67a80`, `buho-docs-prod-cluster-436cacb` |
| 2 | Load balancer and its listeners, then target groups | `buho-docs-lb-e93c949`; target group `buho-docs-app-tg-18d7d55` (the other, `buho-docs-lb-4be722c`, is attached to nothing) |
| 3 | Database (after the snapshot), Redis | `buho-docs-postgres-prod9576f2b`, `redis-buho-docs` |
| 4 | Subnet groups, parameter group | DB `buho-docs-db-subnet-group-6ef52e7`, cache `cache-buho-docs`, parameter group `buho-docs-postgres-prod-parameter-group-eaaf270` |
| 5 | Old certificate (after the ALB is gone) | `77bb4cc2-0c54-4e30-a74b-ff9f10130ac5` |
| 6 | ECR repository, log group | `buho-docs-prod-repo-b4733ae`; log group `buho-docs-prod-service-7a5efc0` |
| 7 | The two task roles | `buho-docs-prod-service-execution-948c283`, `buho-docs-prod-service-task-bc1b29f` (detach managed policies first) |
| 8 | IAM user with its access key and policy | `buho-docs-prod-s3-user`, policy `buho-docs-prod-s3-policy-08ac263` |
| 9 | The old bucket, emptied | `buho-docs-prod-s3` |
| 10 | Security groups | `buho-docs-app-sg-6f8b942`, `buho-docs-lb-sg-733ceaf`, `buho-docs-redis-security-group-313b7aa`, `buho-docs-db-securitygroup-eed676f` (in `vpc-0f2a01c298b6b1ce8`) |
| 11 | NAT gateway and its elastic IP, subnets, route tables, internet gateway, VPC | `nat-0ebdbc2f982e89a5e`, `eipalloc-09f902cde2202ac34`, the six `buho-docs-vpc-prod-*` subnets, the route tables in the VPC, `igw-040504a0e3d184a0f`, `vpc-0f2a01c298b6b1ce8` |
| 12 | Task definitions: **delete**, not only deregister (they hold the secrets in plain text) | family `buho-docs-prod-service-c13603c8` and any other `buho-docs` revision |

**Scan first, immediately before deleting anything,** that each thing is unused: network interfaces in the
VPC (the 2026-12-14 scan showed only the old ALB, the old task, Redis, the NAT gateway and the database),
`InUseBy` on the old certificate, other services or tasks in the old cluster. If a scan finds anything else,
stop and report.

**Found on 2026-12-14 but not in `deployment/`'s code, so not obviously part of this stack:** an IAM user
`buho-docs-prod` (inline policy, an active access key from 2024-10), a role `buho-docs-task-role-prod-6fd03f1`,
a second ECR repository `buho-docs-repo-prod-c9c6dcb`, and a second DB subnet group
`buho-docs-db-subnet-prod-3e0e69a`. None is used by the running service (checked read-only: the task's S3 key belongs to `buho-docs-prod-s3-user`, its roles and image repository are the `buho-docs-prod-*` ones, and the database uses subnet group `...-6ef52e7`). They may be
leftovers of an earlier version of the Pulumi program; confirm against Pulumi's state (or with whoever made
them) before deleting, and treat the IAM user's active key as something to turn off, not just a clutter
item. They are not in the design's list, so removing them is Dan's call.

Either way, afterwards: delete the old task definition revisions, and confirm both DNS records exist, the
certificate is issued and the site works. The A record `docs.buhochile.com` and the `_049f4a6d...` CNAME
are the two to look at.

### 7. Clean up (go-ahead needed)

Done in two merges. Deploy on merge was turned on first (PR 8). The second pull request dropped the
`docs-next` name and record (config `rehearsalSubdomain`, the certificate's extra name and its validation
record), removed the `dnsCutover` switch (the live record is always in the template, under the same construct
id), deleted `deployment/` with its line in `pnpm-workspace.yaml`, and rewrote the README section. Merging it
deploys: the certificate is replaced by one for `docs.buhochile.com` alone (validated through the existing
CNAME, which is never touched), the listener moves to it, and the `docs-next` A record is deleted.

### 8. Rotate what was exposed (Dan decides)

The database password is already new. The SMTP password and `APP_SECRET` sat in plain text in the old task
definition. Dan decides whether to rotate the SMTP password (a Google app password; he replaces the SSM
value and the service restarts). Rotating `APP_SECRET` signs everyone out, so that is his call too. The old
S3 IAM user's key is gone with the old stack (step 6).

### 9. Update the libraries (a separate project)

The `infra/` npm dependencies: updated in PR 10 (tests passing, `cdk diff` showing no differences).

The app is a fork of Docmost 0.4.1; upstream is far ahead (about 1,070 commits, 54 more migrations that cannot
be undone). Catching up is its own project. The draft design, with a **licence question that comes first**
(recent releases contain code under a separate enterprise licence), the route, the rehearsal and the rollback, is
`docs/superpowers/specs/2026-12-17-docmost-catch-up-design.md`. Dan chose option A on 2026-12-17 (latest release, `ee` directories kept, no subscription), so the licence
risk is his and stays open. The merge is in draft PR 12, rehearsed once on a copy of the data; it must not be
merged before the snapshot step (PRs 13 and 14) is live, and only on a quiet evening after an announcement.

## Automatic deploys from main

`.github/workflows/deploy.yml`: the `test` job (type check and unit tests in `infra/`) runs on every pull
request into `main`, with no path filter so that it can be a required check. The `deploy` job never runs on a
pull request. **It runs on every merge (push) to `main`, and can also be started by hand from the Actions tab
(`workflow_dispatch`) on `main`.** The `push` trigger has `paths-ignore` for `docs/**`, `**/*.md` and
`deployment/**` (the image is built from the whole repository, so any change to the app deploys). A change
that does not alter the image or the template (a workflow edit, for example) still runs the job, and the
deploy is then a no-op. GitHub does not keep waiting jobs in push order, so once a run has won the
`deploy-prod` queue it checks whether main has since moved on in deployable files (anything outside `docs/`,
`deployment/` and markdown); if so, that newer push has its own run, and this one skips the deploy. A hand
start (`workflow_dispatch`) always deploys. If the newer run fails its tests, production stays on the last
good deploy until the next green push.

The job signs in with GitHub OIDC as `buho-docs-github-deploy` (no stored keys). That role trusts only
`repo:buhochile/buho-docs:ref:refs/heads/main` and can assume the four CDK bootstrap roles
(`cdk-hnb659fds-{deploy,file-publishing,image-publishing,lookup}-role-844907194222-us-east-1`) and handle the
pre-deploy database snapshots: create one (only from this stack's database instance, only named
`buho-docs-predeploy-*`), tag and delete one with that prefix, and list snapshots (read-only). Nothing else. It first
refuses to run while `snapshotIdentifier` is still the placeholder, waits (up to 20 minutes) for a stack
operation still in progress, **takes a database snapshot** and waits for it to be available, then runs
`npx cdk deploy --require-approval never`. Deploys are queued one at a time (`deploy-prod`, never cancelled).

**Pre-deploy snapshots.** Every deploy that is not skipped starts from a manual snapshot of the database named
`buho-docs-predeploy-<UTC date-time>-<commit>` (the name is in the run's summary). It fails closed: if the snapshot
cannot be taken, nothing is deployed. The newest 10 are kept; older ones with that prefix are deleted by the same
step (the deploy role may delete only that prefix, never the final, safety or automated snapshots). It costs a few
minutes per deploy. **To roll back a deploy that changed the database** (a newer app version migrates it in ways
that cannot be undone): first stop the service so nothing writes (`aws ecs update-service --cluster "$CL" --service "$SVC" --desired-count 0`, with the
`ClusterName` and `ServiceName` stack outputs as in the cutover commands earlier in this guide),
then in one change set `snapshotIdentifier` in `infra/lib/config.ts` to that snapshot, set `desiredCount: 1` in the
same file (the stack applies it to the service, so it would otherwise stay at 0), put the old image back
(revert the app commit) and deploy. CDK itself restores a new database from the snapshot (that is what
`snapshotIdentifier` does, and it replaces the database as described under the settings table above); do not
restore an instance by hand, the stack would not adopt it and it would only cost money. The deploy step never prunes the
snapshot named in `snapshotIdentifier`. Edits saved after the snapshot are lost. Rehearse it before relying on it.

**Branch protection on `main`: none, as of 2026-12-14** (no protection rule, no ruleset; the repository is
**public**). Deploy-on-merge is on, so Dan decides what to require. A sensible minimum: pull
requests only, the `test` check required, no force pushes, no deletion. Without it, anyone who can push to
`main` can deploy to production.

## Decisions made while building (the design left them to the builder)

- Database settings arrive as separate plain variables `DB_USER`, `DB_HOST`, `DB_PORT`, `DB_NAME` plus the
  secret `DB_PASSWORD`; the container command assembles `DATABASE_URL` (tested in a real shell).
- No container-level health check (the target group checks `/api/health`); load balancer idle timeout left at
  the default 60 s.
- Names of the bucket, Redis cluster, subnet groups and parameter group are generated by CloudFormation.
- Task-role S3 permissions: `s3:ListBucket` on the bucket; `GetObject`, `PutObject`, `DeleteObject` and
  `AbortMultipartUpload` on its objects. The app falls back to the task role when no access key is set.
- The workflow uses `paths-ignore` instead of an allow-list, runs on Node 24, and the snapshot script's
  `--db` defaults to the old instance.
- The image build ignores `infra`, `deployment`, `docs`, `.github`, `cdk.out`, the root files `README.md`,
  `LICENSE`, `.env.example`, `docker-compose.yml`, `.nvmrc` and `.gitignore`, and every
  `node_modules`/`dist` (root-anchored, so a nested app folder with one of those names is still included).
  Decided before the first deploy so that a documentation edit never restarts production.
- The repo `Dockerfile` got two small fixes while rehearsing, because the image did not build on a clean
  machine: `RUN pnpm editor-ext:build` before `pnpm build` (the server imports `@docmost/editor-ext` but Nx has
  no dependency edge between them, so the two builds raced) and `ENV NX_DAEMON=false` (the Nx daemon cannot
  start in a container build and its failure surfaced as "Cannot read properties of undefined (reading
  'split')"). Nothing else in the app or the Dockerfile changed.
- The generated database password uses letters, digits and underscores. Excluding all punctuation failed the
  first deploy ("All characters of the desired type have been excluded": Secrets Manager needs one character
  of each included type).

## What the rehearsal has shown (2026-12-15) and what it has not

Checked for real: the image builds in Docker and the app starts with the assembled `DATABASE_URL`
(`https://docs-next.buhochile.com/api/health` returns 200 with database and Redis up); the certificate for
`docs.buhochile.com` and `docs-next` was issued through the existing CNAME; the restored database is encrypted,
private, with 7 days of backups (`True False 7 False`); `cdk diff` and `cdk deploy` against AWS; `copy-secrets`;
the file copy (39 objects, 4,201,802 bytes, identical to the old bucket). Timings: the stack took about 16
minutes, of which the database restore was 13 and the certificate 2.5; the 4.5 hours the CDK reports for that
deploy is a laptop that slept.

Not checked yet: signing in and editing on `docs-next` (Dan, step 1 point 8), live collaboration and uploads
through the task role, whether `APP_URL=https://docs.buhochile.com` misbehaves on the `docs-next` name, the
workflow on a real GitHub runner.

`npm run snapshot` made the snapshots but then hung in its wait after the snapshot was `available` (twice), so
step 1's encrypted copy was made with `aws rds copy-db-snapshot --kms-key-id alias/aws/rds` and checked by hand.
Until that is fixed, run the final snapshot at cutover the same way, or watch it with
`aws rds describe-db-snapshots` and stop the script once the copy is `available`.
