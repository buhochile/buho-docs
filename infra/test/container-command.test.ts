import { spawnSync } from "child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { delimiter, join } from "path";
import { DATABASE_URL_COMMAND } from "../lib/container-command";
import { SECRETS, parameterName } from "../lib/secrets";

describe("secrets", () => {
  it("are APP_SECRET and SMTP_PASSWORD, in SSM under /buho-docs/prod/<NAME>", () => {
    expect(SECRETS.map((s) => s.envName)).toEqual(["APP_SECRET", "SMTP_PASSWORD"]);
    const config = { project: "buho-docs", environment: "prod" };
    expect(parameterName(config, "APP_SECRET")).toBe("/buho-docs/prod/APP_SECRET");
    expect(parameterName(config, "SMTP_PASSWORD")).toBe("/buho-docs/prod/SMTP_PASSWORD");
  });
});

/** sh on Linux CI; on Windows the one that ships with Git. Fails loudly if there is none. */
function findShell(): string {
  const candidates = ["sh", "bash", "C:\\Program Files\\Git\\usr\\bin\\sh.exe", "C:\\Program Files\\Git\\bin\\sh.exe"];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["-c", "exit 0"]);
    if (!probe.error && probe.status === 0) return candidate;
  }
  throw new Error(`No POSIX shell found (tried ${candidates.join(", ")}); install Git for Windows or run on Linux.`);
}

describe("DATABASE_URL command", () => {
  const PASSWORD = "Sampl3Pass9xYz";
  let dir: string;
  let out: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "docs-command-"));
    out = join(dir, "seen.txt");
    // A stand-in for node: records the connection URL and the arguments it was started with. It writes to a
    // file, not to the terminal, so the test can tell whether the command itself printed the URL.
    const stub = join(dir, "node");
    writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n%s\\n' "$DATABASE_URL" "$*" > "${out.replace(/\\/g, "/")}"\n`);
    chmodSync(stub, 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (env: Record<string, string>) => {
    const [shell, flag, script] = [findShell(), ...DATABASE_URL_COMMAND.slice(1)];
    return spawnSync(shell, [flag, script], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, ...env },
    });
  };
  const sample = {
    DB_USER: "docmost",
    DB_PASSWORD: PASSWORD,
    DB_HOST: "db.example.internal",
    DB_PORT: "5432",
    DB_NAME: "docmost",
  };

  it("is a shell command that ends by replacing the shell with `node dist/main`", () => {
    expect(DATABASE_URL_COMMAND[0]).toBe("sh");
    expect(DATABASE_URL_COMMAND[1]).toBe("-c");
    expect(DATABASE_URL_COMMAND).toHaveLength(3);
    expect(DATABASE_URL_COMMAND[2].trim()).toMatch(/exec node dist\/main$/);
  });

  it("builds the connection URL from the five values and starts the app", () => {
    const result = run(sample);
    expect(result.status).toBe(0);
    expect(existsSync(out)).toBe(true);
    const [url, args] = readFileSync(out, "utf8").split("\n");
    expect(url).toBe(`postgresql://docmost:${PASSWORD}@db.example.internal:5432/docmost`);
    expect(args).toBe("dist/main");
  });

  it("does not print the URL or the password, on either stream", () => {
    const result = run(sample);
    expect(result.stdout + result.stderr).not.toContain(PASSWORD);
    expect(result.stdout + result.stderr).not.toContain("postgresql://");
  });

  it("keeps a value with spaces or shell characters in one piece instead of running it", () => {
    // Not a value the stack produces (the password has no punctuation), but the command must not turn a
    // surprise into code execution.
    const result = run({ ...sample, DB_NAME: "my db; echo INJECTED" });
    expect(result.stdout).not.toContain("INJECTED");
    const [url] = readFileSync(out, "utf8").split("\n");
    expect(url).toBe(`postgresql://docmost:${PASSWORD}@db.example.internal:5432/my db; echo INJECTED`);
  });
});
