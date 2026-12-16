import { captureTask } from "./capture-task";

type WritableVideoTrack = MediaStreamTrack & {
  writable: WritableStream<VideoFrame>;
};
type NativeFrame =
  | ArrayBuffer
  | {
      frame: ArrayBuffer;
      width: number;
      height: number;
      epoch: number;
      secure: boolean;
      dxgi?: boolean;
      notified?: boolean;
      ageMs?: number;
    };

// The worker only responds to pulls. Keep one outstanding read, including
// while Chromium is backpressuring the video writer.
function readFrame(port: MessagePort): Promise<NativeFrame | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      port.onmessage = null;
      reject(Error("采集未返回画面"));
    }, 1500);
    port.onmessage = ({ data }) => {
      clearTimeout(timer);
      port.onmessage = null;
      if (data.error) reject(Error("采集已中断"));
      else resolve(data.frame);
    };
    port.postMessage("frame");
  });
}

export async function dxgiTrack(
  sessionId: string,
  fps: number,
  signal: AbortSignal,
  onFailure: (track: MediaStreamTrack) => void,
  onDesktop?: (
    epoch: number,
    secure: boolean,
    dxgi?: boolean,
    ageMs?: number,
  ) => void,
) {
  const Generator = (
    window as Window & {
      MediaStreamTrackGenerator?: new (options: {
        kind: "video";
      }) => WritableVideoTrack;
    }
  ).MediaStreamTrackGenerator;
  if (!Generator) throw Error("当前 Chromium 无法接入 DXGI 视频帧");
  signal.throwIfAborted();
  const token = crypto.randomUUID();
  let port: MessagePort | undefined;
  let ready!: () => void;
  const connected = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const receive = (event: MessageEvent) => {
    if (
      event.source !== window ||
      event.data?.type !== "nearlink:capture" ||
      event.data.token !== token ||
      !event.ports[0] ||
      port
    )
      return;
    port = event.ports[0];
    ready();
  };
  window.addEventListener("message", receive);
  const close = () => {
    port?.close();
    void window.nearlink.invoke("capture.dxgi.close", token).catch(() => {});
  };
  let track: WritableVideoTrack;
  let firstFrame: NativeFrame | undefined;
  try {
    await captureTask(
      Promise.all([
        window.nearlink.invoke("capture.dxgi.open", sessionId, token),
        connected,
      ]),
      signal,
      5500,
      close,
    );
    signal.throwIfAborted();
    if (!onDesktop) {
      // A successful DuplicateOutput alone doesn't guarantee a usable frame.
      const deadline = performance.now() + 1800;
      while (!firstFrame && performance.now() < deadline) {
        signal.throwIfAborted();
        firstFrame = await readFrame(port!);
        if (!firstFrame) await new Promise((r) => setTimeout(r, 8));
      }
      signal.throwIfAborted();
      if (
        !(firstFrame instanceof ArrayBuffer) ||
        firstFrame.byteLength !== 1920 * 1080 * 4
      )
        throw Error("DXGI 首帧不可用");
    }
    track = new Generator({ kind: "video" });
  } catch (error) {
    close();
    throw error;
  } finally {
    window.removeEventListener("message", receive);
  }
  const writer = track.writable.getWriter();
  const period = 1000 / fps;
  let due = performance.now();
  let lastFrame = due;
  let notified = false;
  const active = () => !signal.aborted && track.readyState !== "ended";
  const read = async () => {
    try {
      if (!active()) return;
      const result = firstFrame ?? (await readFrame(port!));
      firstFrame = undefined;
      if (!active()) return;
      if (result) {
        const meta = result instanceof ArrayBuffer ? undefined : result;
        const bytes = result instanceof ArrayBuffer ? result : result.frame;
        lastFrame = performance.now();
        const init: VideoFrameBufferInit & { transfer: ArrayBuffer[] } = {
          format: "BGRX",
          codedWidth: meta?.width ?? 1920,
          codedHeight: meta?.height ?? 1080,
          timestamp: Math.round(lastFrame * 1000),
          transfer: [bytes],
        };
        const frame = new VideoFrame(bytes, init);
        try {
          await writer.write(frame);
          if (meta && active()) {
            notified = meta.notified === true;
            onDesktop?.(meta.epoch, meta.secure, meta.dxgi, meta.ageMs);
          }
        } finally {
          frame.close();
        }
        due = Math.max(due + period, lastFrame);
      }
      if (onDesktop && performance.now() - lastFrame > 5000)
        throw Error("服务采集未更新");
      if (active()) {
        // A service producer already limits capture to 60 Hz. Let its signal
        // pace pulls instead of racing another independent 60 Hz timer.
        if (notified && fps >= 60) void read();
        else
          setTimeout(
            read,
            result ? Math.max(0, due - performance.now() - 4) : 2,
          );
      }
    } catch {
      const failed = active();
      track.stop();
      if (failed) onFailure(track);
    } finally {
      if (!active()) {
        close();
        await writer.abort().catch(() => {});
      }
    }
  };
  setTimeout(read, 0);
  return track;
}
