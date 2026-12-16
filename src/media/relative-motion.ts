// Pointer-lock movement is a delta. Quantize after scaling, preserving small
// motions without turning trackpad jitter or a warp into a large camera turn.
export class RelativeMotion {
  private x = 0;
  private y = 0;
  reset() {
    this.x = this.y = 0;
  }
  take(dx: number, dy: number, percent: number) {
    if (![dx, dy, percent].every(Number.isFinite)) return;
    const peak = Math.max(Math.abs(dx), Math.abs(dy));
    if (peak > 384) return;
    const scale =
      (Math.min(100, Math.max(5, percent)) / 100) *
      Math.min(1, 96 / Math.max(1, peak));
    this.x += dx * scale;
    this.y += dy * scale;
    const x = Math.trunc(this.x),
      y = Math.trunc(this.y);
    this.x -= x;
    this.y -= y;
    if (x || y) return { type: "relative" as const, dx: x || 0, dy: y || 0 };
  }
}
