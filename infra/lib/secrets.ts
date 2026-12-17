import { DocsConfig } from "./config";

export interface SecretSpec {
  /** Environment variable the container receives. */
  envName: string;
}

/**
 * The two secrets held in SSM Parameter Store as SecureString. The stack refers to them by name; it does not own
 * them (a value in a template is a leak). `infra/scripts/copy-secrets.ts` puts the live values there.
 * The database password is not here: CDK generates it into Secrets Manager.
 */
export const SECRETS: readonly SecretSpec[] = [{ envName: "APP_SECRET" }, { envName: "SMTP_PASSWORD" }];

/** SSM parameter holding one secret: /<project>/<env>/<ENV_VAR_NAME>. */
export const parameterName = (config: Pick<DocsConfig, "project" | "environment">, envName: string): string =>
  `/${config.project}/${config.environment}/${envName}`;
