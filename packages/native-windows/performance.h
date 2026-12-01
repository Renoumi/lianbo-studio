#pragma once
#include <windows.h>
#include <algorithm>
#include <cstdio>
#include <string>
#include <vector>
#include <map>
#include <pdh.h>
#include <set>

// Among engines serving these Electron processes, report the busiest encode
// and decode engines. Engine instances of different PIDs can share hardware.
static void gpuUsage(int argc, wchar_t **argv) {
  std::set<DWORD> pids;
  for (int i = 2; i < argc; i++)
    pids.insert(wcstoul(argv[i], nullptr, 10));
  PDH_HQUERY query = nullptr;
  PDH_HCOUNTER counter = nullptr;
  std::map<std::wstring, double> engines;
  if (PdhOpenQueryW(nullptr, 0, &query) == ERROR_SUCCESS &&
      PdhAddEnglishCounterW(query, L"\\GPU Engine(*)\\Utilization Percentage",
                            0, &counter) == ERROR_SUCCESS &&
      PdhCollectQueryData(query) == ERROR_SUCCESS) {
    Sleep(250);
    if (PdhCollectQueryData(query) == ERROR_SUCCESS) {
      DWORD bytes = 0, count = 0;
      PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &bytes, &count,
                                   nullptr);
      if (bytes > 0 && bytes < 32 * 1024 * 1024) {
        std::vector<BYTE> buffer(bytes);
        auto rows =
            reinterpret_cast<PDH_FMT_COUNTERVALUE_ITEM_W *>(buffer.data());
        if (PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &bytes,
                                         &count, rows) == ERROR_SUCCESS) {
          for (DWORD i = 0; i < count; i++) {
            const auto &row = rows[i];
            if (!row.szName || row.FmtValue.CStatus > 1)
              continue;
            std::wstring name = row.szName;
            if (name.rfind(L"pid_", 0) != 0 ||
                !pids.count(wcstoul(name.c_str() + 4, nullptr, 10)))
              continue;
            auto pos = name.find(L"_luid_");
            if (pos == std::wstring::npos)
              continue;
            engines[name.substr(pos)] += row.FmtValue.doubleValue;
          }
        }
      }
    }
  }
  if (query)
    PdhCloseQuery(query);
  double encode = -1, decode = -1;
  for (const auto &entry : engines) {
    if (entry.first.find(L"engtype_VideoEncode") != std::wstring::npos)
      encode = std::max(encode, entry.second);
    if (entry.first.find(L"engtype_VideoDecode") != std::wstring::npos)
      decode = std::max(decode, entry.second);
  }
  printf("%.2f %.2f\n", encode, decode);
}
