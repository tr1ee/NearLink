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
 exports.open=()=>true;
 exports.read=()=>{
   if(!count++)return undefined;
   const frame=new Uint32Array(1920*1080);
   frame.fill(0xff808080);
   return frame.buffer;
 };
 exports.openService=()=>true;
 let count=0;
 exports.readService=()=>{
   if(!count++)return undefined;
   const frame=new Uint8Array(1920*1080*4);
   frame.fill(255,0,1920*50*4);
   return {frame:frame.buffer,width:1920,height:1080,epoch:count>12?8:7,secure:count>12,dxgi:count<=12,notified:true,ageMs:2};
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
     if(method!=="capture.dxgi.open"||!["fixture","direct"].includes(session))throw Error("invalid call");
     const child=utilityProcess.fork(${JSON.stringify(path.resolve("dist-electron/capture-worker.cjs"))});
     const {port1,port2}=new MessageChannelMain();
     global.exited=false;
     child.once("exit",()=>{global.exited=true});
     child.once("spawn",()=>child.postMessage({mapping:session==="fixture"?"test":undefined,nativePath:__dirname+"/native.cjs"},[port1]));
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
      const paths = new Set<string>();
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
        (e: number, secure: boolean, dxgi: boolean, age: number) => {
          paths.add([e, secure, dxgi, age].join("/"));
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
      return { failed, frames, epoch, width, height, pixel, paths: [...paths] };
    });
    expect(result).toMatchObject({
      failed: false,
      epoch: 8,
      paths: ["7/false/true/2", "8/true/false/2"],
      width: 1920,
      height: 1080,
      pixel: 255,
    });
    expect(result.frames).toBeGreaterThanOrEqual(30);
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).exited))
      .toBe(true);
    const direct = await page.evaluate(async () => {
      const abort = new AbortController(),
        video = document.createElement("video");
      video.muted = true;
      document.body.append(video);
      const t = await (window as any).Capture.dxgiTrack(
        "direct",
        60,
        abort.signal,
        () => {},
      );
      video.srcObject = new MediaStream([t]);
      await video.play();
      await new Promise<void>((resolve) =>
        video.requestVideoFrameCallback(() => resolve()),
      );
      const size = [video.videoWidth, video.videoHeight];
      const c = document.createElement("canvas").getContext("2d")!;
      c.drawImage(video, 0, 0);
      const pixel = c.getImageData(0, 0, 1, 1).data[0];
      abort.abort();
      t.stop();
      return { size, pixel };
    });
    expect(direct.size).toEqual([1920, 1080]);
    expect(direct.pixel).toBeGreaterThan(120);
    expect(direct.pixel).toBeLessThan(136);
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).exited))
      .toBe(true);
  } finally {
    await app.close();
  }
});
