import { SNAPSHOT_PLACEHOLDER, prodConfig } from "../lib/config";

describe("prodConfig", () => {
  it("matches the approved design and the live service", () => {
    expect(prodConfig).toMatchObject({
      project: "buho-docs",
      environment: "prod",
      account: "844907194222",
      region: "us-east-1",
      zoneName: "buhochile.com",
      hostedZoneId: "Z09570143ACTNAATPDJLS",
      subdomain: "docs",
      githubRepo: "buhochile/buho-docs",
      githubBranch: "main",
      vpcId: "vpc-0cabc803a736d3f97",
      containerPort: 3000,
      cpu: 256,
      memory: 512,
      logRetentionDays: 30,
      dbName: "docmost",
      dbUser: "docmost",
      dbPort: 5432,
      dbInstanceClass: "t3.micro",
      dbStorageGb: 20,
      dbEngineVersion: "16.13",
      redis: { nodeType: "cache.t3.micro", engineVersion: "7.1", port: 6379 },
      legacy: {
        clusterName: "buho-docs-prod-cluster-436cacb",
        serviceName: "buho-docs-prod-service-cb67a80",
        databaseInstanceId: "buho-docs-postgres-prod9576f2b",
        bucketName: "buho-docs-prod-s3",
      },
    });
  });

  it("is in final mode on the encrypted final snapshot copy, one task, and has no temporary name or cutover flag", () => {
    expect(prodConfig.snapshotIdentifier).toBe("buho-docs-final-20261217-1533-enc");
    expect(prodConfig.databaseMode).toBe("final");
    expect(prodConfig.desiredCount).toBe(1);
    expect(prodConfig).not.toHaveProperty("rehearsalSubdomain");
    expect(prodConfig).not.toHaveProperty("dnsCutover");
  });

  it("holds a placeholder or a valid RDS snapshot identifier", () => {
    const id = prodConfig.snapshotIdentifier;
    expect(id === SNAPSHOT_PLACEHOLDER || /^[a-z][a-z0-9-]{0,254}$/.test(id)).toBe(true);
    expect(id).not.toMatch(/--|-$/);
  });

  it("has no empty string values", () => {
    const empty = Object.entries(prodConfig).filter(([, v]) => v === "");
    expect(empty).toEqual([]);
  });
});

describe("appEnv", () => {
  it("holds exactly the 15 plain variables that need no other resource", () => {
    expect(Object.keys(prodConfig.appEnv).sort()).toEqual(
      [
        "APP_URL",
        "AWS_S3_ENDPOINT",
        "AWS_S3_FORCE_PATH_STYLE",
        "AWS_S3_REGION",
        "FILE_UPLOAD_SIZE_LIMIT",
        "JWT_TOKEN_EXPIRES_IN",
        "MAIL_DRIVER",
        "MAIL_FROM_ADDRESS",
        "MAIL_FROM_NAME",
        "PORT",
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_SECURE",
        "SMTP_USERNAME",
        "STORAGE_DRIVER",
      ],
    );
  });

  it("holds no secret, no value that comes from another resource, and not CLOUD", () => {
    const forbidden = [
      "DATABASE_URL",
      "APP_SECRET",
      "SMTP_PASSWORD",
      "AWS_S3_ACCESS_KEY_ID",
      "AWS_S3_SECRET_ACCESS_KEY",
      "REDIS_URL",
      "AWS_S3_BUCKET",
      "CLOUD",
    ];
    for (const name of forbidden) expect(prodConfig.appEnv).not.toHaveProperty(name);
  });

  it("keeps today's values, and gives APP_URL its https://", () => {
    expect(prodConfig.appEnv).toMatchObject({
      APP_URL: "https://docs.buhochile.com",
      PORT: "3000",
      JWT_TOKEN_EXPIRES_IN: "30d",
      STORAGE_DRIVER: "s3",
      FILE_UPLOAD_SIZE_LIMIT: "50mb",
      MAIL_DRIVER: "smtp",
      SMTP_HOST: "smtp.gmail.com",
      SMTP_PORT: "587",
      SMTP_USERNAME: "dan@buhochile.com",
      SMTP_SECURE: "465",
      MAIL_FROM_ADDRESS: "developers@buhochile.com",
      MAIL_FROM_NAME: "Buho Docs",
      AWS_S3_REGION: "us-east-1",
      AWS_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com",
      AWS_S3_FORCE_PATH_STYLE: "false",
    });
  });
});
