#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "desktop-duplication.h"
#include "win_napi_bridge.h"
#include "common.h"
#include "windows-service-frame.h"

namespace {
using nearlinkdxgi::Capture;
constexpr UINT Width = 1920, Height = 1080;
std::unique_ptr<Capture> capture;
napi_value Open(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value data[1];
  napi_get_cb_info(env, info, &argc, data, nullptr, nullptr);
  if (!argc) return JSBool(env, false);
  capture.reset();
  auto next = std::make_unique<Capture>();
  if (!next->open({LONG(Num(env, data[0], "x")), LONG(Num(env, data[0], "y"))}, Width, Height))
    return JSBool(env, false);
  capture = std::move(next);
  return JSBool(env, true);
}
napi_value Read(napi_env env, napi_callback_info) {
  if (!capture) return Undefined(env);
  napi_value result = nullptr;
  const auto status = capture->read(6, [&](const BYTE* pixels, size_t stride) {
    void* data = nullptr;
    if (napi_create_arraybuffer(env, Width * Height * 4, &data, &result) == napi_ok)
      Capture::copyRows(static_cast<BYTE*>(data), pixels, stride, Width * 4, Height);
  });
  if (status == nearlinkdxgi::Read::idle) return Undefined(env);
  if (!result || status == nearlinkdxgi::Read::lost) {
    napi_throw_error(env, nullptr, "DXGI capture lost its display or frame");
    return nullptr;
  }
  return result;
}
napi_value Init(napi_env env, napi_value exports) {
  const napi_property_descriptor properties[] = {
    {"open", nullptr, Open, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"read", nullptr, Read, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"openService",nullptr,OpenServiceFrame,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"readService",nullptr,ReadServiceFrame,nullptr,nullptr,nullptr,napi_default,nullptr},
  };
  napi_define_properties(env, exports, ARRAYSIZE(properties), properties);
  napi_add_env_cleanup_hook(env, [](void*) { capture.reset();serviceFrame.reset(); }, nullptr);
  return exports;
}
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
