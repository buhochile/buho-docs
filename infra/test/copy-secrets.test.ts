import { SECRETS } from "../lib/secrets";
import { CopyDeps, copySecrets } from "../scripts/copy-secrets-core";

const OPTS = { project: "buho-docs", environment: "prod", expectedAccount: "844907194222", dryRun: false };

// Awkward on purpose: trailing newline and spaces, shell and JSON metacharacters.
const valueFor = (envName: string) => `S3cr3t-${envName}$"'\\ \n `;

function fakeDeps(
  overrides: {
    sources?: Record<string, string | undefined>;
    params?: Record<string, string>;
    paramTypes?: Record<string, string>;
    account?: string;
  } = {},
) {
  const sources: Record<string, string | undefined> =
    overrides.sources ?? Object.fromEntries(SECRETS.map((s) => [s.envName, valueFor(s.envName)]));
  const params: Record<string, string> = { ...(overrides.params ?? {}) };
  const logs: string[] = [];
  const reads: string[] = [];
  const writes: string[] = [];
  const deps: CopyDeps = {
    accountId: async () => overrides.account ?? "844907194222",
    getSourceValue: async (envName) => {
      reads.push(envName);
      return sources[envName];
    },
    getParameter: async (name) =>
      name in params ? { value: params[name], type: overrides.paramTypes?.[name] ?? "SecureString" } : undefined,
    putSecureString: async (name, value) => {
      writes.push(name);
      params[name] = value;
    },
    log: (line) => logs.push(line),
  };
  return { deps, params, logs, reads, writes };
}

describe("copySecrets", () => {
  it("copies both to /buho-docs/prod/<NAME> byte-exact", async () => {
    const { deps, params } = fakeDeps();
    const result = await copySecrets(deps, OPTS);
    expect(result.copied).toEqual(["/buho-docs/prod/APP_SECRET", "/buho-docs/prod/SMTP_PASSWORD"]);
    for (const s of SECRETS) {
      expect(params[`/buho-docs/prod/${s.envName}`]).toBe(valueFor(s.envName));
    }
  });

  it("asks the source only for APP_SECRET and SMTP_PASSWORD, never for the database URL or the S3 key", async () => {
    const { deps, reads } = fakeDeps();
    await copySecrets(deps, OPTS);
    expect(reads.sort()).toEqual(["APP_SECRET", "SMTP_PASSWORD"]);
  });

  it("refuses the wrong AWS account before reading any secret", async () => {
    const { deps, reads, writes } = fakeDeps({ account: "111111111111" });
    await expect(copySecrets(deps, OPTS)).rejects.toThrow(/account/i);
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
  ])("aborts before any write when a source value is %s, naming the variable only", async (_label, bad) => {
    const sources: Record<string, string | undefined> = Object.fromEntries(SECRETS.map((s) => [s.envName, valueFor(s.envName)]));
    sources.SMTP_PASSWORD = bad;
    const { deps, writes } = fakeDeps({ sources });
    const error = await copySecrets(deps, OPTS).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("SMTP_PASSWORD");
    expect(writes).toEqual([]);
  });

  it("writes nothing on a second run", async () => {
    const first = fakeDeps();
    await copySecrets(first.deps, OPTS);
    const second = fakeDeps({ params: first.params });
    const result = await copySecrets(second.deps, OPTS);
    expect(second.writes).toEqual([]);
    expect(result.copied).toEqual([]);
    expect(result.unchanged).toHaveLength(2);
  });

  it("overwrites a parameter whose value differs", async () => {
    const { deps, params } = fakeDeps({ params: { "/buho-docs/prod/APP_SECRET": "old" } });
    const result = await copySecrets(deps, OPTS);
    expect(result.copied).toContain("/buho-docs/prod/APP_SECRET");
    expect(params["/buho-docs/prod/APP_SECRET"]).toBe(valueFor("APP_SECRET"));
  });

  it("refuses a destination that is not a SecureString, even when its value matches, before any write", async () => {
    const name = "/buho-docs/prod/APP_SECRET";
    const { deps, writes } = fakeDeps({
      params: { [name]: valueFor("APP_SECRET") },
      paramTypes: { [name]: "String" },
    });
    const error = await copySecrets(deps, OPTS).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(name);
    expect((error as Error).message).toContain("String");
    expect((error as Error).message).not.toContain("S3cr3t-");
    expect(writes).toEqual([]);
  });

  it("dry run writes nothing and reports what would change", async () => {
    const { deps, writes, logs } = fakeDeps();
    const result = await copySecrets(deps, { ...OPTS, dryRun: true });
    expect(writes).toEqual([]);
    expect(result.copied).toHaveLength(2);
    expect(logs.join("\n")).toMatch(/dry run/i);
  });

  it("never puts a secret value into the log or an error message", async () => {
    const ok = fakeDeps();
    await copySecrets(ok.deps, OPTS);
    const sources: Record<string, string | undefined> = Object.fromEntries(SECRETS.map((s) => [s.envName, valueFor(s.envName)]));
    sources.SMTP_PASSWORD = "";
    const bad = fakeDeps({ sources });
    const error = await copySecrets(bad.deps, OPTS).catch((e: Error) => e);
    const everything = [...ok.logs, ...bad.logs, (error as Error).message].join("\n");
    for (const s of SECRETS) expect(everything).not.toContain(`S3cr3t-${s.envName}`);
  });
});
