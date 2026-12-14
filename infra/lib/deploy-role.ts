import * as iam from "aws-cdk-lib/aws-iam";
import { Construct } from "constructs";
import { DocsConfig } from "./config";

export interface DeployRoleProps {
  config: DocsConfig;
  account: string;
  region: string;
}

/**
 * Role for the GitHub Actions deploy workflow: OIDC only, this repo's main branch only. It can assume the CDK
 * bootstrap roles (as the deployer does today) and nothing else. The repository is public, so the trust names
 * exactly one subject, with no wildcard. The account's existing GitHub OIDC provider is reused, not created.
 * Treat write access to the branch as production access: the bootstrap roles run CloudFormation with
 * administrator rights.
 */
export function createDeployRole(scope: Construct, props: DeployRoleProps): iam.Role {
  const { config, account, region } = props;
  const oidc = iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(
    scope,
    "GithubOidc",
    `arn:aws:iam::${account}:oidc-provider/token.actions.githubusercontent.com`,
  );
  const role = new iam.Role(scope, "GithubDeployRole", {
    roleName: `${config.project}-github-deploy`,
    assumedBy: new iam.OpenIdConnectPrincipal(oidc, {
      StringEquals: {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": `repo:${config.githubRepo}:ref:refs/heads/${config.githubBranch}`,
      },
    }),
  });
  role.addToPolicy(
    new iam.PolicyStatement({
      actions: ["sts:AssumeRole"],
      resources: ["deploy", "file-publishing", "image-publishing", "lookup"].map(
        (kind) => `arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-role-${account}-${region}`,
      ),
    }),
  );
  return role;
}
