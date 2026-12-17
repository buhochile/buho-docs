/**
 * Copies APP_SECRET and SMTP_PASSWORD from the live (old, Pulumi-made) ECS task definition to SSM SecureString
 * parameters /buho-docs/prod/<NAME>. Prints parameter names only. Uses the default AWS credentials.
 * Usage: npm run copy-secrets [-- --dry-run]
 *
 * Reads the old task definition (a read) and WRITES SSM parameters (a write): run it for real only with Dan's
 * go-ahead, as the migration steps say. Never run it with a flag or a wrapper that echoes values.
 */
import { DescribeServicesCommand, DescribeTaskDefinitionCommand, ECSClient } from "@aws-sdk/client-ecs";
import { GetParameterCommand, ParameterNotFound, PutParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { prodConfig } from "../lib/config";
import { SECRETS } from "../lib/secrets";
import { CopyDeps, copySecrets } from "./copy-secrets-core";

const region = prodConfig.region;
const ecs = new ECSClient({ region });
const ssm = new SSMClient({ region });
const sts = new STSClient({ region });

/** Only the variables to copy are kept from the task definition; everything else is dropped at once. */
async function readSourceValues(): Promise<Map<string, string>> {
  const { clusterName, serviceName } = prodConfig.legacy;
  const { services } = await ecs.send(new DescribeServicesCommand({ cluster: clusterName, services: [serviceName] }));
  const taskDefinition = services?.[0]?.taskDefinition;
  if (!taskDefinition) throw new Error(`Could not find the task definition of service ${serviceName}`);
  const { taskDefinition: td } = await ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition }));
  const wanted = new Set(SECRETS.map((s) => s.envName));
  const kept = new Map<string, string>();
  for (const { name, value } of td?.containerDefinitions?.[0]?.environment ?? []) {
    if (name && value !== undefined && wanted.has(name)) kept.set(name, value);
  }
  return kept;
}

const accountId = async () => (await sts.send(new GetCallerIdentityCommand({}))).Account ?? "unknown";

async function main() {
  // Check the account before the old task definition is read, so a wrong account never loads its secrets.
  // copySecrets checks again; that guard stays.
  const account = await accountId();
  if (account !== prodConfig.account) {
    throw new Error(`Refusing to run: AWS account is ${account}, expected ${prodConfig.account}.`);
  }
  const source = await readSourceValues();
  const deps: CopyDeps = {
    accountId,
    getSourceValue: async (envName) => source.get(envName),
    getParameter: async (name) => {
      try {
        const { Parameter } = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
        return Parameter?.Value === undefined ? undefined : { value: Parameter.Value, type: Parameter.Type ?? "unknown" };
      } catch (e) {
        if (e instanceof ParameterNotFound) return undefined;
        throw e;
      }
    },
    putSecureString: async (name, value) => {
      // No KeyId: the default aws/ssm key, like the other projects' /<project>/prod/* parameters.
      await ssm.send(new PutParameterCommand({ Name: name, Value: value, Type: "SecureString", Overwrite: true }));
    },
    log: (line) => console.log(line),
  };
  const { copied, unchanged } = await copySecrets(deps, {
    project: prodConfig.project,
    environment: prodConfig.environment,
    expectedAccount: prodConfig.account,
    dryRun: process.argv.includes("--dry-run"),
  });
  console.log(`Done: ${copied.length} copied, ${unchanged.length} unchanged.`);
}

main().catch((e: Error) => {
  // The name of the error and its message only; messages here never contain a value.
  console.error(`Failed: ${e.name}: ${e.message}`);
  process.exit(1);
});
