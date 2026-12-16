#import <AppKit/AppKit.h>
#include <node_api.h>
static napi_value post(napi_env env,napi_callback_info info) {
  NSWindow *window=NSApp.keyWindow;
  if (!window || !NSApp.isActive || [NSEvent pressedMouseButtons]) {napi_throw_error(env,nullptr,"Window not ready or mouse in use");return nullptr;}
  CGEventRef cg=CGEventCreateMouseEvent(nullptr,kCGEventMouseMoved,CGPointMake(NSMidX(window.frame),NSScreen.screens.firstObject.frame.size.height-NSMidY(window.frame)),kCGMouseButtonLeft);
  CGEventSetIntegerValueField(cg,kCGMouseEventDeltaX,3);
  CGEventSetIntegerValueField(cg,kCGMouseEventDeltaY,1);
  NSEvent* e=[NSEvent eventWithCGEvent:cg];
  CFRelease(cg);
  // Process-local only. No global cursor movement or button presses.
  [NSApp sendEvent:e];
  napi_value value;napi_create_int32(env,e.window==window,&value);return value;
}
NAPI_MODULE_INIT(){napi_value fn;napi_create_function(env,"post",4,post,nullptr,&fn);return fn;}
