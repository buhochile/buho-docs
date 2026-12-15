import { join } from "path";
import { Annotations, CfnOutput, Duration, IgnoreMode, RemovalPolicy, Stack, StackProps, Tags } from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ecsPatterns from "aws-cdk-lib/aws-ecs-patterns";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as targets from "aws-cdk-lib/aws-route53-targets";
import * as ssm from "aws-cdk-lib/aws-ssm";
import { Construct } from "constructs";
import { Cache } from "./cache";
import { DocsConfig, SNAPSHOT_PLACEHOLDER } from "./config";
import { DATABASE_URL_COMMAND } from "./container-command";
import { Database } from "./database";
import { createDeployRole } from "./deploy-role";
import { SECRETS, parameterName } from "./secrets";
import { Storage } from "./storage";

export interface DocsStackProps extends StackProps {
  config: DocsConfig;
}

/**
 * What the image build does not use, so that a change to the infrastructure, the docs or the workflows does not
 * rebuild the image. Root-anchored (the asset uses Docker's ignore rules, like a .dockerignore): a folder of the
 * app that merely shares a name, such as apps/client/docs, stays in. The globs keep dependency and build
 * folders out of the hash on a machine that has run pnpm install.
 */
export const IMAGE_EXCLUDES: string[] = [
  "infra",
  "deployment",
  "docs",
  ".github",
  "cdk.out",
  // Root files the build never reads. Any change to a file left in the context changes the image hash and
  // restarts the task (a minute or more of downtime), so a README or LICENSE edit must not be one.
  "README.md",
  "LICENSE",
  ".env.example",
  "docker-compose.yml",
  ".nvmrc",
  ".gitignore",
  "**/node_modules",
  "**/dist",
];

/** The folder the Dockerfile is in: the repository root, two levels above infra/lib. */
const REPO_ROOT = join(__dirname, "..", "..");

const RETENTION: Record<number, logs.RetentionDays> = {
  7: logs.RetentionDays.ONE_WEEK,
  30: logs.RetentionDays.ONE_MONTH,
};

/** Maps the configured number of days to a supported retention, failing at synth time for anything else. */
function retentionFor(days: number): logs.RetentionDays {
  const value = RETENTION[days];
  if (value === undefined) {
    throw new Error(`logRetentionDays ${days} is not supported; add it to RETENTION`);
  }
  return value;
}

export class DocsStack extends Stack {
  public readonly vpc: ec2.IVpc;
  public readonly database: Database;
  public readonly cache: Cache;
  public readonly storage: Storage;
  public readonly cluster: ecs.Cluster;
  public readonly logGroup: logs.LogGroup;
  public readonly alb: elbv2.ApplicationLoadBalancer;
  public readonly service: ecs.FargateService;
  public readonly zone: route53.IHostedZone;
  public readonly hostname: string;
  public readonly rehearsalHostname: string;

  constructor(scope: Construct, id: string, props: DocsStackProps) {
    super(scope, id, props);
    const { config } = props;
    const name = `${config.project}-${config.environment}`;
    this.hostname = `${config.subdomain}.${config.zoneName}`;
    this.rehearsalHostname = `${config.rehearsalSubdomain}.${config.zoneName}`;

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
    const publicSubnets: ec2.SubnetSelection = { subnetType: ec2.SubnetType.PUBLIC };

    this.zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.zoneName,
    });

    this.database = new Database(this, "Database", { config, vpc: this.vpc });
    this.cache = new Cache(this, "Cache", { config, vpc: this.vpc });
    this.storage = new Storage(this, "Storage");

    this.cluster = new ecs.Cluster(this, "Cluster", {
      clusterName: name,
      vpc: this.vpc,
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
    });

    this.logGroup = new logs.LogGroup(this, "Logs", {
      logGroupName: `/ecs/${name}`,
      retention: retentionFor(config.logRetentionDays),
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Secrets live in SSM as SecureString; CDK only holds their names. ECS reads them when the task starts.
    const secrets: Record<string, ecs.Secret> = Object.fromEntries(
      SECRETS.map(({ envName }) => [
        envName,
        ecs.Secret.fromSsmParameter(
          ssm.StringParameter.fromSecureStringParameterAttributes(this, `Param${envName}`, {
            parameterName: parameterName(config, envName),
          }),
        ),
      ]),
    );
    // The generated database password, never in the template. The container command builds DATABASE_URL from it.
    secrets.DB_PASSWORD = ecs.Secret.fromSecretsManager(this.database.secret, "password");

    const taskDefinition = new ecs.FargateTaskDefinition(this, "TaskDef", {
      cpu: config.cpu,
      memoryLimitMiB: config.memory,
    });

    // The app reaches S3 through the task role (its storage code falls back to the default AWS credentials
    // when no access key is set), so there is no IAM user and no key. List the bucket; read, write and
    // delete its objects; nothing else in S3.
    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({ actions: ["s3:ListBucket"], resources: [this.storage.bucket.bucketArn] }),
    );
    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
        resources: [this.storage.bucket.arnForObjects("*")],
      }),
    );

    taskDefinition.addContainer("app", {
      containerName: `docs-app-${config.environment}`,
      // Built from the repo's Dockerfile at deploy time and pushed to the CDK asset repository.
      image: ecs.ContainerImage.fromAsset(REPO_ROOT, {
        platform: ecrAssets.Platform.LINUX_AMD64,
        exclude: IMAGE_EXCLUDES,
        ignoreMode: IgnoreMode.DOCKER,
      }),
      // Builds DATABASE_URL from the DB_* values and starts the app (the image's own CMD, with a prefix).
      command: DATABASE_URL_COMMAND,
      essential: true,
      portMappings: [{ containerPort: config.containerPort }],
      environment: {
        ...config.appEnv,
        REDIS_URL: this.cache.url,
        AWS_S3_BUCKET: this.storage.bucket.bucketName,
        DB_HOST: this.database.instance.dbInstanceEndpointAddress,
        DB_PORT: String(config.dbPort),
        DB_USER: config.dbUser,
        DB_NAME: config.dbName,
      },
      secrets,
      logging: ecs.LogDrivers.awsLogs({ logGroup: this.logGroup, streamPrefix: "docs" }),
    });

    this.alb = new elbv2.ApplicationLoadBalancer(this, "Alb", {
      vpc: this.vpc,
      internetFacing: true,
      vpcSubnets: publicSubnets,
    });

    // One certificate for the live name and the temporary rehearsal name. CloudFormation is asked for a
    // validation record for docs-next only. The live name's CNAME already exists (made by the Pulumi
    // certificate) and is identical for any certificate for that name, so ACM validates it on its own;
    // declaring it here would fail on the existing record and delete it on rollback. Never delete that
    // record (_049f4a6d6e04525783b24675d8ba4029.docs.buhochile.com): a certificate that has to be reissued or
    // replaced relies on it.
    const certificate = new acm.Certificate(this, "Certificate", {
      domainName: this.hostname,
      subjectAlternativeNames: [this.rehearsalHostname],
      validation: acm.CertificateValidation.fromDnsMultiZone({ [this.rehearsalHostname]: this.zone }),
    });

    const pattern = new ecsPatterns.ApplicationLoadBalancedFargateService(this, "Service", {
      cluster: this.cluster,
      taskDefinition,
      loadBalancer: this.alb,
      protocol: elbv2.ApplicationProtocol.HTTPS,
      certificate,
      redirectHTTP: true,
      // desiredCount is set below on the CloudFormation resource: the pattern rejects 0, which we need to park the service.
      // Stop the old task before starting the new one, so two tasks never hold the same page (live editing keeps
      // each open document in the memory of one process, and the later save wins). A deploy therefore costs about
      // a minute of downtime.
      minHealthyPercent: 0,
      maxHealthyPercent: 100,
      circuitBreaker: { enable: true, rollback: true },
      // A start includes the migration check and database retries.
      healthCheckGracePeriod: Duration.seconds(120),
      taskSubnets: publicSubnets,
      assignPublicIp: true,
      enableExecuteCommand: true,
    });
    pattern.targetGroup.configureHealthCheck({
      path: "/api/health",
      interval: Duration.seconds(30),
      timeout: Duration.seconds(10),
      healthyThresholdCount: 2,
      unhealthyThresholdCount: 3,
    });
    // The pattern defaults the target group port to 80; ECS registers tasks on the container port anyway,
    // but keep the setting truthful.
    (pattern.targetGroup.node.defaultChild as elbv2.CfnTargetGroup).port = config.containerPort;
    pattern.targetGroup.setAttribute("deregistration_delay.timeout_seconds", "30");
    this.service = pattern.service;
    (this.service.node.defaultChild as ecs.CfnService).desiredCount = config.desiredCount;
    // The stack's outputs are declared explicitly.
    pattern.node.tryRemoveChild("LoadBalancerDNS");
    pattern.node.tryRemoveChild("ServiceURL");

    // Only the app may reach the database and Redis.
    this.database.instance.connections.allowFrom(this.service, ec2.Port.tcp(config.dbPort), "Docs service");
    this.cache.securityGroup.connections.allowFrom(this.service, ec2.Port.tcp(config.redis.port), "Docs service");

    // The temporary name exists from the first deploy, so the rehearsal can be checked in a browser.
    const target = route53.RecordTarget.fromAlias(new targets.LoadBalancerTarget(this.alb));
    new route53.ARecord(this, "RehearsalRecord", {
      zone: this.zone,
      recordName: this.rehearsalHostname,
      target,
    });

    // The live name exists only after cutover. There is no deleteExisting: at cutover the old record is deleted
    // by hand just before the deploy that creates this one (docs/CDK_DEPLOYMENT.md). Once on, leave it on in
    // every later deploy: removing this resource deletes the record, and the site with it.
    if (config.dnsCutover) {
      new route53.ARecord(this, "ServiceRecord", {
        zone: this.zone,
        recordName: this.hostname,
        target,
      });
    }

    const deployRole = createDeployRole(this, { config, account: this.account, region: this.region });

    Tags.of(this).add("Project", config.project);
    Tags.of(this).add("Environment", config.environment);
    Tags.of(this).add("ManagedBy", "CDK");

    // Until DNS is cut over the live name still belongs to the old stack, so the URL to check is the rehearsal one.
    new CfnOutput(this, "ServiceUrl", { value: `https://${config.dnsCutover ? this.hostname : this.rehearsalHostname}` });
    new CfnOutput(this, "LoadBalancerDnsName", { value: this.alb.loadBalancerDnsName });
    new CfnOutput(this, "ClusterName", { value: this.cluster.clusterName });
    new CfnOutput(this, "ServiceName", { value: this.service.serviceName });
    new CfnOutput(this, "LogGroupName", { value: this.logGroup.logGroupName });
    new CfnOutput(this, "DatabaseEndpoint", { value: this.database.instance.dbInstanceEndpointAddress });
    new CfnOutput(this, "DatabaseSecretArn", { value: this.database.secret.secretArn });
    new CfnOutput(this, "BucketName", { value: this.storage.bucket.bucketName });
    new CfnOutput(this, "GithubDeployRoleArn", { value: deployRole.roleArn });
  }
}
