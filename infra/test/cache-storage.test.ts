import { synthStack } from "./helpers";

const { template } = synthStack();

const PUBLIC_SUBNETS = [
  "subnet-0aefd6571ed27dbf5",
  "subnet-0e5d3834ea78cd23d",
  "subnet-0c5c18f9b19595f91",
  "subnet-033e4ee6255c80ad7",
  "subnet-02ac43bdae903b53f",
  "subnet-0ea8190e6c53cf7b6",
];

describe("redis", () => {
  it("keeps queue keys: a custom parameter group with maxmemory-policy noeviction, family redis7", () => {
    template.hasResourceProperties("AWS::ElastiCache::ParameterGroup", {
      CacheParameterGroupFamily: "redis7",
      Properties: { "maxmemory-policy": "noeviction" },
    });
    const [cluster] = Object.values(template.findResources("AWS::ElastiCache::CacheCluster"));
    expect(cluster.Properties.CacheParameterGroupName).toEqual({ Ref: expect.stringMatching(/^CacheParameters/) });
  });

  it("is one cache.t3.micro Redis 7.1 node on 6379, named by CloudFormation", () => {
    template.resourceCountIs("AWS::ElastiCache::CacheCluster", 1);
    template.hasResourceProperties("AWS::ElastiCache::CacheCluster", {
      Engine: "redis",
      EngineVersion: "7.1",
      CacheNodeType: "cache.t3.micro",
      NumCacheNodes: 1,
      Port: 6379,
    });
    const [cluster] = Object.values(template.findResources("AWS::ElastiCache::CacheCluster"));
    expect(cluster.Properties.ClusterName).toBeUndefined();
  });

  it("sits in its own subnet group of the default VPC's public subnets, with its own security group", () => {
    template.resourceCountIs("AWS::ElastiCache::SubnetGroup", 1);
    const [group] = Object.values(template.findResources("AWS::ElastiCache::SubnetGroup"));
    expect(group.Properties.CacheSubnetGroupName).toBeUndefined();
    expect(group.Properties.SubnetIds.length).toBeGreaterThanOrEqual(2);
    for (const id of group.Properties.SubnetIds) expect(PUBLIC_SUBNETS).toContain(id);
    const [cluster] = Object.values(template.findResources("AWS::ElastiCache::CacheCluster"));
    expect(cluster.Properties.CacheSubnetGroupName).toBeDefined();
    expect(cluster.Properties.VpcSecurityGroupIds).toHaveLength(1);
  });

  it("holds no data worth keeping: no snapshots, so nothing to restore or retain", () => {
    const [cluster] = Object.values(template.findResources("AWS::ElastiCache::CacheCluster"));
    expect(cluster.Properties.SnapshotRetentionLimit).toBeUndefined();
  });
});

describe("bucket", () => {
  const [bucket] = Object.values(template.findResources("AWS::S3::Bucket"));

  it("is the only bucket, private, encrypted and versioned", () => {
    template.resourceCountIs("AWS::S3::Bucket", 1);
    expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    expect(bucket.Properties.BucketEncryption).toBeDefined();
    expect(bucket.Properties.VersioningConfiguration).toEqual({ Status: "Enabled" });
  });

  it("is retained when the stack goes, and named by CloudFormation", () => {
    expect(bucket.DeletionPolicy).toBe("Retain");
    expect(bucket.UpdateReplacePolicy).toBe("Retain");
    expect(bucket.Properties.BucketName).toBeUndefined();
  });

  it("refuses requests that do not use TLS", () => {
    template.hasResourceProperties("AWS::S3::BucketPolicy", {
      PolicyDocument: {
        Statement: [
          {
            Action: "s3:*",
            Effect: "Deny",
            Condition: { Bool: { "aws:SecureTransport": "false" } },
          },
        ],
      },
    });
  });
});

describe("names", () => {
  it("none of the old stack's fixed names is reused", () => {
    const json = JSON.stringify(template.toJSON());
    for (const old of ["buho-docs-prod-s3", "redis-buho-docs", "cache-buho-docs"]) {
      expect(json).not.toContain(old);
    }
  });
});
