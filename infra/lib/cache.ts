import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as elasticache from "aws-cdk-lib/aws-elasticache";
import { Construct } from "constructs";
import { DocsConfig } from "./config";

export interface CacheProps {
  config: DocsConfig;
  vpc: ec2.IVpc;
}

/**
 * Redis for Docmost's job queue and websocket fan-out. Nothing in it has to survive, so there are no
 * snapshots and no data is copied from the old cache. One node, not encrypted (as today), reachable only
 * from the app's security group (the stack adds that rule).
 *
 * maxmemory-policy is noeviction: Docmost 0.98's job queue (BullMQ) logs a warning on every connection under the
 * ElastiCache default (volatile-lru), and an evicted queue key would lose a job. Seen in the 2026-12-17 rehearsal.
 */
export class Cache extends Construct {
  public readonly cluster: elasticache.CfnCacheCluster;
  public readonly securityGroup: ec2.SecurityGroup;
  /** redis://<endpoint>:<port>, resolved by CloudFormation. */
  public readonly url: string;

  constructor(scope: Construct, id: string, props: CacheProps) {
    super(scope, id);
    const { config, vpc } = props;

    // The default VPC's public subnets, as for the database. Redis has no public address concept: the
    // security group is what keeps everything but the app out.
    const subnetGroup = new elasticache.CfnSubnetGroup(this, "SubnetGroup", {
      description: `${config.project} redis`,
      subnetIds: vpc.selectSubnets({ subnetType: ec2.SubnetType.PUBLIC }).subnetIds,
    });

    this.securityGroup = new ec2.SecurityGroup(this, "SecurityGroup", {
      vpc,
      description: `${config.project} redis: reachable from the app only`,
      allowAllOutbound: false,
    });

    // The family is the engine's major version (7.1 is redis7). Dynamic parameter: no restart.
    const parameterGroup = new elasticache.CfnParameterGroup(this, "Parameters", {
      description: `${config.project} redis: queue keys are never evicted`,
      cacheParameterGroupFamily: `redis${config.redis.engineVersion.split(".")[0]}`,
      properties: { "maxmemory-policy": "noeviction" },
    });

    this.cluster = new elasticache.CfnCacheCluster(this, "Cluster", {
      engine: "redis",
      engineVersion: config.redis.engineVersion,
      cacheNodeType: config.redis.nodeType,
      numCacheNodes: 1,
      port: config.redis.port,
      cacheSubnetGroupName: subnetGroup.ref,
      cacheParameterGroupName: parameterGroup.ref,
      vpcSecurityGroupIds: [this.securityGroup.securityGroupId],
    });

    this.url = `redis://${this.cluster.attrRedisEndpointAddress}:${this.cluster.attrRedisEndpointPort}`;
  }
}
