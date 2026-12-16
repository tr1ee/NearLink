import { test } from "node:test";
import assert from "node:assert/strict";
import { serviceProfileMatches } from "../electron/service-start";
import { inputAccessWarning } from "../src/media/input-access";

test("输入权限提示区分管理员前台、未知状态与已授权服务", () => {
  const access = {
    state: "higher-integrity" as const,
    backend: "direct" as const,
    workerIntegrity: 8192,
    foregroundIntegrity: 12288,
  };
  assert.match(inputAccessWarning(access), /修复管理员／游戏输入/);
  assert.equal(inputAccessWarning({ ...access, state: "unknown" }), "");
  assert.equal(inputAccessWarning({ ...access, state: "available" }), "");
  assert.equal(inputAccessWarning({ ...access, backend: "service" }), "");
  assert.equal(inputAccessWarning(), "");
});

test("启动入口仅恢复同配置同版本服务，不激活旧开发目录或降级客户端", () => {
  const policy = [
    "S-1-5-21-123-1001",
    "a".repeat(64),
    "b".repeat(64),
    "c".repeat(64),
    "C:\\Users\\Test\\AppData\\Roaming\\NearLink",
  ].join("\n");
  const profile = "C:\\Users\\Test\\AppData\\Roaming\\NearLink";
  assert.equal(
    serviceProfileMatches(policy, profile, "0.1.20", "0.1.20"),
    true,
  );
  assert.equal(
    serviceProfileMatches(
      policy.replaceAll("\n", "\r\n"),
      profile.toLowerCase(),
      "0.1.20",
      "0.1.20",
    ),
    true,
  );
  assert.equal(
    serviceProfileMatches(policy, profile, "0.1.16", "0.1.20"),
    false,
  );
  assert.equal(
    serviceProfileMatches(
      policy,
      "C:\\Users\\Test\\AppData\\Local\\NearLink-Dev",
      "0.1.20",
      "0.1.20",
    ),
    false,
  );
  assert.equal(serviceProfileMatches("", profile, "0.1.20", "0.1.20"), false);
});
