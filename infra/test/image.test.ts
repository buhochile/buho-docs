import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { FileSystem, IgnoreMode } from "aws-cdk-lib";
import { IMAGE_EXCLUDES } from "../lib/docs-stack";
import { firstContainer, synthStack } from "./helpers";

describe("image", () => {
  const { app, template } = synthStack();

  it("is built from the repo's Dockerfile and published to the CDK asset repository", () => {
    const image = JSON.stringify(firstContainer(template).Image);
    expect(image).toContain("cdk-hnb659fds-container-assets-");
  });

  it("is built for linux/amd64", () => {
    const assembly = app.synth();
    const manifest = JSON.parse(readFileSync(join(assembly.directory, "buho-docs-prod.assets.json"), "utf8"));
    const images = Object.values(manifest.dockerImages) as { source: { platform?: string; dockerFile?: string } }[];
    expect(images).toHaveLength(1);
    expect(images[0].source.platform).toBe("linux/amd64");
    expect(images[0].source.dockerFile ?? "Dockerfile").toBe("Dockerfile");
  });

  it("leaves out what the image does not use: infra, deployment, docs, .github, cdk.out", () => {
    for (const excluded of ["infra", "deployment", "docs", ".github", "cdk.out"]) {
      expect(IMAGE_EXCLUDES).toContain(excluded);
    }
  });
});

describe("image excludes", () => {
  let dir: string;
  // CDK caches a file's hash under inode|mtime|size. A rewrite with the same size inside one timestamp tick
  // (coarse on Linux file systems) would keep the old hash, so give every write its own, later mtime.
  let tick = 0;
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
    tick += 1;
    utimesSync(join(dir, path), 1_700_000_000 + tick, 1_700_000_000 + tick);
  };
  const hash = () => FileSystem.fingerprint(dir, { exclude: IMAGE_EXCLUDES, ignoreMode: IgnoreMode.DOCKER });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "docs-image-"));
    write("Dockerfile", "FROM scratch");
    write("apps/server/src/main.ts", "v1");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps the image hash when only infra, docs, workflows, Pulumi code, dependencies or build output change", () => {
    const before = hash();
    write("infra/lib/config.ts", "changed");
    write("docs/guide.md", "changed");
    write(".github/workflows/deploy.yml", "changed");
    write("deployment/index.ts", "changed");
    write("cdk.out/manifest.json", "changed");
    // Root files the image build never reads: editing one must not restart production.
    for (const rootFile of ["README.md", "LICENSE", ".env.example", "docker-compose.yml", ".nvmrc", ".gitignore"]) {
      write(rootFile, "changed");
    }
    write("node_modules/pkg/index.js", "changed");
    write("apps/client/node_modules/pkg/index.js", "changed");
    write("apps/server/dist/main.js", "changed");
    expect(hash()).toBe(before);
  });

  it("does not skip a folder of the app that merely shares a name with a root folder", () => {
    // Root-anchored, as in a .dockerignore: apps/client/docs or packages/x/infra still belong to the build.
    const before = hash();
    write("apps/client/docs/page.ts", "v1");
    write("packages/editor-ext/infra/x.ts", "v1");
    expect(hash()).not.toBe(before);
  });

  it("still rebuilds when a root file the build does read changes", () => {
    for (const rootFile of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "nx.json", ".npmrc"]) {
      write(rootFile, "v1");
      const before = hash();
      write(rootFile, "v2");
      expect(hash()).not.toBe(before);
    }
  });

  it("changes the image hash when the app or the Dockerfile changes", () => {
    const before = hash();
    write("apps/server/src/main.ts", "v2");
    const afterApp = hash();
    expect(afterApp).not.toBe(before);
    write("Dockerfile", "FROM node:21-alpine");
    expect(hash()).not.toBe(afterApp);
  });
});
