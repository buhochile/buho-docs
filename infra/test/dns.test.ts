import { Match, Template } from "aws-cdk-lib/assertions";
import { synthStack } from "./helpers";

const off = synthStack({ dnsCutover: false });
const on = synthStack({ dnsCutover: true });

const records = (t: Template) => Object.values(t.findResources("AWS::Route53::RecordSet"));
const alias = {
  AliasTarget: Match.objectLike({
    DNSName: Match.objectLike({ "Fn::Join": Match.anyValue() }),
    HostedZoneId: { "Fn::GetAtt": [Match.stringLikeRegexp("^Alb"), "CanonicalHostedZoneID"] },
  }),
};

describe("dnsCutover", () => {
  it("always creates docs-next.buhochile.com as an alias A record to the ALB, in the zone", () => {
    for (const t of [off.template, on.template]) {
      t.hasResourceProperties("AWS::Route53::RecordSet", {
        Name: "docs-next.buhochile.com.",
        Type: "A",
        HostedZoneId: "Z09570143ACTNAATPDJLS",
        ...alias,
      });
    }
  });

  it("creates no record for docs.buhochile.com while off: the old stack's record stays the live one", () => {
    expect(records(off.template)).toHaveLength(1);
    expect(JSON.stringify(records(off.template))).not.toContain('"docs.buhochile.com."');
  });

  it("creates the docs.buhochile.com alias A record in the zone when on", () => {
    expect(records(on.template)).toHaveLength(2);
    on.template.hasResourceProperties("AWS::Route53::RecordSet", {
      Name: "docs.buhochile.com.",
      Type: "A",
      HostedZoneId: "Z09570143ACTNAATPDJLS",
      ...alias,
    });
  });

  it("keeps a stable logical id for the live record, so CloudFormation never replaces it", () => {
    // Renaming the construct changes this id and makes CloudFormation replace (delete, then create) the live record.
    const ids = Object.entries(on.template.findResources("AWS::Route53::RecordSet"))
      .filter(([, r]) => r.Properties.Name === "docs.buhochile.com.")
      .map(([id]) => id);
    expect(ids).toEqual(["ServiceRecord71FCC3D9"]);
  });

  it("never uses the deleteExisting helper: the old record is deleted by hand before cutover", () => {
    for (const t of [off.template, on.template]) {
      t.resourceCountIs("Custom::DeleteExistingRecordSet", 0);
    }
  });

  it("changes nothing else when the flag flips", () => {
    const resources = (t: Template) => t.toJSON().Resources as Record<string, { Type: string }>;
    const onRes = resources(on.template);
    const offRes = resources(off.template);
    for (const [id, definition] of Object.entries(offRes)) {
      expect({ id, definition: onRes[id] }).toEqual({ id, definition });
    }
    const added = Object.entries(onRes).filter(([id]) => !(id in offRes));
    expect(added.map(([, r]) => r.Type)).toEqual(["AWS::Route53::RecordSet"]);
  });

  it("touches no other record: never the validation CNAME, never a record outside the two names", () => {
    const names = records(on.template).map((r) => r.Properties.Name).sort();
    expect(names).toEqual(["docs-next.buhochile.com.", "docs.buhochile.com."]);
    expect(JSON.stringify(on.template.toJSON())).not.toContain("_049f4a6d6e04525783b24675d8ba4029");
  });
});
