import { contextBridge, ipcRenderer } from "electron";
import type { InputResult } from "../src/shared/protocol";
const query = new URLSearchParams(globalThis.location.search);
let inputPort: MessagePort | undefined;
let inputId = 0;
let captureToken: string | undefined;
const pendingInput = new Map<
  number,
  {
    resolve: (v: boolean | InputResult) => void;
    detailed: boolean;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
const clearInput = () => {
  for (const item of pendingInput.values()) {
    clearTimeout(item.timer);
    item.reject(Error("输入通道已关闭"));
  }
  pendingInput.clear();
};
if (query.get("window") === "host") {
  ipcRenderer.on("nearlink:dxgi-port", (event, token) => {
    const port = event.ports[0];
    if (typeof token !== "string" || token !== captureToken) {
      port.close();
      return;
    }
    captureToken = undefined;
    // Only the isolated host window receives this per-session, frame-only
    // port. Passing the port once avoids cloning every full frame through
    // contextBridge. The main process still owns authorization and teardown.
    window.postMessage({ type: "nearlink:capture", token }, "*", [port]);
  });
  ipcRenderer.on("nearlink:input-port", (event) => {
    inputPort?.close();
    clearInput();
    const port = (inputPort = event.ports[0]);
    port.onmessage = ({ data }) => {
      const item = pendingInput.get(data?.id);
      if (!item) return;
      pendingInput.delete(data.id);
      clearTimeout(item.timer);
      if (data.error) item.reject(Error(data.error));
      else
        item.resolve(
          item.detailed
            ? data.result
            : [
                "applied",
                "suppressed-move",
                "already-up",
                "deferred-press",
                "tray-click",
                "tray-drag-start",
              ].includes(data.result),
        );
    };
    port.addEventListener("close", () => {
      if (inputPort === port) {
        inputPort = undefined;
        clearInput();
      }
    });
    port.start();
  });
}
function invoke(method: string, ...args: any[]) {
  if (
    method === "input.motion" &&
    args[0] &&
    (query.get("window") !== "remote" ||
      document.pointerLockElement?.tagName !== "VIDEO")
  )
    return Promise.resolve(false);
  if (query.get("window") === "host" && method === "capture.dxgi.open") {
    captureToken = args[1];
  }
  if (query.get("window") === "host" && method === "capture.dxgi.close") {
    if (captureToken === args[0]) captureToken = undefined;
    return Promise.resolve();
  }
  if (
    query.get("window") === "host" &&
    ["media.input", "media.input.heartbeat", "media.input.stop"].includes(
      method,
    )
  ) {
    if (inputPort) {
      if (method !== "media.input") {
        inputPort.postMessage({
          type: method.endsWith("heartbeat") ? "heartbeat" : "stop",
          sessionId: args[0],
        });
        return Promise.resolve(true);
      }
      if (pendingInput.size >= 128)
        return Promise.reject(Error("输入通道繁忙"));
      const id = ++inputId;
      return new Promise<boolean | InputResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingInput.delete(id);
          reject(Error("输入进程响应超时"));
        }, 4000);
        pendingInput.set(id, {
          resolve,
          reject,
          timer,
          detailed: args[2] === true,
        });
        inputPort!.postMessage({
          type: "input",
          id,
          sessionId: args[0],
          input: args[1],
        });
      });
    }
    if (process.platform === "win32")
      return Promise.reject(Error("Windows输入后台通道尚未就绪"));
    if (method !== "media.input") return Promise.resolve(false);
  }
  return ipcRenderer.invoke("nearlink:invoke", method, ...args);
}
const topics = new Set([
  "state",
  "media",
  "metrics",
  "pcm",
  "release",
  "relative-motion",
  "lock",
  "fullscreen",
  "visibility",
  "updates",
]);
contextBridge.exposeInMainWorld("nearlink", {
  platform: process.platform,
  windowKind: query.get("window") ?? "home",
  peerId: query.get("peer") ?? "",
  invoke,
  on: (topic: string, callback: (payload: any) => void) => {
    if (!topics.has(topic)) throw new Error("不支持的事件");
    const handler = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on("nearlink:" + topic, handler);
    return () => ipcRenderer.removeListener("nearlink:" + topic, handler);
  },
});
