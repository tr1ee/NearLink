import { useEffect, useRef, useState } from "react";
import {
  Monitor,
  Gamepad2,
  MousePointer2,
  Folder,
  Volume2,
  VolumeX,
  Minimize,
  Maximize,
  SlidersHorizontal,
  Activity,
  ChevronDown,
  ArrowLeft,
  Download,
  X,
  Play,
  Square,
} from "lucide-react";
import { api, useSnapshot, message, bytes } from "./hooks";
import { ChromiumMediaEngine } from "./media/engine";
import type {
  Metrics,
  Quality,
  BenchmarkViewport,
  WindowsInputAccess,
} from "./shared/protocol";
import { videoPoint } from "./shared/geometry";
import { measureLatency, type LatencyResult } from "./media/benchmark";
import { ErrorNote, StatusDot } from "./components";
import { isModifier, remoteKeyAction } from "./media/keyboard";
import { RelativeMotion } from "./media/relative-motion";
import { inputAccessWarning } from "./media/input-access";
const mouseButtonMask = [1, 4, 2]; // DOM order: left, middle, right.
export default function Session() {
  const [isFullscreen, setIsFullscreen] = useState(true);
  const [gameMode, setGameMode] = useState(false);
  const [locked, setLocked] = useState(false);
  const [sensitivity, setSensitivity] = useState(() => {
    const saved = Number(localStorage.getItem("relativeSensitivity"));
    return Number.isFinite(saved) && saved >= 5 && saved <= 100 ? saved : 40;
  });
  const sensitivityRef = useRef(sensitivity);
  sensitivityRef.current = sensitivity;
  const absoluteAfter = useRef(0);
  const [hostVersion, setHostVersion] = useState("");
  const [inputAccess, setInputAccess] = useState<WindowsInputAccess>();
  const gameModeRef = useRef(false);
  gameModeRef.current = gameMode;
  const relativeHeld = useRef(new Set<number>());
  const [pixelMode, setPixelMode] = useState(false);
  const [videoSize, setVideoSize] = useState({ width: 0, height: 0 });
  const { state } = useSnapshot();
  const video = useRef<HTMLVideoElement>(null);
  const ime = useRef<HTMLTextAreaElement>(null);
  const engine = useRef<ChromiumMediaEngine | null>(null);
  const samples = useRef<Metrics[]>([]);
  const latency = useRef<LatencyResult | null>(null);
  const benchmarkViewport = useRef<BenchmarkViewport | null>(null);
  const forwarded = useRef(new Map<string, string>());
  const pressedButtons = useRef(new Map<number, number>());
  const buttonCheckPending = useRef(false);
  const buttonPressEpoch = useRef(0);
  const keyboardEpoch = useRef(0);
  const lastPoint = useRef({ x: 0.5, y: 0.5 });
  const lastRawMouse = useRef<{ x: number; y: number; at: number } | null>(
    null,
  );
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [visible, setVisible] = useState(true);
  const [panel, setPanel] = useState<"quality" | "diagnostics" | null>(null);
  const [volume, setVolume] = useState(1);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [probing, setProbing] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const hide = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const session = state?.session;
  useEffect(() => {
    setGameMode(!!session?.gameStream && !session.viewOnly);
  }, [session?.id, session?.gameStream, session?.viewOnly]);
  const canControl = session?.state === "connected" && !session.viewOnly;
  const inputEnabled = canControl && !panel && !probing;
  const inputAllowed = useRef(false);
  inputAllowed.current = inputEnabled;
  useEffect(() => {
    let valid = true;
    setHostVersion("");
    setInputAccess(undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (!session?.peerId || session.state !== "connected") return;
      await api
        .invoke("device.info", session.peerId)
        .then((info) => {
          if (valid && typeof info?.version === "string")
            setHostVersion(info.version.slice(0, 32));
          if (valid) setInputAccess(info?.inputWorker?.access);
        })
        .catch(() => {
          if (valid) setInputAccess(undefined);
        });
      if (valid) timer = setTimeout(() => void refresh(), 2000);
    };
    void refresh();
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [session?.peerId, session?.state]);
  const peer = state?.devices.find((d) => d.id === session?.peerId);
  const focusedPanel = useRef(false);
  focusedPanel.current = !!panel;
  useEffect(() => {
    const e = new ChromiumMediaEngine(video.current!);
    engine.current = e;
    e.onStats = (m) => {
      setMetrics(m);
      samples.current.push(m);
      if (samples.current.length > 28800) samples.current.shift();
    };
    e.onState = (s) => {
      if (
        ![
          "new",
          "connecting",
          "connected",
          "closed",
          "display-changed",
        ].includes(s)
      )
        setError(s === "disconnected" ? "连接中断，正在恢复…" : s);
    };
    void api
      .invoke("state")
      .then((s) => {
        if (
          s.session?.role === "controller" &&
          s.session.state !== "reconnecting"
        )
          return e.start(s.session);
      })
      .catch((err) => setError(message(err)));
    const off = api.on("release", () => {
      if (document.pointerLockElement) document.exitPointerLock();
      clearInput(false);
      abort.current?.abort();
    });
    return () => {
      off();
      clearInput();
      e.dispose();
      abort.current?.abort();
      if (hide.current) clearTimeout(hide.current);
    };
  }, []);
  useEffect(() => {
    engine.current?.setVolume(volume);
  }, [volume]);
  useEffect(() => {
    if (session?.state === "connected") setError("");
  }, [session?.state]);
  function reveal() {
    setVisible(true);
    if (hide.current) clearTimeout(hide.current);
    hide.current = setTimeout(() => {
      if (!focusedPanel.current) setVisible(false);
    }, 2200);
  }
  useEffect(() => {
    reveal();
  }, []);
  useEffect(() => api.on("fullscreen", setIsFullscreen), []);
  useEffect(() => {
    const cancel = () => {
      if (document.pointerLockElement) document.exitPointerLock();
      clearInput();
    };
    const visibility = () => {
      if (document.hidden) cancel();
    };
    const up = (event: MouseEvent) => {
      if (relativeHeld.current.delete(event.button)) {
        engine.current?.input({
          type: "button",
          relative: true,
          button: event.button,
          down: false,
          x: 0,
          y: 0,
        });
        return;
      }
      finishButton(
        event.button,
        point(event) ?? lastPoint.current,
        event.timeStamp,
      );
    };
    const pointerState = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && pressedButtons.current.size)
        reconcileButtons(
          event.buttons,
          point(event) ?? lastPoint.current,
          event.timeStamp,
          event.type === "pointerup" ? "pointerup" : "pointer-move",
        );
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("mouseup", up, true);
    window.addEventListener("pointerup", pointerState, true);
    window.addEventListener("pointermove", pointerState, true);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("mouseup", up, true);
      window.removeEventListener("pointerup", pointerState, true);
      window.removeEventListener("pointermove", pointerState, true);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  useEffect(() => {
    const focus = () => {
      if (!focusedPanel.current) focusInput();
    };
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("focus", focus);
    };
  }, [gameMode]);
  useEffect(() => {
    if (!panel && canControl) focusInput();
  }, [panel, canControl, isFullscreen, gameMode]);
  useEffect(() => {
    if (!inputEnabled) clearInput();
    return () => {
      if (document.pointerLockElement) document.exitPointerLock();
    };
  }, [inputEnabled, session?.displayId]);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const motion = new RelativeMotion();
    let token = "";
    let native = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    let bufferX = 0,
      bufferY = 0;
    const emit = (dx: number, dy: number) => {
      if (document.pointerLockElement !== v || !inputAllowed.current) return;
      const event = motion.take(dx, dy, sensitivityRef.current);
      if (event) engine.current?.input(event);
    };
    const stop = () => {
      if (token) void api.invoke("input.motion", null).catch(() => {});
      clearTimeout(fallback);
      fallback = undefined;
      native = false;
      token = "";
      bufferX = bufferY = 0;
      motion.reset();
    };
    const off = api.on("relative-motion", (event) => {
      if (!token || event?.token !== token) return;
      native = true;
      clearTimeout(fallback);
      fallback = undefined;
      bufferX = bufferY = 0;
      emit(event.dx, event.dy);
    });
    const change = () => {
      const active = document.pointerLockElement === v;
      stop();
      clearInput();
      setLocked(active);
      if (active) {
        // Fence outstanding absolute motion on the unordered channel before
        // sending relative deltas so the old cursor cannot recenter the game.
        engine.current?.release();
        if (api.platform === "darwin") {
          token = crypto.randomUUID();
          const pending = token;
          void api
            .invoke("input.motion", pending)
            .catch(() => false)
            .then((ok) => {
              if (token === pending && !ok) {
                const dx = bufferX,
                  dy = bufferY;
                stop();
                emit(dx, dy);
              }
            });
        }
        setVisible(false);
        v.focus({ preventScroll: true });
      } else {
        absoluteAfter.current = performance.now() + 80;
        reveal();
        if (inputAllowed.current)
          (gameModeRef.current ? video.current : ime.current)?.focus({
            preventScroll: true,
          });
      }
    };
    const relativeMove = (e: MouseEvent) => {
      if (document.pointerLockElement !== v || !inputAllowed.current || native)
        return;
      // Wait for the first AppKit motion before choosing a source. If the
      // OS never delivers one, keep using document events, even without a drag.
      if (!token) return emit(e.movementX, e.movementY);
      bufferX += e.movementX;
      bufferY += e.movementY;
      if (fallback === undefined)
        fallback = setTimeout(() => {
          const dx = bufferX,
            dy = bufferY;
          stop();
          emit(dx, dy);
        }, 40);
    };
    document.addEventListener("pointerlockchange", change);
    document.addEventListener("mousemove", relativeMove, true);
    const move = (event: Event) => {
      if (
        document.pointerLockElement === v ||
        performance.now() < absoluteAfter.current
      )
        return;
      if (
        !(event instanceof PointerEvent) ||
        event.pointerType !== "mouse" ||
        !inputAllowed.current
      )
        return;
      const p = videoPoint(
        event.clientX,
        event.clientY,
        v.getBoundingClientRect(),
        v.videoWidth,
        v.videoHeight,
      );
      reconcileButtons(
        event.buttons,
        p ?? lastPoint.current,
        event.timeStamp,
        "pointer-move",
      );
      if (p) {
        lastRawMouse.current = {
          x: event.clientX,
          y: event.clientY,
          at: event.timeStamp,
        };
        lastPoint.current = p;
        engine.current?.input({ type: "move", ...p, seq: 0 });
      }
    };
    if ("onpointerrawupdate" in v)
      v.addEventListener("pointerrawupdate", move, { passive: true });
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (
        inputAllowed.current &&
        (document.pointerLockElement === v || point(e))
      )
        engine.current?.input({
          type: "wheel",
          dx: Math.max(-2000, Math.min(2000, e.deltaX)),
          dy: Math.max(-2000, Math.min(2000, e.deltaY)),
        });
    };
    v.addEventListener("wheel", wheel, { passive: false });
    return () => {
      document.removeEventListener("pointerlockchange", change);
      off();
      stop();
      document.removeEventListener("mousemove", relativeMove, true);
      v.removeEventListener("pointerrawupdate", move);
      v.removeEventListener("wheel", wheel);
    };
  }, []);
  function finishButton(
    button: number,
    position: { x: number; y: number },
    at: number,
  ) {
    const downAt = pressedButtons.current.get(button);
    if (downAt === undefined || downAt > at) return false;
    pressedButtons.current.delete(button);
    if (!pressedButtons.current.size)
      video.current?.classList.remove("local-drag");
    buttonPressEpoch.current++;
    engine.current?.input({ type: "button", button, down: false, ...position });
    return true;
  }
  function reconcileButtons(
    buttons: number,
    position: { x: number; y: number },
    at: number,
    source: "pointerup" | "pointer-move" | "mac-button-state",
  ) {
    for (const button of pressedButtons.current.keys()) {
      if (
        !(buttons & mouseButtonMask[button]) &&
        finishButton(button, position, at) &&
        source !== "pointerup"
      )
        noteMissingButtonUp(source);
    }
  }
  function noteMissingButtonUp(
    source: "pointer-move" | "mac-button-state" | "next-press",
  ) {
    void api.invoke("diagnostics.button-recovery", source).catch(() => {});
  }
  function scheduleButtonCheck() {
    if (buttonCheckPending.current || !pressedButtons.current.size) return;
    buttonCheckPending.current = true;
    setTimeout(async () => {
      try {
        if (!pressedButtons.current.size) return;
        const epoch = buttonPressEpoch.current;
        const mask = await api.invoke<number | null>("input.local-buttons");
        if (epoch === buttonPressEpoch.current && typeof mask === "number")
          reconcileButtons(
            mask,
            lastPoint.current,
            Infinity,
            "mac-button-state",
          );
      } catch {
        // Browser events still handle release if local state is unavailable.
      } finally {
        buttonCheckPending.current = false;
        scheduleButtonCheck();
      }
    }, 32);
  }
  function clearInput(send = true) {
    const held =
      pressedButtons.current.size ||
      forwarded.current.size ||
      relativeHeld.current.size;
    relativeHeld.current.clear();
    pressedButtons.current.clear();
    buttonPressEpoch.current++;
    forwarded.current.clear();
    lastRawMouse.current = null;
    keyboardEpoch.current++;
    video.current?.classList.remove("remote-cursor-only", "local-drag");
    if (send && held) engine.current?.release();
  }
  function point(e: { clientX: number; clientY: number }) {
    const v = video.current;
    return v
      ? videoPoint(
          e.clientX,
          e.clientY,
          v.getBoundingClientRect(),
          v.videoWidth,
          v.videoHeight,
        )
      : null;
  }
  useEffect(() => {
    if (!gameMode || !inputEnabled) return;
    const handle = (e: KeyboardEvent) => {
      if (!inputAllowed.current || !e.code || e.code === "Unidentified") return;
      if (
        e.code === "KeyM" &&
        e.ctrlKey &&
        e.shiftKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (e.type === "keydown" && !e.repeat) {
          if (document.pointerLockElement) document.exitPointerLock();
          else lockPointer();
        }
        return;
      }
      if (e.code === "Escape" && document.pointerLockElement) {
        e.preventDefault();
        e.stopPropagation();
        document.exitPointerLock();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "keydown") {
        if (e.repeat || forwarded.current.has(e.code)) return;
        forwarded.current.set(e.code, e.code);
        engine.current?.input({
          type: "key",
          code: e.code,
          down: true,
          physical: true,
        });
      } else if (forwarded.current.delete(e.code)) {
        engine.current?.input({
          type: "key",
          code: e.code,
          down: false,
          physical: true,
        });
      }
      if (e.type === "keyup" && e.code.startsWith("Meta") && !e.metaKey) {
        for (const code of forwarded.current.keys())
          if (!isModifier(code)) {
            forwarded.current.delete(code);
            engine.current?.input({
              type: "key",
              code,
              down: false,
              physical: true,
            });
          }
      }
    };
    window.addEventListener("keydown", handle, true);
    window.addEventListener("keyup", handle, true);
    video.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("keydown", handle, true);
      window.removeEventListener("keyup", handle, true);
      clearInput();
    };
  }, [gameMode, inputEnabled, session?.displayId]);
  function lockPointer() {
    if (!engine.current?.relativePointerSupported) {
      setError(
        "相对鼠标需 Windows 实际运行 0.1.18 或更新版本，请检查性能诊断中的版本。",
      );
      focusInput();
      return;
    }
    const v = video.current;
    if (!v) return;
    clearInput();
    v.focus({ preventScroll: true });
    void v
      .requestPointerLock()
      .catch(() => setError("未能锁定鼠标，请聚焦远控窗口后重试。"));
  }
  function focusInput() {
    (gameMode ? video.current : ime.current)?.focus({ preventScroll: true });
  }
  function keyDown(e: React.KeyboardEvent) {
    if (!inputAllowed.current) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const action = remoteKeyAction(e, session?.remotePlatform ?? "");
    if (action === "paste") {
      e.preventDefault();
      const epoch = keyboardEpoch.current;
      void api
        .invoke("clipboard.flush")
        .then(() => {
          if (epoch !== keyboardEpoch.current) return;
          engine.current?.input({ type: "paste" });
          // Native paste releases its temporary modifiers. Restore only keys
          // still physically held, so the next Ctrl/Cmd shortcut also works.
          for (const code of forwarded.current.values())
            if (isModifier(code))
              engine.current?.input({ type: "key", code, down: true });
        })
        .catch((err) => setError(message(err)));
      return;
    }
    if (action === "text") return;
    e.preventDefault();
    const code = e.code;
    forwarded.current.set(e.code, code);
    engine.current?.input({ type: "key", code, down: true });
  }
  function keyUp(e: React.KeyboardEvent) {
    // macOS can omit a letter's keyup while Command is held. End those keys
    // when Command is released so Win shortcuts cannot leave repeating keys.
    if (state?.platform === "darwin" && e.code.startsWith("Meta") && !e.metaKey)
      for (const [local, remote] of forwarded.current) {
        if (!isModifier(local)) {
          engine.current?.input({ type: "key", code: remote, down: false });
          forwarded.current.delete(local);
        }
      }
    const code = forwarded.current.get(e.code);
    if (code) {
      e.preventDefault();
      engine.current?.input({ type: "key", code, down: false });
      forwarded.current.delete(e.code);
    }
  }
  function commit(e: React.FormEvent<HTMLTextAreaElement>) {
    if (gameMode || (e.nativeEvent as InputEvent).isComposing) return;
    const text = e.currentTarget.value;
    if (text && inputAllowed.current) {
      engine.current?.input({ type: "text", text });
    }
    e.currentTarget.value = "";
  }
  async function applyQuality(q: Quality, displayId = session?.displayId) {
    try {
      if (displayId !== session?.displayId) clearInput();
      await engine.current?.reconfigure(q, displayId!);
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }
  async function probe() {
    if (!video.current || !engine.current) return;
    if (
      !benchmarkViewport.current ||
      benchmarkViewport.current.displayId !== session?.displayId
    ) {
      setError("请先在当前显示器打开对端性能测试画面。");
      return;
    }
    setError("");
    setProbing(true);
    setProgress(0);
    const controller = (abort.current = new AbortController());
    try {
      latency.current = await measureLatency(
        video.current,
        engine.current,
        controller.signal,
        setProgress,
        benchmarkViewport.current,
      );
    } catch (e) {
      setError(message(e));
    } finally {
      setProbing(false);
    }
  }
  async function exportReport() {
    try {
      await api.invoke("diagnostics.export", {
        metrics: samples.current,
        latency: latency.current,
        notes:
          "是否满足4K60与8小时稳定性验收，须结合实际测试时长、动态内容、硬件及网络条件判断。",
      });
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <div className="session-shell" onContextMenu={(e) => e.preventDefault()}>
      <div className={"session-viewport " + (pixelMode ? "pixel-mode" : "")}>
        <div className="video-surface">
          <video
            ref={video}
            tabIndex={-1}
            autoPlay
            playsInline
            draggable={false}
            className="remote-video"
            style={
              pixelMode && videoSize.width
                ? {
                    width: videoSize.width / devicePixelRatio,
                    height: videoSize.height / devicePixelRatio,
                  }
                : undefined
            }
            onResize={() => {
              const current = video.current;
              if (!current) return;
              const { videoWidth: width, videoHeight: height } = current;
              setVideoSize({ width, height });
              if (width && height && session)
                void api
                  .invoke(
                    "window.remote-video-size",
                    session.id,
                    session.displayId,
                    width,
                    height,
                  )
                  .catch(() => {});
            }}
            onDragStart={(e) => e.preventDefault()}
            onPointerEnter={(e) => {
              e.currentTarget.classList.toggle(
                "remote-cursor-only",
                inputEnabled && !!point(e),
              );
            }}
            onPointerLeave={(e) =>
              e.currentTarget.classList.remove("remote-cursor-only")
            }
            onPointerMove={(e) => {
              if (
                document.pointerLockElement === e.currentTarget ||
                performance.now() < absoluteAfter.current
              )
                return;
              if (e.clientY < 70) reveal();
              const p = point(e);
              e.currentTarget.classList.toggle(
                "remote-cursor-only",
                inputEnabled &&
                  !!p &&
                  (!pressedButtons.current.size ||
                    document.elementFromPoint(e.clientX, e.clientY) ===
                      e.currentTarget),
              );
              if (!inputEnabled) return;
              const raw = lastRawMouse.current;
              if (
                raw &&
                e.pointerType === "mouse" &&
                (e.timeStamp < raw.at ||
                  (e.timeStamp - raw.at < 30 &&
                    e.clientX === raw.x &&
                    e.clientY === raw.y))
              )
                return;
              if (p) {
                lastPoint.current = p;
                engine.current?.input({ type: "move", ...p, seq: 0 });
              }
            }}
            onPointerDown={(e) => {
              if (document.pointerLockElement === e.currentTarget) return;
              if (
                inputEnabled &&
                e.pointerType === "mouse" &&
                point(e) &&
                e.button >= 0 &&
                e.button <= 2
              )
                e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onMouseDown={(e) => {
              if (!inputEnabled || e.button < 0 || e.button > 2) return;
              if (document.pointerLockElement === e.currentTarget) {
                e.preventDefault();
                relativeHeld.current.add(e.button);
                engine.current?.input({
                  type: "button",
                  relative: true,
                  button: e.button,
                  down: true,
                  x: 0,
                  y: 0,
                });
                return;
              }
              const p = point(e);
              if (p) {
                // Keep the hidden IME field focused. Otherwise the browser's
                // default pointer action focuses the video *after* this handler.
                e.preventDefault();
                // A real press ends the post-unlock cursor warp guard.
                absoluteAfter.current = 0;
                if (finishButton(e.button, lastPoint.current, e.timeStamp))
                  noteMissingButtonUp("next-press");
                lastPoint.current = p;
                if (ime.current) {
                  ime.current.style.left = `${e.clientX}px`;
                  ime.current.style.top = `${e.clientY}px`;
                }
                focusInput();
                buttonPressEpoch.current++;
                pressedButtons.current.set(e.button, e.timeStamp);
                e.currentTarget.classList.add("remote-cursor-only", "local-drag");
                engine.current?.input({
                  type: "button",
                  button: e.button as 0 | 1 | 2,
                  down: true,
                  ...p,
                });
                const capabilities = (
                  e.nativeEvent as MouseEvent & {
                    sourceCapabilities?: { firesTouchEvents: boolean };
                  }
                ).sourceCapabilities;
                if (
                  state?.platform === "darwin" &&
                  !capabilities?.firesTouchEvents
                )
                  scheduleButtonCheck();
              }
            }}
            onPointerCancel={() => clearInput()}
            onLostPointerCapture={() => {
              // The compatibility mouseup can follow pointer capture loss.
              const epoch = buttonPressEpoch.current;
              setTimeout(() => {
                if (
                  buttonPressEpoch.current === epoch &&
                  pressedButtons.current.size
                )
                  clearInput();
              }, 0);
            }}
          />
        </div>
      </div>
      <textarea
        ref={ime}
        disabled={!canControl || gameMode}
        className="ime-input"
        aria-label="远程键盘输入"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onKeyDown={keyDown}
        onKeyUp={keyUp}
        onInput={commit}
        onCompositionEnd={(e) => {
          if (inputAllowed.current && !gameMode && e.data)
            engine.current?.input({ type: "text", text: e.data });
          e.currentTarget.value = "";
        }}
        onBlur={() => clearInput()}
      />
      <div className="toolbar-reveal" onMouseEnter={reveal} />
      <nav
        className={"session-toolbar " + (visible || panel ? "shown" : "")}
        aria-label="远控工具栏"
        onMouseEnter={() => {
          if (hide.current) clearTimeout(hide.current);
          setVisible(true);
        }}
        onMouseLeave={reveal}
      >
        <span className="session-peer">
          <StatusDot online={session?.state === "connected"} />
          {peer?.name ?? "正在连接"}
          {session?.viewOnly && <small>仅观看</small>}
          {session?.gameStream && <small>游戏串流</small>}
        </span>
        <i />
        <label className="display-select">
          <Monitor size={18} />
          <select
            aria-label="选择显示器"
            value={session?.displayId ?? ""}
            onChange={(e) =>
              void applyQuality(session!.quality, e.target.value).finally(() =>
                focusInput(),
              )
            }
          >
            {session?.displays.map((d, i) => (
              <option value={d.id} key={d.id}>{`显示器 ${i + 1}`}</option>
            ))}
          </select>
        </label>
        <button onClick={() => void api.invoke("files.open", session?.peerId)}>
          <Folder size={18} />
          文件
        </button>
        <button
          onClick={() => setPanel(panel === "quality" ? null : "quality")}
          title="分辨率与帧率"
        >
          <SlidersHorizontal size={18} />
          画质
        </button>
        {session?.remotePlatform === "win32" && canControl && (
          <>
            <button
              aria-pressed={gameMode}
              aria-label="游戏键盘"
              disabled={!!panel || probing}
              title="游戏键盘 · 按物理键位发送，关闭后恢复文字输入"
              onClick={() => {
                clearInput();
                setGameMode(!gameMode);
                setError("");
                reveal();
              }}
            >
              <Gamepad2 size={18} />
              游戏键盘
            </button>
            {gameMode && (
              <button
                aria-label="锁定鼠标"
                title="直接移动鼠标转动视角 · Ctrl + Shift + M 锁定，Esc 释放"
                disabled={!!panel || probing}
                onClick={lockPointer}
              >
                <MousePointer2 size={16} />
                锁定鼠标
              </button>
            )}
          </>
        )}
        <button
          aria-label={volume ? "静音" : "开启声音"}
          onClick={() => {
            setVolume(volume ? 0 : 1);
            focusInput();
          }}
        >
          {volume ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>
        <button
          onClick={() =>
            void api.invoke("window.fullscreen").then(() => focusInput())
          }
          title={isFullscreen ? "退出全屏" : "进入全屏"}
        >
          {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
        </button>
        <button
          aria-label="性能诊断"
          onClick={() =>
            setPanel(panel === "diagnostics" ? null : "diagnostics")
          }
        >
          <Activity size={18} />
        </button>
        <i />
        <button
          className="danger"
          onClick={() => void api.invoke("session.disconnect")}
        >
          断开
        </button>
      </nav>
      {locked && (
        <div className="pointer-lock-hint">移动鼠标转动视角 · Esc 释放</div>
      )}
      {session?.state !== "connected" ? (
        <div className="connection-overlay">
          <div className="connection-spinner" />
          <h2>
            {session?.state === "reconnecting"
              ? "正在恢复连接"
              : "正在连接远程桌面"}
          </h2>
          <p>{session?.reason ?? "正在建立加密音视频通道"}</p>
          <button onClick={() => void api.invoke("session.disconnect")}>
            取消连接
          </button>
        </div>
      ) : null}
      {panel ? (
        <aside className="session-panel">
          <ErrorNote text={inputAccessWarning(inputAccess)} />
          <header>
            <h2>{panel === "quality" ? "画质设置" : "性能诊断"}</h2>
            <button
              className="icon-button"
              aria-label="关闭面板"
              onClick={() => {
                setPanel(null);
                reveal();
              }}
            >
              <X size={18} />
            </button>
          </header>
          {panel === "quality" && session ? (
            <>
              {session.gameStream && (
                <p className="fine-print">
                  优先使用 DXGI 与 H.265。游戏中按 Ctrl + Shift + M
                  锁定鼠标，直接移动即可转动视角。按 Esc
                  释放。文字输入时可关闭游戏键盘。
                </p>
              )}
              {session.remotePlatform === "win32" && canControl && (
                <label className="setting-field">
                  锁定鼠标灵敏度 · {sensitivity}%
                  <input
                    type="range"
                    min={5}
                    max={100}
                    step={5}
                    value={sensitivity}
                    aria-label="锁定鼠标灵敏度"
                    onChange={(event) => {
                      setSensitivity(Number(event.target.value));
                      localStorage.setItem(
                        "relativeSensitivity",
                        event.target.value,
                      );
                    }}
                  />
                </label>
              )}
              <div className="quality-presets">
                {session.gameStream && (
                  <button
                    onClick={() =>
                      void applyQuality({ height: 1080, fps: 60, auto: false })
                    }
                  >
                    游戏 1080p
                  </button>
                )}
                <button
                  onClick={() =>
                    void applyQuality({
                      height: 2160,
                      fps: session.quality.fps,
                      auto: false,
                    })
                  }
                >
                  原生清晰
                </button>
                <button
                  onClick={() =>
                    void applyQuality({
                      height: 2160,
                      fps: session.quality.fps,
                      auto: true,
                    })
                  }
                >
                  自动流畅
                </button>
              </div>
              <label className="setting-field">
                画面显示
                <select
                  value={pixelMode ? "pixel" : "fit"}
                  onChange={(e) => setPixelMode(e.target.value === "pixel")}
                >
                  <option value="fit">适应窗口</option>
                  <option value="pixel">原始像素 · 100%（可滚动）</option>
                </select>
              </label>
              <p className="fine-print">
                当前接收 {videoSize.width || "—"} × {videoSize.height || "—"}
                。原生清晰保持源屏分辨率（最高4K），网络不足时可切回自动流畅。
              </p>
              <label className="setting-field">
                分辨率上限
                <select
                  value={session.quality.height}
                  onChange={(e) =>
                    void applyQuality({
                      ...session.quality,
                      height: Number(e.target.value) as Quality["height"],
                    })
                  }
                >
                  <option value="2160">4K · 3840 × 2160</option>
                  <option value="1440">1440p</option>
                  <option value="1080">1080p</option>
                  <option value="720">720p</option>
                </select>
              </label>
              <label className="setting-field">
                目标帧率
                <select
                  value={session.quality.fps}
                  onChange={(e) =>
                    void applyQuality({
                      ...session.quality,
                      fps: Number(e.target.value) as Quality["fps"],
                    })
                  }
                >
                  <option value="30">30 fps</option>
                  <option value="60">60 fps</option>
                  <option value="120" disabled={!session.allow120}>
                    120 fps{!session.allow120 ? " · 待实测验证" : ""}
                  </option>
                </select>
              </label>
              <div className="setting-row">
                <span>
                  低延迟自动调整<small>网络或性能不足时自动降低画质。</small>
                </span>
                <button
                  className={"toggle " + (session.quality.auto ? "on" : "")}
                  role="switch"
                  aria-label="低延迟自动调整"
                  aria-checked={session.quality.auto}
                  onClick={() =>
                    void applyQuality({
                      ...session.quality,
                      auto: !session.quality.auto,
                    })
                  }
                >
                  <span />
                </button>
              </div>
              <p className="fine-print">
                实际画面以源显示器、两端编解码能力和网络为限。源桌面低于4K时不放大凑分辨率。
              </p>
              <label className="setting-field">
                播放音量
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                />
              </label>
            </>
          ) : (
            <>
              <div className="metric-grid">
                <Metric
                  label="实际分辨率"
                  value={
                    metrics?.width
                      ? `${metrics.width} × ${metrics.height}`
                      : "等待画面"
                  }
                />
                <Metric
                  label="呈现帧率"
                  value={metrics ? `${metrics.renderFps.toFixed(1)} fps` : "—"}
                />
                <Metric
                  label="采集 / 编码 / 解码 fps"
                  value={
                    metrics
                      ? `${metrics.captureFps.toFixed(1)} / ${metrics.encodeFps.toFixed(1)} / ${metrics.decodeFps.toFixed(1)}`
                      : "—"
                  }
                />
                <Metric
                  label="串流模式"
                  value={session?.gameStream ? "游戏串流" : "桌面"}
                />
                <Metric
                  label="被控端运行版本"
                  value={hostVersion || "未报告"}
                />
                <Metric
                  label="视频采集"
                  value={
                    metrics?.captureFallback
                      ? "Chromium（DXGI 回退）"
                      : metrics?.captureBackend === "service"
                        ? metrics.serviceCapture === "dxgi"
                          ? "服务 · DXGI"
                          : metrics.serviceCapture === "gdi"
                            ? "服务 · BitBlt"
                            : "Windows 服务"
                        : metrics?.captureBackend === "dxgi"
                          ? "DXGI"
                          : metrics?.captureBackend === "chromium"
                            ? "Chromium"
                            : "—"
                  }
                />
                {metrics?.serviceFrameAgeMs !== undefined && (
                  <Metric
                    label="服务帧读取延迟（估计）"
                    value={`${metrics.serviceFrameAgeMs.toFixed(0)} ms`}
                  />
                )}
                <Metric
                  label="目标 / 采集配置 fps"
                  value={
                    metrics
                      ? `${metrics.targetFps ?? "—"} / ${metrics.configuredFps?.toFixed(1) ?? "—"}`
                      : "—"
                  }
                />
                <Metric
                  label="网络 RTT"
                  value={metrics ? `${metrics.rttMs.toFixed(1)} ms` : "—"}
                />
                <Metric
                  label="输入通道 RTT"
                  value={
                    metrics?.inputRttMs !== undefined
                      ? `${metrics.inputRttMs.toFixed(1)} ms`
                      : "—"
                  }
                />
                <Metric
                  label="输入执行往返"
                  value={
                    metrics?.inputAppliedRttMs !== undefined
                      ? `${metrics.inputAppliedRttMs.toFixed(1)} ms`
                      : "—"
                  }
                />
                <Metric
                  label="采集到呈现 · 中位 / P95（估计）"
                  value={
                    metrics?.videoAgeMs !== undefined
                      ? `${metrics.videoAgeMs.toFixed(1)} / ${metrics.videoAgeP95Ms?.toFixed(1) ?? "—"} ms`
                      : "未报告"
                  }
                />
                <Metric
                  label="采集帧间隔（平均）"
                  value={
                    metrics?.captureFps
                      ? `${(1000 / metrics.captureFps).toFixed(1)} ms`
                      : "—"
                  }
                />
                <Metric
                  label="本机接收到呈现"
                  value={
                    metrics?.receiveToPresentMs !== undefined
                      ? `${metrics.receiveToPresentMs.toFixed(1)} ms`
                      : "未报告"
                  }
                />
                <Metric
                  label="接收到提交 / 提交到预计显示"
                  value={
                    metrics?.receiveToSubmitMs !== undefined &&
                    metrics?.submitToDisplayMs !== undefined
                      ? `${metrics.receiveToSubmitMs.toFixed(1)} / ${metrics.submitToDisplayMs.toFixed(1)} ms`
                      : "未报告"
                  }
                />
                <Metric
                  label="被控输入执行"
                  value={
                    metrics?.inputQueueMs !== undefined
                      ? `${metrics.inputQueueMs.toFixed(1)} ms`
                      : "—"
                  }
                />
                {metrics?.inputButtons && (
                  <>
                    <Metric
                      label="已执行 / 已收到按下"
                      value={`${metrics.inputButtons.appliedDown} / ${metrics.inputButtons.down}`}
                    />
                    <Metric
                      label="已执行 / 已收到松开"
                      value={`${metrics.inputButtons.appliedUp} / ${metrics.inputButtons.up}`}
                    />
                    {metrics.inputButtons.keyEvents !== undefined && (
                      <>
                        <Metric
                          label="按键提交 / 尝试"
                          value={`${metrics.inputButtons.appliedKeys} / ${metrics.inputButtons.keyEvents}`}
                        />
                        <Metric
                          label="相对移动提交 / 尝试"
                          value={`${metrics.inputButtons.appliedRelativeMoves} / ${metrics.inputButtons.relativeMoves}`}
                        />
                      </>
                    )}
                    {!!metrics.inputButtons.alreadyUp && (
                      <Metric
                        label="按键已松开时收到的抬起"
                        value={String(metrics.inputButtons.alreadyUp)}
                      />
                    )}
                    {!!metrics.inputButtons.trayClicks && (
                      <Metric
                        label="按原位完成的托盘点击"
                        value={String(metrics.inputButtons.trayClicks)}
                      />
                    )}
                    <Metric
                      label="系统拒绝 / 进程不可用 / 会话限制"
                      value={`${metrics.inputButtons.nativeRejected} / ${metrics.inputButtons.unavailable} / ${metrics.inputButtons.unauthorized}`}
                    />
                  </>
                )}
                <Metric
                  label="视频发送排队"
                  value={
                    metrics?.sendQueueMs !== undefined
                      ? `${metrics.sendQueueMs.toFixed(1)} ms`
                      : "—"
                  }
                />
                <Metric
                  label="视频缓冲 / 每秒丢帧"
                  value={
                    metrics?.jitterBufferMs !== undefined
                      ? `${metrics.jitterBufferMs.toFixed(1)} ms / ${metrics.frameDrops ?? 0}`
                      : "—"
                  }
                />
                <Metric
                  label="编码 / 解码"
                  value={
                    metrics
                      ? `${metrics.encodeMs.toFixed(1)} / ${metrics.decodeMs.toFixed(1)} ms`
                      : "—"
                  }
                />
                <Metric
                  label="解码平均 QP（同编码下越低越清晰）"
                  value={metrics?.averageQp?.toFixed(1) ?? "未报告"}
                />
                <Metric
                  label="实际码率"
                  value={
                    metrics
                      ? metrics.bitrate >= 1e6
                        ? `${(metrics.bitrate / 1e6).toFixed(1)} Mbps`
                        : `${(metrics.bitrate / 1000).toFixed(0)} kbps`
                      : "—"
                  }
                />
                <Metric
                  label="发送码率上限"
                  value={
                    metrics?.bitrateLimit
                      ? (metrics.bitrateLimit / 1e6).toFixed(1) + " Mbps"
                      : "未报告"
                  }
                />
                <Metric
                  label="视频编码格式"
                  value={metrics?.videoCodec ?? "未报告"}
                />
                <Metric
                  label="媒体传输路径"
                  value={metrics?.mediaTransport ?? "未报告"}
                />
                <Metric
                  label="缓冲目标 / 网络最低缓冲"
                  value={
                    metrics?.jitterBufferTargetMs !== undefined
                      ? `${metrics.jitterBufferTargetMs.toFixed(1)} / ${metrics.jitterBufferMinimumMs?.toFixed(1) ?? "—"} ms`
                      : "未报告"
                  }
                />
                <Metric
                  label="丢包"
                  value={metrics ? `${(metrics.loss * 100).toFixed(2)}%` : "—"}
                />
                <Metric
                  label="卡顿次数"
                  value={String(metrics?.freezes ?? 0)}
                />
                <Metric label="编码后端" value={metrics?.encoder ?? "待测量"} />
                <Metric label="解码后端" value={metrics?.decoder ?? "待测量"} />
              </div>
              <p className="fine-print">
                视频采用收到即解码的低延迟播放策略，网络抖动时可能增加丢帧。请以实际缓冲和采集到呈现耗时判断效果。
              </p>
              <p className="fine-print">
                {session?.gameStream &&
                  "提交表示 Windows 接受了输入，不代表游戏已响应。若视角不动，请先启用锁定鼠标。"}
                输入执行往返等待被控端原生调用完成；采集到呈现由浏览器时钟估计，未包含输入传输，也不能代替实测操作响应。超过
                5
                秒的跨机时钟估计不显示。静态桌面会减少发送帧，帧率验收应使用动态画面。
              </p>
              <div className="benchmark-actions">
                <button
                  onClick={() =>
                    void api
                      .invoke("benchmark.open")
                      .then((v) => {
                        benchmarkViewport.current = v;
                      })
                      .catch((e) => setError(message(e)))
                  }
                >
                  <Play size={16} />
                  打开对端性能测试画面
                </button>
                <button
                  disabled={!metrics || probing}
                  onClick={() => void probe()}
                >
                  <Activity size={16} />
                  测量操作响应
                </button>
                {probing ? (
                  <button onClick={() => abort.current?.abort()}>
                    <Square size={14} />
                    停止 · {progress}/30
                  </button>
                ) : null}
                {latency.current ? (
                  <p className="latency-result">
                    输入至响应画面：P50 {latency.current.p50.toFixed(1)} ms /
                    P95 {latency.current.p95.toFixed(1)} ms
                  </p>
                ) : null}
                <button onClick={() => void exportReport()}>
                  <Download size={16} />
                  导出测量记录
                </button>
              </div>
              <p className="fine-print">
                已记录 {samples.current.length}{" "}
                个秒级样本。性能是否达标以真实设备及测试条件为准。
              </p>
            </>
          )}
          <ErrorNote text={error} />
        </aside>
      ) : null}
      {!panel && !session?.viewOnly && inputAccessWarning(inputAccess) && (
        <div className="session-error" role="status">
          {inputAccessWarning(inputAccess)}
        </div>
      )}
      {error && !panel && !inputAccessWarning(inputAccess) ? (
        <button className="session-error" onClick={() => setError("")}>
          {error}
          <X size={14} />
        </button>
      ) : null}
    </div>
  );
}
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <small>{label}</small>
      <strong title={value}>{value}</strong>
    </div>
  );
}
