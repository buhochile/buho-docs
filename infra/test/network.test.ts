import { Match } from "aws-cdk-lib/assertions";
import { synthStack } from "./helpers";

const { template } = synthStack();

describe("load balancer", () => {
  it("is internet-facing", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::LoadBalancer", {
      Scheme: "internet-facing",
      Type: "application",
    });
  });

  it("redirects port 80 to HTTPS 443 with a 301", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Port: 80,
      Protocol: "HTTP",
      DefaultActions: [
        { Type: "redirect", RedirectConfig: { Port: "443", Protocol: "HTTPS", StatusCode: "HTTP_301" } },
      ],
    });
  });

  it("serves 443 with the certificate and forwards to the target group", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Port: 443,
      Protocol: "HTTPS",
      Certificates: [Match.objectLike({ CertificateArn: Match.anyValue() })],
      DefaultActions: [Match.objectLike({ Type: "forward" })],
    });
  });
});

describe("target group", () => {
  it("is IP type on port 3000 with the /api/health check", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::TargetGroup", {
      TargetType: "ip",
      Port: 3000,
      Protocol: "HTTP",
      HealthCheckPath: "/api/health",
      HealthCheckIntervalSeconds: 30,
      HealthyThresholdCount: 2,
      UnhealthyThresholdCount: 3,
    });
  });
});

type Resources = Record<string, { Type: string; Properties: any }>;
const resources = template.toJSON().Resources as Resources;
const refId = (x: any): string | undefined => x?.Ref ?? x?.["Fn::GetAtt"]?.[0];
const ofType = (type: string) => Object.entries(resources).filter(([, r]) => r.Type === type);

/** Every ingress rule (inline or separate) as { group, rule }. */
const ingressRules = () => {
  const rules: { group?: string; rule: any }[] = [];
  for (const [id, sg] of ofType("AWS::EC2::SecurityGroup")) {
    for (const rule of sg.Properties.SecurityGroupIngress ?? []) rules.push({ group: id, rule });
  }
  for (const [, r] of ofType("AWS::EC2::SecurityGroupIngress")) {
    rules.push({ group: refId(r.Properties.GroupId), rule: r.Properties });
  }
  return rules;
};
const covers = (port: number) => (r: any) =>
  r.IpProtocol === "-1" || (["tcp", "6"].includes(String(r.IpProtocol)) && r.FromPort <= port && port <= r.ToPort);

const albGroup = () => ofType("AWS::ElasticLoadBalancingV2::LoadBalancer")[0][1].Properties.SecurityGroups.map(refId)[0];
const taskGroup = () =>
  ofType("AWS::ECS::Service")[0][1].Properties.NetworkConfiguration.AwsvpcConfiguration.SecurityGroups.map(refId)[0];

/** Asserts that exactly one rule opens `port` on `group`, and that its source is the task's security group. */
function onlyTaskReaches(group: string, port: number) {
  const onGroup = ingressRules().filter((r) => r.group === group);
  expect(onGroup).toHaveLength(1);
  expect(covers(port)(onGroup[0].rule)).toBe(true);
  expect(onGroup[0].rule.CidrIp).toBeUndefined();
  expect(onGroup[0].rule.CidrIpv6).toBeUndefined();
  expect(refId(onGroup[0].rule.SourceSecurityGroupId)).toBe(taskGroup());
  // And nothing else in the stack opens that port.
  expect(ingressRules().filter((r) => r.group !== group && covers(port)(r.rule))).toEqual([]);
}

describe("security groups", () => {
  it("allows port 3000 only from the load balancer security group", () => {
    expect(taskGroup()).not.toEqual(albGroup());
    const onTask = ingressRules().filter((r) => r.group === taskGroup() && covers(3000)(r.rule));
    expect(onTask).toHaveLength(1);
    expect(onTask[0].rule.CidrIp).toBeUndefined();
    expect(onTask[0].rule.CidrIpv6).toBeUndefined();
    expect(refId(onTask[0].rule.SourceSecurityGroupId)).toBe(albGroup());
    expect(ingressRules().filter((r) => r.group !== taskGroup() && covers(3000)(r.rule))).toEqual([]);
  });

  it("lets only the task security group reach the database on 5432", () => {
    const dbGroups = ofType("AWS::RDS::DBInstance")[0][1].Properties.VPCSecurityGroups.map(refId);
    expect(dbGroups).toHaveLength(1);
    onlyTaskReaches(dbGroups[0], 5432);
  });

  it("lets only the task security group reach Redis on 6379", () => {
    const redisGroups = ofType("AWS::ElastiCache::CacheCluster")[0][1].Properties.VpcSecurityGroupIds.map(refId);
    expect(redisGroups).toHaveLength(1);
    onlyTaskReaches(redisGroups[0], 6379);
  });

  it("opens 80 and 443 on the load balancer to the internet, and nothing else", () => {
    const onAlb = ingressRules().filter((r) => r.group === albGroup());
    const ports = onAlb.map((r) => r.rule.FromPort).sort((a: number, b: number) => a - b);
    expect(ports).toEqual([80, 443]);
    for (const r of onAlb) expect(r.rule.CidrIp).toBe("0.0.0.0/0");
  });
});

describe("certificate", () => {
  it("is for docs.buhochile.com and the temporary docs-next name, DNS validated", () => {
    template.hasResourceProperties("AWS::CertificateManager::Certificate", {
      DomainName: "docs.buhochile.com",
      SubjectAlternativeNames: ["docs-next.buhochile.com"],
      ValidationMethod: "DNS",
    });
  });

  it("asks CloudFormation for a validation record for docs-next only: the main name has one already", () => {
    const [cert] = Object.values(template.findResources("AWS::CertificateManager::Certificate"));
    const options = cert.Properties.DomainValidationOptions as { DomainName: string; HostedZoneId: string }[];
    expect(options).toEqual([{ DomainName: "docs-next.buhochile.com", HostedZoneId: "Z09570143ACTNAATPDJLS" }]);
  });

  it("declares no CNAME record: the existing validation CNAME is never created, changed or deleted", () => {
    const cnames = ofType("AWS::Route53::RecordSet").filter(([, r]) => r.Properties.Type === "CNAME");
    expect(cnames).toEqual([]);
    expect(JSON.stringify(template.toJSON())).not.toContain("_049f4a6d6e04525783b24675d8ba4029");
  });
});
