#pragma once
#include <windows.h>
#include <vector>

namespace inputaccess {
struct Token {
  DWORD integrity = 0;
  bool uiAccess = false;
};

inline Token token(HANDLE process) {
  Token result;
  HANDLE handle = nullptr;
  if (!OpenProcessToken(process, TOKEN_QUERY, &handle)) return result;
  DWORD bytes = 0;
  GetTokenInformation(handle, TokenIntegrityLevel, nullptr, 0, &bytes);
  std::vector<BYTE> buffer(bytes);
  if (bytes && GetTokenInformation(handle, TokenIntegrityLevel, buffer.data(), bytes, &bytes)) {
    const auto sid = reinterpret_cast<TOKEN_MANDATORY_LABEL*>(buffer.data())->Label.Sid;
    const auto count = *GetSidSubAuthorityCount(sid);
    if (count) result.integrity = *GetSidSubAuthority(sid, count - 1);
  }
  DWORD uiAccess = 0;
  if (GetTokenInformation(handle, TokenUIAccess, &uiAccess, sizeof(uiAccess), &bytes))
    result.uiAccess = uiAccess != 0;
  CloseHandle(handle);
  return result;
}

enum class Access { unknown, available, higherIntegrity };
inline Access compare(Token source, Token target) {
  if (!source.integrity || !target.integrity) return Access::unknown;
  return !source.uiAccess && source.integrity < target.integrity
    ? Access::higherIntegrity : Access::available;
}

struct Snapshot {
  Token source, target;
  Access access = Access::unknown;
};
// Read process tokens only: never collect window titles, keystrokes or paths.
inline Snapshot foreground() {
  Snapshot result;
  result.source = token(GetCurrentProcess());
  const auto window = GetForegroundWindow();
  DWORD pid = 0;
  if (!window || !GetWindowThreadProcessId(window, &pid) || !pid) return result;
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return result;
  result.target = token(process);
  CloseHandle(process);
  // Focus may have changed during the token query. Do not attribute old access
  // evidence to the new foreground window.
  if (window == GetForegroundWindow()) result.access = compare(result.source, result.target);
  return result;
}
}
