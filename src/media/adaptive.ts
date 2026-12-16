import type { Metrics, Quality } from "../shared/protocol";
export class AdaptiveQuality {
  height: number;
  fps: number;
  bitrate: number;
  private bad = 0;
  private good = 0;
  private changed = 0;
  private baselineRtt = Infinity;
  private lowerHeight() {
    // Skip caps that would still produce the same source pixels.
    const before = this.ceiling();
    do {
      this.height = this.height > 1440 ? 1440 : this.height > 1080 ? 1080 : 720;
    } while (this.height > 720 && this.ceiling() === before);
  }
  constructor(
    public requested: Quality,
    private source?: { pixels: number; fps: number },
  ) {
    this.height = requested.height;
    this.fps = requested.fps;
    this.bitrate = this.ceiling() * (requested.auto ? 0.65 : 1);
  }
  ceiling() {
    const pixels = Math.min(
      this.source?.pixels ?? Infinity,
      this.height === 2160
        ? 3840 * 2160
        : this.height === 1440
          ? 2560 * 1440
          : this.height === 1080
            ? 1920 * 1080
            : 1280 * 720,
    );
    const rate =
      pixels > 2560 * 1440
        ? 45_000_000
        : pixels > 1920 * 1080
          ? 25_000_000
          : pixels > 1280 * 720
            ? 14_000_000
            : 7_000_000;
    return rate * Math.min(1, (this.source?.fps ?? this.fps) / 60);
  }
  sample(m: Metrics, now = Date.now()) {
    if (!this.requested.auto) return null;
    if (m.rttMs > 0) this.baselineRtt = Math.min(this.baselineRtt, m.rttMs);
    // A delayed SCTP acknowledgement can include host scheduling. It is
    // not a video congestion signal. RTT alone may trim the bitrate, but
    // only sustained loss, send backlog or encoder pressure warrants scaling.
    const rttPressure = m.rttMs > Math.max(35, this.baselineRtt + 25);
    const networkPressure = (m.sendQueueMs ?? 0) > 30 || m.loss > 0.025;
    const encodingPressure =
      (m.qualityReason === "cpu" && m.captureFps >= this.fps * 0.5) ||
      (m.captureFps >= this.fps * 0.8 &&
        m.encodeFps < this.fps * 0.9 &&
        m.encodeMs > (1000 / this.fps) * 0.9);
    const rttFloor = this.ceiling() * 0.55;
    const pressured =
      networkPressure ||
      encodingPressure ||
      (rttPressure && this.bitrate > rttFloor);
    this.bad = pressured ? this.bad + 1 : Math.max(0, this.bad - 1);
    this.good = pressured || rttPressure ? 0 : this.good + 1;
    if (now - this.changed < 2500) return null;
    if (this.bad >= 3) {
      this.bad = 0;
      this.changed = now;
      if (!networkPressure && !encodingPressure) {
        this.bitrate = Math.max(rttFloor, Math.round(this.bitrate * 0.85));
      } else if (encodingPressure && this.height > 720) {
        // Bitrate reductions alone do not relieve an encoder that cannot
        // process the pixels in time. Reduce pixel load before frame rate.
        const previousRate = this.bitrate;
        this.lowerHeight();
        this.bitrate = Math.min(previousRate, this.ceiling() * 0.65);
      } else if (this.bitrate > this.ceiling() * 0.35)
        this.bitrate = Math.max(
          this.ceiling() * 0.3,
          Math.round(this.bitrate * 0.75),
        );
      else if (this.height > 720) {
        const previousRate = this.bitrate;
        this.lowerHeight();
        this.bitrate = Math.min(previousRate * 0.8, this.ceiling() * 0.7);
      } else if (this.fps > 30) this.fps = this.fps > 60 ? 60 : 30;
      else return null;
      return this.current();
    }
    if (
      this.good >=
      (this.height < this.requested.height || this.fps < this.requested.fps
        ? 10
        : 5)
    ) {
      this.good = 0;
      this.changed = now;
      if (this.fps < this.requested.fps) this.fps = this.fps === 30 ? 60 : 120;
      else if (this.height < this.requested.height) {
        this.height =
          this.height === 720 ? 1080 : this.height === 1080 ? 1440 : 2160;
        const next = this.ceiling();
        if (this.height < this.requested.height) {
          const restored = this.height;
          this.height = this.requested.height;
          if (this.ceiling() !== next) this.height = restored;
        }
        this.bitrate = next * 0.65;
      } else if (this.bitrate < this.ceiling())
        this.bitrate = Math.min(
          this.ceiling(),
          Math.round(this.bitrate * 1.25),
        );
      else return null;
      return this.current();
    }
    return null;
  }
  current() {
    return { height: this.height, fps: this.fps, bitrate: this.bitrate };
  }
}
