const { app, BrowserWindow } = require("electron"),
  path = require("node:path"),
  assert = require("node:assert/strict");
// Opt-in focused test on Mac. Run npm run native, then npx electron tests/mac-motion.cjs.
const dir = require("node:fs").mkdtempSync(
  path.join(app.getPath("temp"), "nearlink-motion-"),
);
require("node:child_process").execFileSync("clang++", [
  "-std=c++17",
  "-fobjc-arc",
  "-shared",
  "-fPIC",
  "-DNAPI_VERSION=8",
  "-DNODE_GYP_MODULE_NAME=fixture",
  "-I",
  "node_modules/node-api-headers/include",
  "-framework",
  "AppKit",
  "-framework",
  "CoreGraphics",
  "-undefined",
  "dynamic_lookup",
  "tests/fixtures/mac-motion.mm",
  "-o",
  path.join(dir, "appkit-test.node"),
]);
app.setPath("userData", dir);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app
  .whenReady()
  .then(async () => {
    const n = require(
        path.resolve(
          "native/prebuilds/darwin-" + process.arch + "/nearlink.node",
        ),
      ),
      post = require(path.join(dir, "appkit-test.node"));
    const w = new BrowserWindow({
      width: 560,
      height: 300,
      show: false,
      title: "NearLink 鼠标测试",
      webPreferences: { partition: "test-mouse" },
    });
    const wc = w.webContents;
    wc.session.setPermissionRequestHandler((c, p, cb) =>
      cb(c === wc && p === "pointerLock"),
    );
    await w.loadURL(
      "data:text/html;charset=UTF-8," +
        encodeURIComponent(
          '<title>NearLink 本地鼠标测试</title><body style="background:#152335;color:white;font:20px system-ui;padding:28px">NearLink · 本地鼠标测试<br><video></video><script>window.clicks=0;document.onmousedown=()=>clicks++</script>',
        ),
    );
    w.show();
    app.focus({ steal: true });
    w.focus();
    wc.focus();
    await sleep(350);
    try {
      assert(w.isFocused());
      await wc.executeJavaScript(
        "document.querySelector('video').requestPointerLock()",
        true,
      );
      await sleep(80);
      assert(await wc.executeJavaScript("!!document.pointerLockElement"));
      assert(n.setMotion({ enabled: true }));
      n.takeMotion();
      let matched = 0,
        x = 0,
        y = 0,
        count = 0;
      for (let i = 0; i < 20; i++) {
        matched += post();
        const d = n.takeMotion();
        if (d) {
          count++;
          x += d.dx;
          y += d.dy;
        }
      }
      n.setMotion({ enabled: false });
      post();
      assert(!n.takeMotion());
      const clicks = await wc.executeJavaScript(
        "document.exitPointerLock();window.clicks",
      );
      console.log(JSON.stringify({ matched, x, y, count, clicks }));
      assert.equal(count, 20);
      assert.equal(clicks, 0);
      assert.equal(x, 60);
      assert.equal(y, 20);
    } finally {
      n.setMotion({ enabled: false });
      w.destroy();
    }
  })
  .then(() => app.exit(0))
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
