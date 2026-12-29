# AsimR — 拟物双耳人头麦实时 ASMR 工作台

> **在线体验（GitHub Pages）**：https://sumire233.github.io/AsimR/ （请佩戴立体声耳机）

纯前端、零后端依赖的 `KU100 / 3Dio` 拟物双耳人头麦实时 ASMR Web 工作台（`v0.2.0`）：在浏览器内直接拖拽虚拟道具绕头或探入耳道，实时体验双耳空间化、近场入耳直耦、捂耳耳压效应、多轨轨迹循环与 **`48kHz / 24-bit` 无损立体声 WAV 内录导出**。

架构保持纯静态前端 + 本地无损音频资产，支持在线托管，也可按需套 `Tauri` 打包为独立桌面软件。

## 核心声学与交互特性

- **远场 `HRTF` ⇄ 近场单侧耳道直耦（In-Ear Direct Capsule Injection）**
  - 耳外区域走 `PannerNode('HRTF')` 3D 环绕定位；当倾角拉平（`+0°`）并靠近左右黄铜耳道胶囊时，平滑交叉淡入纯单侧直耦通路（理论耳间声级隔离 `> 42 dB`，避免浏览器远场低频衍射串耳）。
  - **耳道半闭管腔体塑形**：随入耳深度动态柔化外耳高频空气散射（`16kHz → 6.6kHz`），单侧抬升 `115Hz` 鼓膜气压微振（`+8.5 dB`）并偏移管腔共鸣峰（`2.65kHz → 1.95kHz`）。
  - **入耳回声自动闪避（Delay Ducking）**：探入耳道口时自动切断 95% 的 `Ping-Pong Delay` 发送，呈极致干声贴膜感；拉出耳外瞬间自然恢复回声。
  - 提供 **`入耳直耦深度 (In-Ear)`** 滑杆，可停在耳道口随时拉 `0% ⇄ 95%` 对比听感。
- **人头麦效果器链与护耳限幅**
  - 双耳交叉反馈 `Ping-Pong Delay`（时间 / 反馈 / 干湿比可调）、独立左/右耳 **捂耳耳压效应（Ear Cupping）**（`380Hz` 低通 + `145Hz` 腔体耳压峰 + 微弱手掌次低频）。
  - 可选环境铺底（3Dio 模拟话放底噪 / 窗外细雨 / 深夜篝火）与末端 `-2 dB` 柔和护耳 Limiter。
- **多轨 `Motion Looper` 与 3 套实录演示配方**
  - 最多叠加 3 条独立道具绕头循环轨迹；内置一键轮换的 3 套双耳演示配方：**日式耳搔馆**、**深夜头疗 SPA**、**呼噜伴眠屋**。
- **`AudioWorklet` 无损内录与自定义音源槽**
  - 直接从渲染线程采集立体声 Float32 PCM 封装为 **`48kHz / 24-bit` RIFF WAV**，支持页内回放与一键下载。
  - 左侧道具坞底部支持拖入本地 `.wav` / `.flac` / `.ogg` / `.mp3`，一键挂载为「连续摩擦循环」或「瞬态点击切片」。

## 内置 17 款虚拟道具与音源鸣谢

内置 **56 个 `48kHz / 24-bit PCM` WAV 文件（21.25 MB）**，完整元数据见 [manifest.json](public/audio/manifest.json)：

| 分类 | 道具 | 音源来源与声学处理 |
|---|---|---|
| **刷擦按摩** | 梵天绒球 `实录 ASMR` | [DIMENSHOP 素材部](https://oblsk.sakura.ne.jp/3d/?page_id=308) 专录 `bonten_001_L.wav`（单耳胶囊干声提取 + 停顿压缩无缝循环） |
| | 化妆刷 | Google Open Sound Library `sweeping_wooden_porch.ogg`（48kHz 带通柔化无缝循环） |
| | 耳廓揉捏 `实录 ASMR` | DIMENSHOP 专录 `mimimassage_002_L.wav` |
| **耳搔敲击** | 医用棉签 `实录 ASMR` | DIMENSHOP 专录 `mimikaki_008_L.wav`（棉签）+ `mimikaki_011_L.wav`（棉球）融合循环 |
| | 魔术贴耳搔 `实录 ASMR` | DIMENSHOP 专录 `mimikaki_003_L.wav`（连续刮擦基底 + 5 个瞬态钩毛切片） |
| | 竹制耳勺 | Google Open Sound Library `papers_rustling_in_the_wind.ogg` 微刮擦 + 木质高通谐振轻触切片 |
| | 胡桃木敲击 | Google Open Sound Library `knock_on_wooden_door.ogg`（6 个近场瞬态切片 + `±8.5%` 随机音高微扰） |
| | 近场轴体打字 `48kHz 实录` | Google Open Sound Library `keyboard_typing_fast_close.ogg`（8 个独立键帽切片） |
| **精油泡沫** | 洗发水泡沫 `实录 ASMR` | DIMENSHOP 专录 `shampoo_001.wav`（高密度颗粒融合） |
| | 精油耳沐 `实录 ASMR` | DIMENSHOP 专录 `oil_002_L.wav` |
| | 碳酸气泡 `实录 ASMR` | DIMENSHOP 专录 `tansan_001_L.wav` + 气泡破裂颗粒切片 |
| | 芦荟胶耳沐 | Google Open Sound Library `large_bubbles_surfacing.ogg` |
| **脉冲呼噜** | 理发剪刀 `实录 ASMR` | DIMENSHOP 专录 `hasami_001_L.wav` + Google `scissor_snips.ogg`（8 组剪切切片） |
| | 碎冰琉璃 `48kHz 实录` | Google Open Sound Library `ice_cubes_in_glass.ogg`（5 个清脆冰碰玻璃切片） |
| | 猫咪贴耳呼噜 `实录 ASMR` | DIMENSHOP 专录 `neko_001.wav`（保留 `32Hz+` 温暖低频振动，驻留可持续发声） |
| | 432Hz 音叉 | 确定性物理模态合成（432Hz 基频 + 泛音呼吸余振） |
| | 轻柔吹气 | 多共振峰气流合成（避免尖锐嘶声白噪） |
| **环境铺底** | 3Dio 模拟底噪 / 窗外细雨 / 深夜篝火 | 实时模拟话放粉红底噪 / Google 48kHz 立体声雨声 / 程序化立体声篝火微噼啪 |

- **许可说明**：DIMENSHOP 素材部允许免费/商用及加工后嵌入作品使用，**禁止将原始音频文件直接二次打包转售**；Google Open Sound Library 为免版税自由使用资源。

## 视觉与交互设计原则

| 参考项目 | 借鉴细节 |
|---|---|
| [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) | 暗夜精密声学硬件色板（哑光深炭底 + 暖钨丝琥珀微光）、`tabular-nums` 等宽读数防跳动、克制边框 |
| [emilkowalski/skills](https://github.com/emilkowalski/skills) | 拖拽光标 1:1 零延迟跟手（音频平滑 `tau=25ms`），状态切换采用临界阻尼弹簧 `cubic-bezier(0.22, 1, 0.36, 1)` |
| 原生 `Canvas` 动态层 | 60fps 绘制各向异性声波涟漪、双耳 RMS 光晕、入耳聚焦锁环、Ping-Pong Delay 回声环与 Looper 轨迹丝带 |
| [Explorable Explanations](https://explorabl.es/) | 参数即因果：调 Delay 时双耳胶囊按真实毫秒交替闪烁回声；贴耳探入时锁环与近讲光晕同步浮现 |
| [Lucide](https://lucide.dev/icons/) | 线性统一的道具与耳廓控制图标 |

## 本地开发与构建

```bash
npm install
npm run dev          # 本地开发预览（http://localhost:5173）
npm run build        # 标准生产构建
npm run build:pages  # GitHub Pages 子路径（/AsimR/）构建
npm run build:audio  # 可选：重建 public/audio/ 下 48kHz/24-bit WAV 音源库
```

## 快捷键速查

- `Q` / `E`：独立切换左耳 / 右耳捂耳耳压效应
- `Space`：待命 / 结束 `Motion Looper` 轨迹循环录制
- `M`：一键静音护耳
- 鼠标滚轮（舞台内）：调节道具高度角（头顶 / 耳道平齐 / 颈侧）
