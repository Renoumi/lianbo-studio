# 联播 Studio 工程约定

桌面端使用本地打包的 React 页面，主进程只暴露经过参数校验的 IPC。信令只处理房间和 WebRTC 协商。任何新增音视频采集源必须由房主选择，绝不以其他源作为失败回退。严格模式要求两端均许可才能使用 TURN。新增统计指标必须来源于运行时测量。

通过 npm ci、npm run native、npm run build、npm test 验证修改。涉及采集、编码或播放器时运行 README 中的 Windows 集成测试。用 docs/TEST_REPORT.md 区分本机实测与需要外部环境的验收项。
