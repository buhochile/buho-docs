import { readFileSync } from "fs";
import { join } from "path";
import { Template } from "aws-cdk-lib/assertions";
import { createApp } from "../lib/app";
import { DocsConfig, prodConfig } from "../lib/config";

/** The committed VPC lookup result, so tests see the real default VPC instead of CDK's dummy one. */
const vpcContext = JSON.parse(readFileSync(join(__dirname, "..", "cdk.context.json"), "utf8"));

export const STACK_NAME = "buho-docs-prod";

/** A snapshot identifier that looks real, so tests do not trip the placeholder warning. */
export const TEST_SNAPSHOT = "buho-docs-test-rehearsal-20261214-1200-enc";

/** Synthesizes the prod stack with optional config overrides, without staging or bundling assets. */
export function synthStack(overrides: Partial<DocsConfig> = {}, context: Record<string, unknown> = {}) {
  // prodConfig holds the placeholder; tests use a real-looking identifier unless they ask for another.
  const config: DocsConfig = { ...prodConfig, snapshotIdentifier: TEST_SNAPSHOT, ...overrides };
  const { app, stack } = createApp(config, {
    context: { ...vpcContext, "aws:cdk:disable-asset-staging": true, "aws:cdk:bundling-stacks": [], ...context },
  });
  return { app, stack, template: Template.fromStack(stack) };
}

/** Name to value map of the first container's plain environment variables. */
export function containerEnv(template: Template): Record<string, unknown> {
  const [taskDef] = Object.values(template.findResources("AWS::ECS::TaskDefinition"));
  const [container] = taskDef.Properties.ContainerDefinitions;
  return Object.fromEntries(container.Environment.map((e: { Name: string; Value: unknown }) => [e.Name, e.Value]));
}

/** The first container definition of the task definition. */
export function firstContainer(template: Template) {
  const [taskDef] = Object.values(template.findResources("AWS::ECS::TaskDefinition"));
  return taskDef.Properties.ContainerDefinitions[0];
}
