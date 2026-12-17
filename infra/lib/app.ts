import { App, AppProps } from "aws-cdk-lib";
import { DocsConfig, prodConfig } from "./config";
import { DocsStack } from "./docs-stack";

/** Builds the app exactly as `cdk` runs it; tests use this too. */
export function createApp(config: DocsConfig = prodConfig, props?: AppProps) {
  const app = new App(props);
  const stack = new DocsStack(app, `${config.project}-${config.environment}`, {
    config,
    env: { account: config.account, region: config.region },
    // The stack owns the live DNS record and the database after cutover; it must not be deleted by accident.
    terminationProtection: true,
  });
  return { app, stack };
}
