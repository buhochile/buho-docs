import { RdsApi, snapshotNames, takeSnapshot } from "../scripts/snapshot-core";

const NOW = new Date("2026-12-14T15:07:00Z");

function fakeRds(overrides: { encrypted?: boolean } = {}) {
  const calls: string[] = [];
  const api: RdsApi = {
    createSnapshot: async (db, id) => void calls.push(`create ${db} ${id}`),
    copySnapshotEncrypted: async (src, dst, key) => void calls.push(`copy ${src} ${dst} ${key}`),
    waitAvailable: async (id) => void calls.push(`wait ${id}`),
    describeSnapshot: async (id) => {
      calls.push(`describe ${id}`);
      return { encrypted: overrides.encrypted ?? id.endsWith("-enc"), engineVersion: "16.13", allocatedStorageGb: 20 };
    },
  };
  return { api, calls };
}

describe("snapshotNames", () => {
  it("builds buho-docs-<label>-<YYYYMMDD-HHMM> and the -enc copy", () => {
    expect(snapshotNames("rehearsal", NOW)).toEqual({
      snapshotId: "buho-docs-rehearsal-20261214-1507",
      copyId: "buho-docs-rehearsal-20261214-1507-enc",
    });
  });

  it("pads single-digit months, days, hours and minutes", () => {
    expect(snapshotNames("safety", new Date("2027-01-02T03:04:00Z")).snapshotId).toBe("buho-docs-safety-20270102-0304");
  });

  it("rejects labels that are not lowercase letters, digits and single hyphens", () => {
    expect(() => snapshotNames("Bad Label", NOW)).toThrow(/label/);
    expect(() => snapshotNames("", NOW)).toThrow(/label/);
    expect(() => snapshotNames("a--b", NOW)).toThrow(/label/);
  });
});

describe("takeSnapshot", () => {
  it("snapshots, waits, copies with the aws/rds key, waits, then checks the copy", async () => {
    const { api, calls } = fakeRds();
    const result = await takeSnapshot(api, {
      dbInstanceId: "buho-docs-postgres-prod9576f2b",
      label: "rehearsal",
      copy: true,
      now: NOW,
    });
    expect(calls).toEqual([
      "create buho-docs-postgres-prod9576f2b buho-docs-rehearsal-20261214-1507",
      "wait buho-docs-rehearsal-20261214-1507",
      "copy buho-docs-rehearsal-20261214-1507 buho-docs-rehearsal-20261214-1507-enc alias/aws/rds",
      "wait buho-docs-rehearsal-20261214-1507-enc",
      "describe buho-docs-rehearsal-20261214-1507-enc",
    ]);
    expect(result).toEqual({
      snapshotId: "buho-docs-rehearsal-20261214-1507",
      copyId: "buho-docs-rehearsal-20261214-1507-enc",
      engineVersion: "16.13",
      allocatedStorageGb: 20,
    });
  });

  it("makes no copy for a safety snapshot", async () => {
    const { api, calls } = fakeRds();
    const result = await takeSnapshot(api, { dbInstanceId: "old-db", label: "safety", copy: false, now: NOW });
    expect(calls).toEqual([
      "create old-db buho-docs-safety-20261214-1507",
      "wait buho-docs-safety-20261214-1507",
      "describe buho-docs-safety-20261214-1507",
    ]);
    expect(result.copyId).toBeUndefined();
    expect(result.engineVersion).toBe("16.13");
  });

  it("aborts when the copy is not encrypted, so an unencrypted database can never be restored from it", async () => {
    const { api } = fakeRds({ encrypted: false });
    await expect(takeSnapshot(api, { dbInstanceId: "old-db", label: "final", copy: true, now: NOW })).rejects.toThrow(
      /not encrypted/,
    );
  });

  it("does not copy when the snapshot itself fails", async () => {
    const { api, calls } = fakeRds();
    api.waitAvailable = async () => {
      throw new Error("timed out");
    };
    await expect(takeSnapshot(api, { dbInstanceId: "old-db", label: "final", copy: true, now: NOW })).rejects.toThrow(
      /timed out/,
    );
    expect(calls.some((c) => c.startsWith("copy"))).toBe(false);
  });
});
