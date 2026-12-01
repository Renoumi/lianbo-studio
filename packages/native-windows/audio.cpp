#define NOMINMAX
#include "performance.h"
#include <algorithm>
#include <audioclient.h>
#include <cstdio>
#include <cstdlib>
#include <dwmapi.h>
#include <fcntl.h>
#include <functiondiscoverykeys_devpkey.h>
#include <io.h>
#include <memory>
#include <mmdeviceapi.h>
#include <string>
#include <tlhelp32.h>
#include <vector>
#include <windows.h>
#include <wrl/client.h>
using Microsoft::WRL::ComPtr;

static void check(HRESULT hr) {
  if (FAILED(hr))
    throw hr;
}
static std::string utf8(std::wstring s) {
  for (auto &ch : s)
    if (ch < 32)
      ch = L' ';
  int size = WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), nullptr,
                                 0, nullptr, nullptr);
  std::string out(size, 0);
  WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), size,
                      nullptr, nullptr);
  return out;
}
static ComPtr<IMMDeviceEnumerator> enumerator() {
  ComPtr<IMMDeviceEnumerator> e;
  check(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                         IID_PPV_ARGS(&e)));
  return e;
}
static std::wstring idOf(IMMDevice *d) {
  LPWSTR s = nullptr;
  check(d->GetId(&s));
  std::wstring id(s);
  CoTaskMemFree(s);
  return id;
}
static void list() {
  auto e = enumerator();
  ComPtr<IMMDeviceCollection> devices;
  check(e->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &devices));
  UINT count = 0;
  check(devices->GetCount(&count));
  for (UINT i = 0; i < count; i++) {
    ComPtr<IMMDevice> d;
    ComPtr<IPropertyStore> props;
    PROPVARIANT name{};
    check(devices->Item(i, &d));
    check(d->OpenPropertyStore(STGM_READ, &props));
    check(props->GetValue(PKEY_Device_FriendlyName, &name));
    printf("device\t%s\t%s\n", utf8(idOf(d.Get())).c_str(),
           utf8(name.pwszVal).c_str());
    PropVariantClear(&name);
  }
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  PROCESSENTRY32W p{};
  p.dwSize = sizeof(p);
  if (Process32FirstW(snapshot, &p))
    do {
      if (p.th32ProcessID)
        printf("process\t%lu\t%s\n", p.th32ProcessID,
               utf8(p.szExeFile).c_str());
    } while (Process32NextW(snapshot, &p));
  CloseHandle(snapshot);
}

// All callback state lives until ActivateCompleted returns; COM owns
// outstanding references.
class Completion final : public IActivateAudioInterfaceCompletionHandler {
  LONG refs = 1;

public:
  HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  ~Completion() { CloseHandle(done); }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **out) override {
    *out = nullptr;
    if (iid != IID_IUnknown &&
        iid != __uuidof(IActivateAudioInterfaceCompletionHandler) &&
        iid != IID_IAgileObject)
      return E_NOINTERFACE;
    *out = static_cast<IActivateAudioInterfaceCompletionHandler *>(this);
    AddRef();
    return S_OK;
  }
  ULONG STDMETHODCALLTYPE AddRef() override {
    return InterlockedIncrement(&refs);
  }
  ULONG STDMETHODCALLTYPE Release() override {
    auto n = InterlockedDecrement(&refs);
    if (!n)
      delete this;
    return n;
  }
  HRESULT STDMETHODCALLTYPE
  ActivateCompleted(IActivateAudioInterfaceAsyncOperation *) override {
    SetEvent(done);
    return S_OK;
  }
};
static ComPtr<IAudioClient> processClient(DWORD pid) {
  // AUDIOCLIENT_ACTIVATION_PARAMS ABI (activation type, target PID,
  // include-tree mode).
  struct Params {
    DWORD type, pid, mode;
  } params{1, pid, 0};
  PROPVARIANT value{};
  value.vt = VT_BLOB;
  value.blob.cbSize = sizeof(params);
  value.blob.pBlobData = reinterpret_cast<BYTE *>(&params);
  ComPtr<Completion> handler;
  handler.Attach(new Completion);
  ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
  check(ActivateAudioInterfaceAsync(L"VAD\\Process_Loopback",
                                    __uuidof(IAudioClient), &value,
                                    handler.Get(), &operation));
  if (WaitForSingleObject(handler->done, 8000) != WAIT_OBJECT_0)
    throw HRESULT_FROM_WIN32(ERROR_TIMEOUT);
  HRESULT result;
  ComPtr<IUnknown> unknown;
  check(operation->GetActivateResult(&result, &unknown));
  check(result);
  ComPtr<IAudioClient> client;
  check(unknown.As(&client));
  return client;
}
static BOOL CALLBACK monitorInfo(HMONITOR monitor, HDC, LPRECT, LPARAM) {
  MONITORINFO info{};
  info.cbSize = sizeof(info);
  if (GetMonitorInfoW(monitor, &info)) {
    const RECT &r = info.rcMonitor;
    printf("%ld %ld %ld %ld\n", r.left, r.top, r.right, r.bottom);
  }
  return TRUE;
}
static HANDLE parentHandle() {
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  PROCESSENTRY32W entry{};
  entry.dwSize = sizeof(entry);
  HANDLE owner = nullptr;
  if (Process32FirstW(snapshot, &entry))
    do {
      if (entry.th32ProcessID == GetCurrentProcessId()) {
        owner = OpenProcess(SYNCHRONIZE, FALSE, entry.th32ParentProcessID);
        break;
      }
    } while (Process32NextW(snapshot, &entry));
  CloseHandle(snapshot);
  return owner;
}
static void watchWindow(HWND window) {
  HANDLE owner = parentHandle();
  while (IsWindow(window) && !IsIconic(window)) {
    if (owner && WaitForSingleObject(owner, 400) == WAIT_OBJECT_0) {
      CloseHandle(owner);
      return;
    }
    if (!owner)
      Sleep(400);
  }
  printf("%s\n", IsWindow(window) ? "minimized" : "closed");
  if (owner)
    CloseHandle(owner);
}
static void capture(const std::wstring &mode, const std::wstring &id) {
  ComPtr<IAudioClient> client;
  auto e = enumerator();
  std::wstring original;
  HANDLE process = nullptr;
  if (mode == L"process") {
    DWORD pid = wcstoul(id.c_str(), nullptr, 10);
    process = OpenProcess(SYNCHRONIZE, FALSE, pid);
    if (!process)
      throw HRESULT_FROM_WIN32(GetLastError());
    client = processClient(pid);
  } else {
    ComPtr<IMMDevice> device;
    if (mode == L"default")
      check(e->GetDefaultAudioEndpoint(eRender, eConsole, &device));
    else if (mode == L"device")
      check(e->GetDevice(id.c_str(), &device));
    else
      throw E_INVALIDARG;
    original = idOf(device.Get());
    check(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                           (void **)&client));
  }
  WAVEFORMATEX format{WAVE_FORMAT_PCM, 2, 48000, 192000, 4, 16, 0};
  DWORD flags = AUDCLNT_STREAMFLAGS_LOOPBACK |
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
  check(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 200000, 0, &format,
                           nullptr));
  ComPtr<IAudioCaptureClient> reader;
  check(client->GetService(IID_PPV_ARGS(&reader)));
  check(client->Start());
  _setmode(_fileno(stdout), _O_BINARY);
  fprintf(stderr, "READY\n");
  fflush(stderr);
  HANDLE owner = parentHandle();
  ULONGLONG nextCheck = 0;
  std::vector<BYTE> zeros;
  while (true) {
    if (GetTickCount64() >= nextCheck) {
      nextCheck = GetTickCount64() + 1000;
      if (owner && WaitForSingleObject(owner, 0) == WAIT_OBJECT_0)
        break;
      if (process && WaitForSingleObject(process, 0) == WAIT_OBJECT_0)
        break;
      if (mode == L"default") {
        ComPtr<IMMDevice> d;
        check(e->GetDefaultAudioEndpoint(eRender, eConsole, &d));
        if (original != idOf(d.Get()))
          break;
      }
    }
    UINT32 packet;
    check(reader->GetNextPacketSize(&packet));
    if (!packet) {
      Sleep(4);
      continue;
    }
    BYTE *data;
    UINT32 frames;
    DWORD status;
    check(reader->GetBuffer(&data, &frames, &status, nullptr, nullptr));
    size_t bytes = frames * 4;
    if (status & AUDCLNT_BUFFERFLAGS_SILENT) {
      zeros.assign(bytes, 0);
      data = zeros.data();
    }
    bool ok = fwrite(data, 1, bytes, stdout) == bytes && fflush(stdout) == 0;
    check(reader->ReleaseBuffer(frames));
    if (!ok)
      break;
  }
  client->Stop();
  if (owner)
    CloseHandle(owner);
  if (process)
    CloseHandle(process);
}
int wmain(int argc, wchar_t **argv) {
  try {
    check(CoInitializeEx(nullptr, COINIT_MULTITHREADED));
    if (argc == 2 && std::wstring(argv[1]) == L"list")
      list();
    else if (argc == 2 && std::wstring(argv[1]) == L"monitors") {
      SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
      EnumDisplayMonitors(nullptr, nullptr, monitorInfo, 0);
    } else if (argc > 2 && std::wstring(argv[1]) == L"gpu")
      gpuUsage(argc, argv);
    else if (argc == 3 && std::wstring(argv[1]) == L"window") {
      HWND h = (HWND)(uintptr_t)wcstoull(argv[2], nullptr, 10);
      watchWindow(h);
    } else if (argc >= 2)
      capture(argv[1], argc >= 3 ? argv[2] : L"");
    else
      throw E_INVALIDARG;
    CoUninitialize();
    return 0;
  } catch (HRESULT hr) {
    fprintf(stderr, "WASAPI HRESULT 0x%08lx\n", (unsigned long)hr);
    return 1;
  }
}
