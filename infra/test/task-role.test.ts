import { synthStack } from "./helpers";

const { template } = synthStack();
const json = template.toJSON();

type Statement = { Effect: string; Action: string | string[]; Resource: unknown };

const actions = (s: Statement) => ([] as string[]).concat(s.Action);

/** Statements of every policy attached to the role that the task definition names under `property`. */
function statementsOf(property: "TaskRoleArn" | "ExecutionRoleArn"): { roleId: string; statements: Statement[] } {
  const [taskDef] = Object.values(template.findResources("AWS::ECS::TaskDefinition"));
  const roleId = taskDef.Properties[property]["Fn::GetAtt"][0] as string;
  const role = json.Resources[roleId];
  // No managed policies and no inline policies on the role itself: everything is in the policies below.
  expect(role.Properties.ManagedPolicyArns).toBeUndefined();
  expect(role.Properties.Policies).toBeUndefined();
  const attached = Object.values(template.findResources("AWS::IAM::Policy")).filter((policy) =>
    (policy.Properties.Roles as { Ref: string }[]).some((r) => r.Ref === roleId),
  );
  const statements = attached.flatMap((policy) => policy.Properties.PolicyDocument.Statement) as Statement[];
  expect(statements.length).toBeGreaterThan(0);
  expect(statements.every((s) => s.Effect === "Allow")).toBe(true);
  return { roleId, statements };
}

describe("task role", () => {
  const { statements } = statementsOf("TaskRoleArn");
  const bucketId = Object.keys(template.findResources("AWS::S3::Bucket"))[0];
  const s3 = statements.filter((s) => actions(s).some((a) => a.startsWith("s3:")));

  it("may use the new bucket and nothing else in S3", () => {
    const all = s3.flatMap(actions).sort();
    expect(all).toEqual(["s3:AbortMultipartUpload", "s3:DeleteObject", "s3:GetObject", "s3:ListBucket", "s3:PutObject"]);
    for (const s of s3) {
      expect(JSON.stringify(s.Resource)).toContain(bucketId);
      expect(JSON.stringify(s.Resource)).not.toBe('"*"');
    }
  });

  it("lists the bucket itself, and reads, writes and deletes only its objects", () => {
    const list = s3.find((s) => actions(s).includes("s3:ListBucket"))!;
    expect(actions(list)).toEqual(["s3:ListBucket"]);
    expect(JSON.stringify(list.Resource)).not.toContain("/*");
    const objects = s3.find((s) => actions(s).includes("s3:GetObject"))!;
    expect(actions(objects).sort()).toEqual(["s3:AbortMultipartUpload", "s3:DeleteObject", "s3:GetObject", "s3:PutObject"]);
    expect(JSON.stringify(objects.Resource)).toContain("/*");
  });

  it("has otherwise only the ECS Exec permissions CDK adds", () => {
    const rest = statements.filter((s) => !s3.includes(s)).flatMap(actions).sort();
    expect(rest).toEqual([
      "logs:CreateLogStream",
      "logs:DescribeLogGroups",
      "logs:DescribeLogStreams",
      "logs:PutLogEvents",
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel",
    ]);
  });

  it("has no IAM user or access key beside it", () => {
    expect(Object.keys(template.findResources("AWS::IAM::User"))).toEqual([]);
    expect(Object.keys(template.findResources("AWS::IAM::AccessKey"))).toEqual([]);
  });
});

describe("execution role", () => {
  const { statements } = statementsOf("ExecutionRoleArn");

  it("pulls the image, writes logs, and reads only the two SSM secrets and the database secret", () => {
    // CDK's read grant on an SSM parameter or a secret is these actions, on those resources only.
    expect([...new Set(statements.flatMap(actions))].sort()).toEqual([
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:GetAuthorizationToken",
      "ecr:GetDownloadUrlForLayer",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "secretsmanager:DescribeSecret",
      "secretsmanager:GetSecretValue",
      "ssm:DescribeParameters",
      "ssm:GetParameter",
      "ssm:GetParameterHistory",
      "ssm:GetParameters",
    ]);
  });

  it("reads exactly /buho-docs/prod/APP_SECRET and /buho-docs/prod/SMTP_PASSWORD from SSM", () => {
    const ssm = statements.filter((s) => actions(s).some((a) => a.startsWith("ssm:")));
    const resources = ssm.flatMap((s) => ([] as unknown[]).concat(s.Resource)).map((r) => JSON.stringify(r));
    expect(resources).toHaveLength(2);
    expect(resources.some((r) => r.includes("parameter/buho-docs/prod/APP_SECRET"))).toBe(true);
    expect(resources.some((r) => r.includes("parameter/buho-docs/prod/SMTP_PASSWORD"))).toBe(true);
  });

  it("reads one Secrets Manager secret, the database's, and has no wildcard except the ECR login token", () => {
    const sm = statements.find((s) => actions(s).includes("secretsmanager:GetSecretValue"))!;
    expect(([] as unknown[]).concat(sm.Resource)).toHaveLength(1);
    const wild = statements.filter((s) => JSON.stringify(s.Resource) === '"*"').flatMap(actions);
    expect(wild).toEqual(["ecr:GetAuthorizationToken"]);
  });
});
