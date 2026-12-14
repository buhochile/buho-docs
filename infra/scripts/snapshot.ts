/**
 * Snapshots the old Docmost database and, unless --no-copy, makes an encrypted copy (alias/aws/rds),
 * waits for both, and prints the copy's identifier on the last line. Uses the default AWS credentials.
 * This WRITES to AWS (creates snapshots): run it only with Dan's go-ahead, as the migration steps say.
 * It never reads or prints a database password.
 *
 * Usage: npm run snapshot -- --label <safety|rehearsal|final> [--db <instance id>] [--no-copy]
 * --db defaults to the old instance named in infra/lib/config.ts (legacy.databaseInstanceId).
 */
import { RDSClient } from "@aws-sdk/client-rds";
import { prodConfig } from "../lib/config";
import { rdsApi } from "./rds-api";
import { takeSnapshot } from "./snapshot-core";

const USAGE =
  "Usage: npm run snapshot -- --label <safety|rehearsal|final> [--db <instance id>] [--no-copy]\n" +
  `  --db defaults to ${prodConfig.legacy.databaseInstanceId}`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const db = arg("--db") ?? prodConfig.legacy.databaseInstanceId;
  const label = arg("--label");
  if (!label) {
    console.error(USAGE);
    process.exit(2);
  }
  const copy = !process.argv.includes("--no-copy");
  console.log(`Snapshotting ${db} in ${prodConfig.region} (label ${label}, ${copy ? "with" : "without"} encrypted copy). This takes several minutes.`);
  const result = await takeSnapshot(rdsApi(new RDSClient({ region: prodConfig.region })), {
    dbInstanceId: db,
    label,
    copy,
    now: new Date(),
  });
  console.log(`Snapshot: ${result.snapshotId}`);
  console.log(`Engine version: ${result.engineVersion}, storage ${result.allocatedStorageGb} GB`);
  if (result.copyId) {
    console.log(`Set dbEngineVersion in infra/lib/config.ts to "${result.engineVersion}" if it differs (a restore cannot go backwards).`);
    console.log("Encrypted copy, put this in snapshotIdentifier in infra/lib/config.ts:");
    console.log(result.copyId);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
