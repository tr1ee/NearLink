#include "../native/windows-input-access.h"
#include <cassert>
#include <cstdio>

int main() {
  using namespace inputaccess;
  assert(compare({8192, false}, {12288, false}) == Access::higherIntegrity);
  assert(compare({8192, false}, {8192, false}) == Access::available);
  assert(compare({16384, false}, {12288, false}) == Access::available);
  assert(compare({8192, true}, {12288, false}) == Access::available);
  assert(compare({}, {12288, false}) == Access::unknown);
  assert(compare({8192, false}, {}) == Access::unknown);
  const auto current = token(GetCurrentProcess());
  assert(current.integrity != 0);
  const auto sample = foreground();
  std::printf("Input access probe: source=%lu target=%lu status=%u; no input injected.\n",
    sample.source.integrity, sample.target.integrity, unsigned(sample.access));
}
