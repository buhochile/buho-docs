import { Stack, StackProps } from "aws-cdk-lib";
import { Construct } from "constructs";
import { DocsConfig } from "./config";

export interface DocsStackProps extends StackProps {
  config: DocsConfig;
}

export class DocsStack extends Stack {
  constructor(scope: Construct, id: string, props: DocsStackProps) {
    super(scope, id, props);
  }
}
