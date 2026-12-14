import { Annotations, Stack, StackProps } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";
import { DocsConfig, SNAPSHOT_PLACEHOLDER } from "./config";
import { Database } from "./database";

export interface DocsStackProps extends StackProps {
  config: DocsConfig;
}

export class DocsStack extends Stack {
  public readonly vpc: ec2.IVpc;
  public readonly database: Database;

  constructor(scope: Construct, id: string, props: DocsStackProps) {
    super(scope, id, props);
    const { config } = props;

    if (config.snapshotIdentifier === "") {
      throw new Error("snapshotIdentifier must not be empty: removing it replaces the database");
    }
    if (config.snapshotIdentifier === SNAPSHOT_PLACEHOLDER) {
      Annotations.of(this).addWarning(
        "snapshotIdentifier is still the PLACEHOLDER. Do not deploy: run the snapshot script and put the identifier it prints in infra/lib/config.ts.",
      );
    }

    // The account's default VPC. Its /20 subnets are public; the small /25 ones belong to another project.
    this.vpc = ec2.Vpc.fromLookup(this, "Vpc", { vpcId: config.vpcId });

    this.database = new Database(this, "Database", { config, vpc: this.vpc });
  }
}
