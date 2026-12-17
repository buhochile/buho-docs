import { Duration, RemovalPolicy } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as rds from "aws-cdk-lib/aws-rds";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { DocsConfig } from "./config";

export interface DatabaseProps {
  config: DocsConfig;
  vpc: ec2.IVpc;
}

/**
 * Every ASCII punctuation character except the underscore, and the space: the generated password is letters,
 * digits and underscores. The underscore must stay: Secrets Manager requires one character of each included
 * type, so excluding all punctuation fails with "All characters of the desired type have been excluded".
 * An underscore needs no escaping in a URL, in the shell command or in an RDS master password.
 */
const PASSWORD_EXCLUDED_CHARACTERS = "!\"#$%&'()*+,-./:;<=>?@[\\]^`{|}~ ";

/**
 * Docmost's Postgres database, restored from the encrypted snapshot copy named in the config.
 * Encryption is inherited from the snapshot (CloudFormation refuses to set it on a restore), so the
 * snapshot script makes an encrypted copy and the deploy guide checks StorageEncrypted afterwards.
 * The password is generated into Secrets Manager; nobody handles it. It has only letters, digits and
 * underscores because the container command puts it inside a connection URL, and the app expands `$` in
 * environment values.
 */
export class Database extends Construct {
  public readonly instance: rds.DatabaseInstanceFromSnapshot;
  public readonly secret: secretsmanager.ISecret;

  constructor(scope: Construct, id: string, props: DatabaseProps) {
    super(scope, id);
    const { config, vpc } = props;
    const final = config.databaseMode === "final";
    const removalPolicy = final ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    // Postgres 16 at the exact minor version of the snapshot; a restore cannot go backwards.
    const engine = rds.DatabaseInstanceEngine.postgres({
      version: rds.PostgresEngineVersion.of(config.dbEngineVersion, "16"),
    });

    // The app connects without TLS, and Postgres 16 on RDS enforces it by default. Changing the app's
    // connection is not part of this move, so the parameter group turns the enforcement off.
    const parameterGroup = new rds.ParameterGroup(this, "Parameters", {
      engine,
      description: `${config.project} postgres 16: TLS not enforced (the app connects without it)`,
      parameters: { "rds.force_ssl": "0" },
      removalPolicy,
    });

    this.instance = new rds.DatabaseInstanceFromSnapshot(this, "Instance", {
      snapshotIdentifier: config.snapshotIdentifier,
      engine,
      instanceType: new ec2.InstanceType(config.dbInstanceClass),
      allocatedStorage: config.dbStorageGb,
      storageType: rds.StorageType.GP3,
      // The username must match the snapshot's master user; only the password is new.
      credentials: rds.SnapshotCredentials.fromGeneratedSecret(config.dbUser, {
        excludeCharacters: PASSWORD_EXCLUDED_CHARACTERS,
      }),
      parameterGroup,
      vpc,
      // The default VPC's public subnets; the small isolated subnets there belong to another project.
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      publiclyAccessible: false,
      port: config.dbPort,
      backupRetention: Duration.days(7),
      autoMinorVersionUpgrade: true,
      deletionProtection: final,
      removalPolicy,
    });

    // Keep the password secret as long as the retained database: without it nobody could connect.
    // (instance.secret is the attachment; the generated secret itself is the instance's "Secret" child.)
    const generated = this.instance.node.findChild("Secret") as secretsmanager.Secret;
    generated.applyRemovalPolicy(removalPolicy);
    this.secret = this.instance.secret!;
  }
}
