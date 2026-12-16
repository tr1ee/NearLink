import { readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";

export function serviceProfileMatches(
  policy: string,
  profile: string,
  installedVersion: string,
  version: string,
) {
  const lines = policy.trimEnd().split(/\r?\n/);
  return (
    lines.length === 5 &&
    installedVersion === version &&
    /^[a-f0-9]{64}$/.test(lines[1]) &&
    /^[a-f0-9]{64}$/.test(lines[2]) &&
    path.win32.resolve(lines[4]).toLowerCase() ===
      path.win32.resolve(profile).toLowerCase()
  );
}

/** Resume only a matching, already approved service. Never revive an old dev profile. */
export function startInstalledDesktopService(
  packaged: boolean,
  profile: string,
  version: string,
) {
  if (
    process.platform !== "win32" ||
    !packaged ||
    process.env.NEARLINK_USER_DATA ||
    process.env.NEARLINK_INSTALLED_SERVICE === "1"
  )
    return false;
  const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  try {
    const registration = execFileSync(
      path.join(system, "reg.exe"),
      [
        "query",
        "HKLM\\SYSTEM\\CurrentControlSet\\Services\\NearLinkDesktopService",
        "/v",
        "ImagePath",
      ],
      {
        windowsHide: true,
        timeout: 3000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const image = /ImagePath\s+REG_(?:EXPAND_)?SZ\s+"([^"\r\n]+)"/.exec(
      registration,
    )?.[1];
    if (!image || path.basename(image).toLowerCase() !== "nearlinkservice.exe")
      return false;
    const root = path.dirname(image);
    const policy = readFileSync(path.join(root, "service-policy.txt"), "utf8");
    const metadata = JSON.parse(
      readFileSync(
        path.join(root, "Client", "resources", "app.asar", "package.json"),
        "utf8",
      ),
    );
    if (!serviceProfileMatches(policy, profile, metadata.version, version))
      return false;
    const result = spawnSync(
      path.join(system, "sc.exe"),
      ["start", "NearLinkDesktopService", "interactive"],
      { windowsHide: true, timeout: 5000, stdio: "ignore" },
    );
    return result.status === 0;
  } catch {
    return false;
  }
}
