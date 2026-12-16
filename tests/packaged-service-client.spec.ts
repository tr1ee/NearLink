import { test, expect, _electron as electron } from "@playwright/test";
import { build } from "esbuild";
import { cp, mkdtemp, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

test("安装包服务客户端保留 packaged 状态，修复计划固定同版本程序名及哈希", async () => {
  test.skip(
    !process.env.NEARLINK_TEST_PACKAGED_CLIENT,
    "Requires the built Windows package",
  );
  const root = await mkdtemp(path.resolve("work/packaged-service-"));
  const client = path.join(root, "Client");
  await cp(
    path.dirname(path.resolve(process.env.NEARLINK_TEST_PACKAGED_CLIENT!)),
    client,
    { recursive: true },
  );
  const moduleFile = path.join(root, "service-install.cjs");
  await build({
    entryPoints: ["electron/service-install.ts"],
    outfile: moduleFile,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron", "original-fs"],
  });
  const app = await electron.launch({
    executablePath: path.join(client, "NearLink.exe"),
    args: ["--background"],
    env: {
      ...process.env,
      NEARLINK_USER_DATA: path.join(root, "profile"),
      NEARLINK_DEV_LAN: "0",
      NEARLINK_INSTALLED_SERVICE: "0",
    },
  });
  try {
    const version = JSON.parse(await readFile("package.json", "utf8")).version;
    expect(
      await app.evaluate(({ app }) => ({
        version: app.getVersion(),
        packaged: app.isPackaged,
      })),
    ).toEqual({ version, packaged: true });
    const fixture = (
      await readFile("work/service-proof-fixture.txt", "utf8")
    ).split(/\r?\n/)[0];
    const plan = await app.evaluate(
      async ({ app }, options) => {
        const require = (process as any).mainModule.require.bind(
          (process as any).mainModule,
        );
        const crypto = require("node:crypto");
        const cert = new crypto.X509Certificate(
          Buffer.from(options.fixture, "hex"),
        );
        const fingerprint = crypto
          .createHash("sha256")
          .update(cert.publicKey.export({ format: "der", type: "spki" }))
          .digest("hex");
        const store = {
          identity: { cert: cert.toString(), fingerprint },
          trusted: new Map([["a".repeat(64), {}]]),
        };
        return require(options.moduleFile).prepareDesktopServiceInstall(
          store,
          app.getPath("userData"),
        );
      },
      { moduleFile, fixture },
    );
    const bytes = await readFile(plan.request);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(plan.digest);
    const request = JSON.parse(bytes.toString());
    expect(
      request.files.some((f: any) => f.target === "Client/NearLink.exe"),
    ).toBe(true);
    expect(
      request.files.some((f: any) => f.target === "Client/electron.exe"),
    ).toBe(false);
    expect(
      request.files.some((f: any) => f.target === "NearLinkService.exe"),
    ).toBe(true);
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await app.close();
  }
});
