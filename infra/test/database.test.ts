import { readFileSync } from "fs";
import { join } from "path";
import { Annotations, Match, Template } from "aws-cdk-lib/assertions";
import { createApp } from "../lib/app";
import { SNAPSHOT_PLACEHOLDER, prodConfig } from "../lib/config";
import { synthStack } from "./helpers";

const FINAL = { databaseMode: "final", snapshotIdentifier: "buho-docs-test-final-enc" } as const;
const REHEARSAL = { databaseMode: "rehearsal", snapshotIdentifier: "buho-docs-test-rehearsal-enc" } as const;

const instances = (t: Template) => Object.values(t.findResources("AWS::RDS::DBInstance"));

describe("database", () => {
  it("is created from the configured snapshot", () => {
    const { template } = synthStack(REHEARSAL);
    template.resourceCountIs("AWS::RDS::DBInstance", 1);
    template.hasResourceProperties("AWS::RDS::DBInstance", {
      DBSnapshotIdentifier: "buho-docs-test-rehearsal-enc",
    });
  });

  it("fails if the database loses its snapshot identifier", () => {
    for (const mode of [REHEARSAL, FINAL]) {
      const { template } = synthStack(mode);
      const [db] = instances(template);
      expect(instances(template)).toHaveLength(1);
      expect(typeof db.Properties.DBSnapshotIdentifier).toBe("string");
      expect(db.Properties.DBSnapshotIdentifier.length).toBeGreaterThan(0);
    }
    expect(() => synthStack({ snapshotIdentifier: "" })).toThrow(/must not be empty/);
  });

  it("is not public, with 7 days of backups, minor upgrades, gp3 20 GB db.t3.micro postgres 16.13", () => {
    const { template } = synthStack(FINAL);
    template.hasResourceProperties("AWS::RDS::DBInstance", {
      PubliclyAccessible: false,
      BackupRetentionPeriod: 7,
      AutoMinorVersionUpgrade: true,
      StorageType: "gp3",
      AllocatedStorage: "20",
      DBInstanceClass: "db.t3.micro",
      Engine: "postgres",
      EngineVersion: "16.13",
    });
  });

  it("never overrides the encryption inherited from the snapshot", () => {
    // CloudFormation refuses an explicit value when restoring from a snapshot; the copy is encrypted
    // by the snapshot script and checked after deploy (docs/CDK_DEPLOYMENT.md).
    const [db] = instances(synthStack(FINAL).template);
    expect([undefined, true]).toContain(db.Properties.StorageEncrypted);
  });

  it("has a generated instance name and a parameter group that only turns TLS enforcement off", () => {
    const { template } = synthStack(FINAL);
    const [db] = instances(template);
    expect(db.Properties.DBInstanceIdentifier).toBeUndefined();
    template.resourceCountIs("AWS::RDS::DBParameterGroup", 1);
    template.hasResourceProperties("AWS::RDS::DBParameterGroup", {
      Family: "postgres16",
      // The app connects without TLS today; log_statement=all is deliberately gone.
      Parameters: { "rds.force_ssl": "0" },
    });
    expect(db.Properties.DBParameterGroupName).toBeDefined();
  });

  it("is protected and retained in final mode", () => {
    const { template } = synthStack(FINAL);
    const [db] = instances(template);
    expect(db.Properties.DeletionProtection).toBe(true);
    expect(db.DeletionPolicy).toBe("Retain");
    expect(db.UpdateReplacePolicy).toBe("Retain");
    const [secret] = Object.values(template.findResources("AWS::SecretsManager::Secret"));
    expect(secret.DeletionPolicy).toBe("Retain");
  });

  it("is disposable in rehearsal mode", () => {
    const { template } = synthStack(REHEARSAL);
    const [db] = instances(template);
    expect(db.Properties.DeletionProtection).toBe(false);
    expect(db.DeletionPolicy).toBe("Delete");
    expect(db.UpdateReplacePolicy).toBe("Delete");
  });

  it("generates the password into Secrets Manager and never writes one", () => {
    const { template } = synthStack(FINAL);
    template.hasResourceProperties("AWS::SecretsManager::Secret", {
      GenerateSecretString: Match.objectLike({
        SecretStringTemplate: Match.stringLikeRegexp('"username":\\s*"docmost"'),
        GenerateStringKey: "password",
      }),
    });
    const [db] = instances(template);
    expect(JSON.stringify(db.Properties.MasterUserPassword)).toContain("{{resolve:secretsmanager:");
    expect(typeof db.Properties.MasterUserPassword).not.toBe("string");
  });

  it("generates a password of letters, digits and underscores only, so it is safe inside a DATABASE_URL", () => {
    const { template } = synthStack(FINAL);
    const [secret] = Object.values(template.findResources("AWS::SecretsManager::Secret"));
    const generate = secret.Properties.GenerateSecretString;
    const excluded: string = generate.ExcludeCharacters;
    // Every other punctuation character and the space is excluded; the underscore is URL-safe and stays.
    for (const ch of "!\"#$%&'()*+,-./:;<=>?@[\\]^`{|}~ ") expect(excluded).toContain(ch);
    // Secrets Manager requires one character of each included type: excluding the whole punctuation type
    // ("All characters of the desired type have been excluded") makes the secret fail to create.
    expect(excluded).not.toContain("_");
    expect(generate.ExcludePunctuation).not.toBe(true);
  });

  it("places the database in the default VPC's public subnets only, across at least two zones", () => {
    const context = JSON.parse(readFileSync(join(__dirname, "..", "cdk.context.json"), "utf8"));
    const { app } = createApp(
      { ...prodConfig, snapshotIdentifier: "buho-docs-test-rehearsal-enc" },
      { context: { ...context, "aws:cdk:disable-asset-staging": true, "aws:cdk:bundling-stacks": [] } },
    );
    const stack = app.node.children.find((c) => c.node.id === "buho-docs-prod") as never;
    const template = Template.fromStack(stack);
    const publicIds = [
      "subnet-0aefd6571ed27dbf5",
      "subnet-0e5d3834ea78cd23d",
      "subnet-0c5c18f9b19595f91",
      "subnet-033e4ee6255c80ad7",
      "subnet-02ac43bdae903b53f",
      "subnet-0ea8190e6c53cf7b6",
    ];
    const [group] = Object.values(template.findResources("AWS::RDS::DBSubnetGroup"));
    const ids: string[] = group.Properties.SubnetIds;
    expect(ids.length).toBeGreaterThanOrEqual(2);
    for (const id of ids) expect(publicIds).toContain(id);
  });
});

describe("snapshot placeholder", () => {
  it("warns while the snapshot is the placeholder", () => {
    const { stack } = synthStack({ snapshotIdentifier: SNAPSHOT_PLACEHOLDER });
    Annotations.fromStack(stack).hasWarning("*", Match.stringLikeRegexp("PLACEHOLDER"));
  });

  it("does not warn with a real identifier", () => {
    const { stack } = synthStack(REHEARSAL);
    Annotations.fromStack(stack).hasNoWarning("*", Match.stringLikeRegexp("PLACEHOLDER"));
  });
});
