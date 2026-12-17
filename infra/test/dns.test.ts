import { Match, Template } from "aws-cdk-lib/assertions";
import { synthStack } from "./helpers";

const { template } = synthStack();

const records = (t: Template) => Object.values(t.findResources("AWS::Route53::RecordSet"));
const alias = {
  AliasTarget: Match.objectLike({
    DNSName: Match.objectLike({ "Fn::Join": Match.anyValue() }),
    HostedZoneId: { "Fn::GetAtt": [Match.stringLikeRegexp("^Alb"), "CanonicalHostedZoneID"] },
  }),
};

describe("DNS", () => {
  it("creates the docs.buhochile.com alias A record to the ALB, in the zone", () => {
    template.hasResourceProperties("AWS::Route53::RecordSet", {
      Name: "docs.buhochile.com.",
      Type: "A",
      HostedZoneId: "Z09570143ACTNAATPDJLS",
      ...alias,
    });
  });

  it("keeps a stable logical id for the live record, so CloudFormation never replaces it", () => {
    // Renaming the construct changes this id and makes CloudFormation replace (delete, then create) the live record.
    const ids = Object.entries(template.findResources("AWS::Route53::RecordSet"))
      .filter(([, r]) => r.Properties.Name === "docs.buhochile.com.")
      .map(([id]) => id);
    expect(ids).toEqual(["ServiceRecord71FCC3D9"]);
  });

  it("has no temporary docs-next name any more: no record, no certificate name", () => {
    expect(JSON.stringify(template.toJSON())).not.toContain("docs-next");
  });

  it("never uses the deleteExisting helper", () => {
    template.resourceCountIs("Custom::DeleteExistingRecordSet", 0);
  });

  it("touches no other record: never the validation CNAME, never a record outside docs.buhochile.com", () => {
    const names = records(template).map((r) => r.Properties.Name);
    expect(names).toEqual(["docs.buhochile.com."]);
    expect(JSON.stringify(template.toJSON())).not.toContain("_049f4a6d6e04525783b24675d8ba4029");
  });
});
