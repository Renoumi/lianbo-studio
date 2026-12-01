// Windows Graphics Capture path for explicit cursor exclusion.
#include <d3d11.h>
#include <roapi.h>
#include <windows.h>
#include <winstring.h>
// MinGW-w64 WIDL emits identical boolean and BYTE template specializations.
#define ____FIReference_1_boolean_INTERFACE_DEFINED__
#include <cstdio>
#include <fcntl.h>
#include <io.h>
#include <string>
#include <windows.graphics.capture.h>
#include <windows.graphics.capture.interop.h>
#include <wrl/client.h>
using Microsoft::WRL::ComPtr;
namespace G = ABI::Windows::Graphics;
namespace C = G::Capture;
namespace DX = G::DirectX;
namespace D = DX::Direct3D11;
extern "C" HRESULT WINAPI CreateDirect3D11DeviceFromDXGIDevice(IDXGIDevice *,
                                                               IInspectable **);
struct SurfaceAccess : IUnknown {
  virtual HRESULT STDMETHODCALLTYPE GetInterface(REFIID, void **) = 0;
};
const GUID surfaceAccessId = {0xa9b3d012,
                              0x3df2,
                              0x4ee3,
                              {0xb8, 0xd1, 0x86, 0x95, 0xf4, 0x57, 0xd3, 0xc1}};
static void check(HRESULT hr) {
  if (FAILED(hr))
    throw hr;
}
template <class T> static ComPtr<T> factory(const wchar_t *name) {
  HSTRING h{};
  check(WindowsCreateString(name, (UINT32)wcslen(name), &h));
  ComPtr<T> value;
  HRESULT hr = RoGetActivationFactory(h, IID_PPV_ARGS(&value));
  WindowsDeleteString(h);
  check(hr);
  return value;
}
int wmain(int argc, wchar_t **args) {
  try {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    check(RoInitialize(RO_INIT_MULTITHREADED));
    auto interop = factory<IGraphicsCaptureItemInterop>(
        L"Windows.Graphics.Capture.GraphicsCaptureItem");
    ComPtr<C::IGraphicsCaptureItem> item;
    HWND window = nullptr;
    if (argc == 3 && std::wstring(args[1]) == L"window") {
      window = (HWND)(uintptr_t)wcstoull(args[2], nullptr, 10);
      if (!IsWindow(window) || IsIconic(window))
        throw E_HANDLE;
      check(interop->CreateForWindow(window, IID_PPV_ARGS(&item)));
    } else if (argc == 4 && std::wstring(args[1]) == L"screen") {
      POINT p{_wtoi(args[2]), _wtoi(args[3])};
      auto mon = MonitorFromPoint(p, MONITOR_DEFAULTTONULL);
      if (!mon)
        throw E_HANDLE;
      check(interop->CreateForMonitor(mon, IID_PPV_ARGS(&item)));
    } else
      throw E_INVALIDARG;
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    check(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr,
                            D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0,
                            D3D11_SDK_VERSION, &device, nullptr, &context));
    ComPtr<IDXGIDevice> dx;
    check(device.As(&dx));
    ComPtr<IInspectable> obj;
    check(CreateDirect3D11DeviceFromDXGIDevice(dx.Get(), &obj));
    ComPtr<D::IDirect3DDevice> direct;
    check(obj.As(&direct));
    G::SizeInt32 size{};
    check(item->get_Size(&size));
    if (size.Width < 2 || size.Height < 2 || size.Width > 8192 ||
        size.Height > 8192)
      throw E_INVALIDARG;
    auto pools = factory<C::IDirect3D11CaptureFramePoolStatics2>(
        L"Windows.Graphics.Capture.Direct3D11CaptureFramePool");
    ComPtr<C::IDirect3D11CaptureFramePool> pool;
    check(pools->CreateFreeThreaded(
        direct.Get(), DX::DirectXPixelFormat_B8G8R8A8UIntNormalized, 2, size,
        &pool));
    ComPtr<C::IGraphicsCaptureSession> session;
    check(pool->CreateCaptureSession(item.Get(), &session));
    ComPtr<C::IGraphicsCaptureSession2> cursor;
    check(session.As(&cursor));
    check(cursor->put_IsCursorCaptureEnabled(FALSE));
    check(session->StartCapture());
    _setmode(_fileno(stdout), _O_BINARY);
    _setmode(_fileno(stdin), _O_BINARY);
    fprintf(stderr, "READY %d %d\n", size.Width, size.Height);
    fflush(stderr);
    ComPtr<ID3D11Texture2D> stage;
    while (getchar() != EOF) {
      ComPtr<C::IDirect3D11CaptureFrame> frame;
      for (int i = 0; i < 250 && !frame; i++) {
        if (window && (!IsWindow(window) || IsIconic(window)))
          throw E_HANDLE;
        check(pool->TryGetNextFrame(&frame));
        if (!frame)
          Sleep(2);
      }
      BYTE present = frame ? 1 : 0;
      if (fwrite(&present, 1, 1, stdout) != 1)
        break;
      if (!frame) {
        fflush(stdout);
        continue;
      }
      G::SizeInt32 actual{};
      check(frame->get_ContentSize(&actual));
      if (actual.Width != size.Width || actual.Height != size.Height)
        throw E_BOUNDS;
      ComPtr<D::IDirect3DSurface> surf;
      check(frame->get_Surface(&surf));
      ComPtr<SurfaceAccess> access;
      check(surf->QueryInterface(surfaceAccessId, (void **)&access));
      ComPtr<ID3D11Texture2D> tex;
      check(access->GetInterface(IID_PPV_ARGS(&tex)));
      if (!stage) {
        D3D11_TEXTURE2D_DESC d{};
        tex->GetDesc(&d);
        d.BindFlags = 0;
        d.MiscFlags = 0;
        d.Usage = D3D11_USAGE_STAGING;
        d.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        check(device->CreateTexture2D(&d, nullptr, &stage));
      }
      context->CopyResource(stage.Get(), tex.Get());
      D3D11_MAPPED_SUBRESOURCE m{};
      check(context->Map(stage.Get(), 0, D3D11_MAP_READ, 0, &m));
      for (int y = 0; y < size.Height; y++)
        if (fwrite((BYTE *)m.pData + y * m.RowPitch, 4, size.Width, stdout) !=
            (size_t)size.Width)
          return 0;
      context->Unmap(stage.Get(), 0);
      fflush(stdout);
    }
    return 0;
  } catch (HRESULT hr) {
    fprintf(stderr, "WGC HRESULT 0x%08lx\n", (unsigned long)hr);
    return 1;
  }
}
