#pragma once
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <wrl/client.h>
#include <cstring>
#include <memory>

namespace nearlinkdxgi {
using Microsoft::WRL::ComPtr;
enum class Read { frame, idle, lost };

struct Capture {
  UINT width = 0, height = 0;
  ComPtr<ID3D11DeviceContext> context;
  ComPtr<IDXGIOutputDuplication> duplication;
  ComPtr<ID3D11Texture2D> staging;
  RECT desktop{};
  bool separatePointer = false;
  HDC canvas = nullptr;
  HBITMAP bitmap = nullptr;
  HGDIOBJ original = nullptr;
  void* pixels = nullptr;

  ~Capture() {
    if (original && original != HGDI_ERROR) SelectObject(canvas, original);
    if (bitmap) DeleteObject(bitmap);
    if (canvas) DeleteDC(canvas);
  }

  bool open(const POINT target, UINT requestedWidth, UINT requestedHeight) {
    ComPtr<IDXGIFactory1> factory;
    if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return false;
    for (UINT a = 0; ; a++) {
      ComPtr<IDXGIAdapter1> adapter;
      if (factory->EnumAdapters1(a, &adapter) != S_OK) return false;
      for (UINT o = 0; ; o++) {
        ComPtr<IDXGIOutput> output;
        if (adapter->EnumOutputs(o, &output) != S_OK) break;
        DXGI_OUTPUT_DESC desc{};
        if (FAILED(output->GetDesc(&desc)) || !desc.AttachedToDesktop ||
            !PtInRect(&desc.DesktopCoordinates, target)) continue;
        desktop = desc.DesktopCoordinates;
        if (UINT(desktop.right - desktop.left) != requestedWidth || UINT(desktop.bottom - desktop.top) != requestedHeight ||
            desc.Rotation != DXGI_MODE_ROTATION_IDENTITY) return false;
        width = requestedWidth;
        height = requestedHeight;
        ComPtr<ID3D11Device> device;
        ComPtr<IDXGIOutput1> output1;
        if (FAILED(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr,
                D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION,
                &device, nullptr, &context)) || FAILED(output.As(&output1)) ||
            FAILED(output1->DuplicateOutput(device.Get(), &duplication))) return false;
        D3D11_TEXTURE2D_DESC texture{};
        texture.Width = width;
        texture.Height = height;
        texture.MipLevels = texture.ArraySize = 1;
        texture.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
        texture.SampleDesc.Count = 1;
        texture.Usage = D3D11_USAGE_STAGING;
        texture.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        if (FAILED(device->CreateTexture2D(&texture, nullptr, &staging))) return false;
        BITMAPINFO info{};
        info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -LONG(height);
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        canvas = CreateCompatibleDC(nullptr);
        if (!canvas) return false;
        bitmap = CreateDIBSection(canvas, &info, DIB_RGB_COLORS, &pixels, nullptr, 0);
        if (!bitmap) return false;
        original = SelectObject(canvas, bitmap);
        return original && original != HGDI_ERROR;
      }
    }
  }

  void drawPointer() const {
    CURSORINFO cursor{sizeof(CURSORINFO)};
    if (!GetCursorInfo(&cursor) || !(cursor.flags & CURSOR_SHOWING)) return;
    ICONINFO shape{};
    if (!GetIconInfo(cursor.hCursor, &shape)) return;
    DrawIconEx(canvas, cursor.ptScreenPos.x - desktop.left - LONG(shape.xHotspot),
        cursor.ptScreenPos.y - desktop.top - LONG(shape.yHotspot), cursor.hCursor,
        0, 0, 0, nullptr, DI_NORMAL);
    if (shape.hbmMask) DeleteObject(shape.hbmMask);
    if (shape.hbmColor) DeleteObject(shape.hbmColor);
    GdiFlush();
  }

  // The callback consumes the mapped rows synchronously, before Unmap/ReleaseFrame.
  template<class Publish>
  Read read(UINT timeout, Publish publish) {
    DXGI_OUTDUPL_FRAME_INFO info{};
    ComPtr<IDXGIResource> resource;
    HRESULT hr = duplication->AcquireNextFrame(timeout, &info, &resource);
    if (hr == DXGI_ERROR_WAIT_TIMEOUT) return Read::idle;
    if (FAILED(hr)) return Read::lost;
    struct FrameLease {
      IDXGIOutputDuplication* source;
      ~FrameLease() { source->ReleaseFrame(); }
    } lease{duplication.Get()};
    if (info.LastMouseUpdateTime.QuadPart) separatePointer = !!info.PointerPosition.Visible;
    ComPtr<ID3D11Texture2D> image;
    if (FAILED(resource.As(&image))) return Read::lost;
    D3D11_TEXTURE2D_DESC actual{};
    image->GetDesc(&actual);
    if (actual.Width != width || actual.Height != height || actual.Format != DXGI_FORMAT_B8G8R8A8_UNORM)
      return Read::lost;
    context->CopyResource(staging.Get(), image.Get());
    D3D11_MAPPED_SUBRESOURCE mapped{};
    if (FAILED(context->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped)))
      return Read::lost;
    const auto* source = static_cast<const BYTE*>(mapped.pData);
    const size_t rowBytes = size_t(width) * 4;
    if (mapped.RowPitch < rowBytes) {
      context->Unmap(staging.Get(), 0);
      return Read::lost;
    }
    if (separatePointer) {
      copyRows(static_cast<BYTE*>(pixels), source, mapped.RowPitch, rowBytes, height);
      context->Unmap(staging.Get(), 0);
      drawPointer();
      publish(static_cast<const BYTE*>(pixels), rowBytes);
    } else {
      publish(source, size_t(mapped.RowPitch));
      context->Unmap(staging.Get(), 0);
    }
    return Read::frame;
  }

  static void copyRows(BYTE* destination, const BYTE* source, size_t stride,
                       size_t rowBytes, UINT rows) {
    if (stride == rowBytes) {
      std::memcpy(destination, source, rowBytes * rows);
      return;
    }
    for (UINT row = 0; row < rows; ++row)
      std::memcpy(destination + row * rowBytes, source + row * stride, rowBytes);
  }
};
}
