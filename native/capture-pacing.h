#pragma once
#include <cstdint>

// Durations in 100 ns ticks, the unit used by Windows waitable timers.
// Charge readback and publication to this frame. Never queue missed ticks.
inline int64_t captureWaitTicks(int64_t elapsed) {
  constexpr int64_t period = 10000000 / 60;
  return elapsed >= period ? 0 : period - elapsed;
}
