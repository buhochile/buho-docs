import { SECRETS, parameterName } from "../lib/secrets";

export interface CopyDeps {
  accountId(): Promise<string>;
  /** Value of one environment variable of the live (old) task definition, or undefined when it is not set. */
  getSourceValue(envName: string): Promise<string | undefined>;
  /** Decrypted value and type of an SSM parameter, or undefined when it does not exist. */
  getParameter(name: string): Promise<{ value: string; type: string } | undefined>;
  putSecureString(name: string, value: string): Promise<void>;
  log(line: string): void;
}

export interface CopyOptions {
  project: string;
  environment: string;
  expectedAccount: string;
  dryRun: boolean;
}

export interface CopyResult {
  copied: string[];
  unchanged: string[];
}

/**
 * Copies APP_SECRET and SMTP_PASSWORD from the old task definition, where they sit in plain text, to SSM
 * SecureString parameters. APP_SECRET must keep its value: it signs the login tokens. The source is asked for
 * these two variables and no other, so the database URL and the S3 key never enter this process.
 * Values are held in memory only and are never logged or put in error messages; output names parameters,
 * nothing else. Safe to re-run.
 */
export async function copySecrets(deps: CopyDeps, opts: CopyOptions): Promise<CopyResult> {
  const account = await deps.accountId();
  if (account !== opts.expectedAccount) {
    throw new Error(`Refusing to run: AWS account is ${account}, expected ${opts.expectedAccount}.`);
  }

  // Read and validate every source first, so a problem stops the run before any write.
  const plan: { name: string; value: string; existing?: string }[] = [];
  for (const { envName } of SECRETS) {
    const value = await deps.getSourceValue(envName);
    if (value === undefined || value === "") {
      throw new Error(`Source variable ${envName} is missing or empty in the old task definition. Nothing was written.`);
    }
    const name = parameterName(opts, envName);
    // A parameter of another type could hold the value in plain text, and a match on its
    // value would otherwise be reported as done. Never overwrite it silently; name it and stop.
    const existing = await deps.getParameter(name);
    if (existing && existing.type !== "SecureString") {
      throw new Error(`Destination ${name} exists as type ${existing.type}, not SecureString. Nothing was written.`);
    }
    plan.push({ name, value, existing: existing?.value });
  }

  const result: CopyResult = { copied: [], unchanged: [] };
  if (opts.dryRun) deps.log("Dry run: nothing will be written.");
  for (const { name, value, existing } of plan) {
    if (existing === value) {
      result.unchanged.push(name);
      deps.log(`unchanged ${name}`);
      continue;
    }
    if (!opts.dryRun) await deps.putSecureString(name, value);
    result.copied.push(name);
    deps.log(`${opts.dryRun ? "would copy" : "copied"} ${name}`);
  }
  return result;
}
