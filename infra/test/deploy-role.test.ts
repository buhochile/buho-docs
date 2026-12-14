import { synthStack } from "./helpers";

const { template } = synthStack();
const ROLE_NAME = "buho-docs-github-deploy";
const ACCOUNT = "844907194222";

const deployRole = () => {
  const roles = Object.entries(template.findResources("AWS::IAM::Role")).filter(
    ([, r]) => r.Properties.RoleName === ROLE_NAME,
  );
  expect(roles).toHaveLength(1);
  return { id: roles[0][0], role: roles[0][1] };
};

/** Statements of the inline policies attached to the deploy role. */
const policyStatements = () => {
  const { id } = deployRole();
  return Object.values(template.findResources("AWS::IAM::Policy"))
    .filter((p) => p.Properties.Roles?.some((r: { Ref: string }) => r.Ref === id))
    .flatMap((p) => p.Properties.PolicyDocument.Statement) as { Effect: string; Action: string | string[]; Resource: unknown }[];
};
const actions = (s: { Action: string | string[] }) => ([] as string[]).concat(s.Action);

describe("GitHub deploy role", () => {
  it("is trusted only through GitHub OIDC, for this repo's main branch", () => {
    // The repository is public: the trust must name exactly one subject, not a pattern.
    const statements = deployRole().role.Properties.AssumeRolePolicyDocument.Statement;
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatchObject({
      Effect: "Allow",
      Action: "sts:AssumeRoleWithWebIdentity",
      Principal: { Federated: `arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com` },
      Condition: {
        StringEquals: {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:buhochile/buho-docs:ref:refs/heads/main",
        },
      },
    });
    expect(Object.keys(statements[0].Condition)).toEqual(["StringEquals"]);
    expect(JSON.stringify(statements[0].Condition)).not.toContain("*");
  });

  it("reuses the account's existing GitHub OIDC provider instead of creating one", () => {
    expect(Object.keys(template.findResources("Custom::AWSCDKOpenIdConnectProvider"))).toEqual([]);
    expect(Object.keys(template.findResources("AWS::IAM::OIDCProvider"))).toEqual([]);
  });

  it("can assume the four CDK bootstrap roles, and nothing else", () => {
    const all = policyStatements();
    expect(all).toHaveLength(1);
    expect(all[0].Effect).toBe("Allow");
    expect(actions(all[0])).toEqual(["sts:AssumeRole"]);
    expect((all[0].Resource as unknown[]).map((r) => JSON.stringify(r)).sort()).toEqual(
      ["deploy", "file-publishing", "image-publishing", "lookup"]
        .map((kind) => JSON.stringify(`arn:aws:iam::${ACCOUNT}:role/cdk-hnb659fds-${kind}-role-${ACCOUNT}-us-east-1`))
        .sort(),
    );
  });

  it("has no managed policies", () => {
    expect(deployRole().role.Properties.ManagedPolicyArns).toBeUndefined();
  });
});
