import {
  CopyDBSnapshotCommand,
  CreateDBSnapshotCommand,
  DescribeDBSnapshotsCommand,
  RDSClient,
  waitUntilDBSnapshotAvailable,
} from "@aws-sdk/client-rds";
import { RdsApi } from "./snapshot-core";

const MAX_WAIT_SECONDS = 20 * 60;

/** RdsApi over the AWS SDK, using whatever credentials the client has. */
export function rdsApi(client: RDSClient): RdsApi {
  return {
    createSnapshot: async (dbInstanceId, snapshotId) => {
      await client.send(new CreateDBSnapshotCommand({ DBInstanceIdentifier: dbInstanceId, DBSnapshotIdentifier: snapshotId }));
    },
    copySnapshotEncrypted: async (sourceId, targetId, kmsKeyId) => {
      await client.send(
        new CopyDBSnapshotCommand({
          SourceDBSnapshotIdentifier: sourceId,
          TargetDBSnapshotIdentifier: targetId,
          KmsKeyId: kmsKeyId,
        }),
      );
    },
    waitAvailable: async (snapshotId) => {
      await waitUntilDBSnapshotAvailable(
        { client, maxWaitTime: MAX_WAIT_SECONDS },
        { DBSnapshotIdentifier: snapshotId },
      );
    },
    describeSnapshot: async (snapshotId) => {
      const { DBSnapshots } = await client.send(new DescribeDBSnapshotsCommand({ DBSnapshotIdentifier: snapshotId }));
      const s = DBSnapshots?.[0];
      if (!s) throw new Error(`Snapshot ${snapshotId} not found`);
      return {
        encrypted: s.Encrypted === true,
        engineVersion: s.EngineVersion ?? "unknown",
        allocatedStorageGb: s.AllocatedStorage ?? 0,
      };
    },
  };
}
