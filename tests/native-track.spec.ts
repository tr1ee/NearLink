import { test, expect, _electron as electron } from "@playwright/test";
import { build } from "esbuild";
import { mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";

test("独立采集进程通过隔离 preload 传输 1080p 服务帧，取消时释放端口", async () => {
  const root = await mkdtemp(path.resolve("work/native-track-"));
  const script = path.join(root, "app.cjs");
  await build({
    entryPoints: ["src/media/dxgi.ts"],
    bundle: true,
    globalName: "Capture",
    outfile: path.join(root, "track.js"),
  });
  await writeFile(
    path.join(root, "host.html"),
    '<video muted autoplay></video><script src="./track.js"></script>',
  );
  await writeFile(
    path.join(root, "native.cjs"),
    `
 exports.openService=()=>true;
 let count=0;
 exports.readService=()=>{
   if(!count++)return undefined;
   const frame=new Uint8Array(1920*1080*4);
   frame.fill(255,0,1920*50*4);
   return {frame:frame.buffer,width:1920,height:1080,epoch:7,secure:false};
 };`,
  );
  await writeFile(
    script,
    `
 const {app,ipcMain,utilityProcess,MessageChannelMain,BrowserWindow}=require("electron");
 app.setPath("userData",__dirname+"/profile");
 let win;
 app.whenReady().then(()=>{
   win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false,preload:${JSON.stringify(path.resolve("dist-electron/preload.cjs"))},sandbox:true,contextIsolation:true}});
   ipcMain.handle("nearlink:invoke",async(event,method,session,token)=>{
     if(method!=="capture.dxgi.open"||session!=="fixture")throw Error("invalid call");
     const child=utilityProcess.fork(${JSON.stringify(path.resolve("dist-electron/capture-worker.cjs"))});
     const {port1,port2}=new MessageChannelMain();
     global.exited=false;
     child.once("exit",()=>{global.exited=true});
     child.once("spawn",()=>child.postMessage({mapping:"test",nativePath:__dirname+"/native.cjs"},[port1]));
     await new Promise(resolve=>child.once("message",resolve));
     event.sender.postMessage("nearlink:dxgi-port",token,[port2]);
     return true;
   });
   win.loadFile(__dirname+"/host.html",{query:{window:"host"}});
 });`,
  );
  const app = await electron.launch({ args: [script] });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!(window as any).Capture);
    const result = await page.evaluate(async () => {
      const video = document.querySelector("video")!;
      const controller = new AbortController();
      let frames = 0,
        failed = false,
        epoch = 0;
      const track = await (window as any).Capture.dxgiTrack(
        "fixture",
        60,
        controller.signal,
        () => {
          failed = true;
        },
        (e: number) => {
          frames++;
          epoch = e;
        },
      );
      video.srcObject = new MediaStream([track]);
      await video.play();
      const start = performance.now();
      while (frames < 30 && performance.now() - start < 5000)
        await new Promise((r) => setTimeout(r, 10));
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(video, 0, 0);
      const pixel = ctx.getImageData(0, 0, 1, 1).data[0];
      const width = video.videoWidth,
        height = video.videoHeight;
      controller.abort();
      track.stop();
      return { failed, frames, epoch, width, height, pixel };
    });
    expect(result).toMatchObject({
      failed: false,
      epoch: 7,
      width: 1920,
      height: 1080,
      pixel: 255,
    });
    expect(result.frames).toBeGreaterThanOrEqual(30);
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).exited))
      .toBe(true);
  } finally {
    await app.close();
  }
});
