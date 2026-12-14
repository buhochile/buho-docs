/**
 * Pure logic for the snapshot script, with the AWS calls behind an interface so tests can fake them.
 * Nothing here reads or handles a database password.
 */

export const KMS_KEY_ALIAS = "alias/aws/rds";

export interface SnapshotInfo {
  encrypted: boolean;
  engineVersion: string;
  allocatedStorageGb: number;
}

export interface RdsApi {
  createSnapshot(dbInstanceId: string, snapshotId: string): Promise<void>;
  copySnapshotEncrypted(sourceId: string, targetId: string, kmsKeyId: string): Promise<void>;
  waitAvailable(snapshotId: string): Promise<void>;
  describeSnapshot(snapshotId: string): Promise<SnapshotInfo>;
}

export interface SnapshotResult {
  snapshotId: string;
  copyId?: string;
  engineVersion: string;
  allocatedStorageGb: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** buho-docs-<label>-<YYYYMMDD-HHMM> (UTC) and the same with an -enc suffix for the encrypted copy. */
export function snapshotNames(label: string, now: Date): { snapshotId: string; copyId: string } {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(label)) {
    throw new Error(`label must be lowercase letters, digits and single hyphens, got "${label}"`);
  }
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
  const snapshotId = `buho-docs-${label}-${stamp}`;
  return { snapshotId, copyId: `${snapshotId}-enc` };
}

/**
 * Snapshot the instance, wait, and (when `copy`) make a copy encrypted with the AWS-managed RDS key,
 * wait, and verify the copy really is encrypted. Aborts if it is not: the stack inherits encryption
 * from the snapshot it restores, so an unencrypted copy would give an unencrypted database.
 */
export async function takeSnapshot(
  api: RdsApi,
  opts: { dbInstanceId: string; label: string; copy: boolean; now: Date },
): Promise<SnapshotResult> {
  const { snapshotId, copyId } = snapshotNames(opts.label, opts.now);
  await api.createSnapshot(opts.dbInstanceId, snapshotId);
  await api.waitAvailable(snapshotId);
  if (!opts.copy) {
    const info = await api.describeSnapshot(snapshotId);
    return { snapshotId, engineVersion: info.engineVersion, allocatedStorageGb: info.allocatedStorageGb };
  }
  await api.copySnapshotEncrypted(snapshotId, copyId, KMS_KEY_ALIAS);
  await api.waitAvailable(copyId);
  const info = await api.describeSnapshot(copyId);
  if (!info.encrypted) throw new Error(`Snapshot copy ${copyId} is not encrypted; do not use it.`);
  return { snapshotId, copyId, engineVersion: info.engineVersion, allocatedStorageGb: info.allocatedStorageGb };
}
