import { Match } from "aws-cdk-lib/assertions";
import { synthStack } from "./helpers";

const { stack, template } = synthStack();

describe("stack", () => {
  it("has termination protection", () => {
    expect(stack.terminationProtection).toBe(true);
  });

  it("is named buho-docs-prod and pinned to the company account and region", () => {
    expect(stack.stackName).toBe("buho-docs-prod");
    expect(stack.account).toBe("844907194222");
    expect(stack.region).toBe("us-east-1");
  });

  it("tags the cluster, the load balancer, the database, the cache and the bucket", () => {
    const tags = [
      { Key: "Environment", Value: "prod" },
      { Key: "ManagedBy", Value: "CDK" },
      { Key: "Project", Value: "buho-docs" },
    ];
    template.hasResourceProperties("AWS::ECS::Cluster", { Tags: Match.arrayWith(tags) });
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::LoadBalancer", { Tags: Match.arrayWith(tags) });
    template.hasResourceProperties("AWS::RDS::DBInstance", { Tags: Match.arrayWith(tags) });
    template.hasResourceProperties("AWS::ElastiCache::CacheCluster", { Tags: Match.arrayWith(tags) });
    template.hasResourceProperties("AWS::S3::Bucket", { Tags: Match.arrayWith(tags) });
  });

  it("exports the nine outputs", () => {
    expect(Object.keys(template.toJSON().Outputs).sort()).toEqual([
      "BucketName",
      "ClusterName",
      "DatabaseEndpoint",
      "DatabaseSecretArn",
      "GithubDeployRoleArn",
      "LoadBalancerDnsName",
      "LogGroupName",
      "ServiceName",
      "ServiceUrl",
    ]);
  });

  it("reports the rehearsal URL until DNS is cut over, then the live one", () => {
    // Pinned so the test says the same thing whatever the live config is (dnsCutover is on after cutover).
    const rehearsal = synthStack({ dnsCutover: false }).template;
    expect(rehearsal.toJSON().Outputs.ServiceUrl.Value).toBe("https://docs-next.buhochile.com");
    const live = synthStack({ dnsCutover: true }).template;
    expect(live.toJSON().Outputs.ServiceUrl.Value).toBe("https://docs.buhochile.com");
  });
});
