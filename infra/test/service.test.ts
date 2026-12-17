import { Match } from "aws-cdk-lib/assertions";
import { DATABASE_URL_COMMAND } from "../lib/container-command";
import { prodConfig } from "../lib/config";
import { containerEnv, firstContainer, synthStack } from "./helpers";

const { template } = synthStack();

describe("container", () => {
  it("is docs-app-prod on port 3000 and starts through the DATABASE_URL command", () => {
    const container = firstContainer(template);
    expect(container.Name).toBe("docs-app-prod");
    expect(container.PortMappings).toEqual([{ ContainerPort: 3000, Protocol: "tcp" }]);
    expect(container.Command).toEqual(DATABASE_URL_COMMAND);
    expect(container.Essential).toBe(true);
  });

  it("has exactly the 21 plain environment variables", () => {
    const env = containerEnv(template);
    expect(Object.keys(env).sort()).toEqual(
      [...Object.keys(prodConfig.appEnv), "REDIS_URL", "AWS_S3_BUCKET", "DB_HOST", "DB_PORT", "DB_USER", "DB_NAME"].sort(),
    );
    expect(Object.keys(env)).toHaveLength(21);
    expect(env).toMatchObject({
      APP_URL: "https://docs.buhochile.com",
      DB_PORT: "5432",
      DB_USER: "docmost",
      DB_NAME: "docmost",
    });
    // Addresses of the new resources, resolved by CloudFormation.
    expect(JSON.stringify(env.REDIS_URL)).toContain("RedisEndpoint.Address");
    expect(JSON.stringify(env.DB_HOST)).toContain("Endpoint.Address");
    expect(JSON.stringify(env.AWS_S3_BUCKET)).toContain("Ref");
  });

  it("has no secret, no database URL, no S3 access key and no CLOUD among them", () => {
    const names = Object.keys(containerEnv(template));
    for (const forbidden of [
      "DATABASE_URL",
      "APP_SECRET",
      "SMTP_PASSWORD",
      "DB_PASSWORD",
      "AWS_S3_ACCESS_KEY_ID",
      "AWS_S3_SECRET_ACCESS_KEY",
      "CLOUD",
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });

  it("reads APP_SECRET and SMTP_PASSWORD from SSM and the database password from Secrets Manager", () => {
    const secrets = firstContainer(template).Secrets as { Name: string; ValueFrom: unknown }[];
    expect(secrets.map((s) => s.Name).sort()).toEqual(["APP_SECRET", "DB_PASSWORD", "SMTP_PASSWORD"]);
    const from = (name: string) => JSON.stringify(secrets.find((s) => s.Name === name)!.ValueFrom);
    expect(from("APP_SECRET")).toContain(":parameter/buho-docs/prod/APP_SECRET");
    expect(from("SMTP_PASSWORD")).toContain(":parameter/buho-docs/prod/SMTP_PASSWORD");
    expect(from("DB_PASSWORD")).toMatch(/:password::/);
    // A reference to the generated secret (a Ref of its attachment is the secret's ARN), never a value.
    expect(from("DB_PASSWORD")).toContain("DatabaseInstanceSecretAttachment");
  });

  it("puts no secret value, key or connection string anywhere in the template", () => {
    const json = JSON.stringify(template.toJSON());
    expect(json).not.toContain("AWS_S3_SECRET_ACCESS_KEY");
    expect(json).not.toContain("AWS_S3_ACCESS_KEY_ID");
    // The only connection string is the template in the container command, made of variables, never a value.
    const urls = json.match(/postgresql:\/\/[^"\\]*/g) ?? [];
    expect(urls).toEqual(["postgresql://$DB_USER:$DB_PASSWORD@$DB_HOST:$DB_PORT/$DB_NAME"]);
    expect(json).not.toContain("AWS::IAM::AccessKey");
    expect(json).not.toContain("AWS::IAM::User");
  });

  it("logs to /ecs/buho-docs-prod for 30 days", () => {
    expect(firstContainer(template).LogConfiguration.LogDriver).toBe("awslogs");
    template.hasResourceProperties("AWS::Logs::LogGroup", {
      LogGroupName: "/ecs/buho-docs-prod",
      RetentionInDays: 30,
    });
  });
});

describe("cluster and service", () => {
  it("names the cluster buho-docs-prod with Container Insights", () => {
    template.hasResourceProperties("AWS::ECS::Cluster", {
      ClusterName: "buho-docs-prod",
      ClusterSettings: [{ Name: "containerInsights", Value: "enabled" }],
    });
  });

  it("runs one Fargate task of 256 CPU and 512 MB with a public IP and ECS Exec", () => {
    // Pinned to 1 here so the test describes a running service whatever the live config says (it is 0 while parked).
    synthStack({ desiredCount: 1 }).template.hasResourceProperties("AWS::ECS::Service", {
      DesiredCount: 1,
      LaunchType: "FARGATE",
      EnableExecuteCommand: true,
      NetworkConfiguration: { AwsvpcConfiguration: { AssignPublicIp: "ENABLED" } },
    });
    template.hasResourceProperties("AWS::ECS::TaskDefinition", { Cpu: "256", Memory: "512" });
  });

  it("follows desiredCount, including 0 to park the service", () => {
    // The pattern rejects 0, so the template is where the value must still show up.
    for (const desiredCount of [0, 1, 2]) {
      synthStack({ desiredCount }).template.hasResourceProperties("AWS::ECS::Service", { DesiredCount: desiredCount });
    }
  });

  it("allows 120 seconds of health check grace for the migration check and database retries", () => {
    template.hasResourceProperties("AWS::ECS::Service", { HealthCheckGracePeriodSeconds: 120 });
  });

  it("stops the old task before starting the new one, so two tasks never hold the same page", () => {
    template.hasResourceProperties("AWS::ECS::Service", {
      DeploymentConfiguration: Match.objectLike({ MinimumHealthyPercent: 0, MaximumPercent: 100 }),
    });
  });

  it("rolls back a deploy whose tasks cannot start", () => {
    template.hasResourceProperties("AWS::ECS::Service", {
      DeploymentConfiguration: Match.objectLike({ DeploymentCircuitBreaker: { Enable: true, Rollback: true } }),
    });
  });

  it("refuses a log retention it has no mapping for, instead of falling back to the default", () => {
    expect(() => synthStack({ logRetentionDays: 14 })).toThrow(/logRetentionDays 14 is not supported/);
  });
});
