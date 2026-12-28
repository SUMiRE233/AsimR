# AsimR — 拟物双耳人头麦实时 ASMR 工作台

> **在线体验（GitHub Pages）**：https://sumire233.github.io/AsimR/ （请佩戴立体声耳机）

本地优先、亦可纯静态在线托管的 `KU100 / 3Dio` 拟物双耳人头麦 Web 工作台：用鼠标或触控拖拽虚拟道具绕头实时做 ASMR，支持 `HRTF` 3D 空间化、近讲低频温热增强、双耳 `Ping-Pong Delay`、独立左右捂耳耳压效应（`Ear Cupping`）、多轨手法轨迹循环（`Motion Looper`），以及基于 `AudioWorklet` 的 **`48kHz / 24-bit` 无损立体声 WAV 内录导出**。

架构保持纯静态前端 + 本地无损音频资产，后续可直接套 `Tauri` 打包为独立 `.exe` 桌面软件，或接入 AI 音效生成 / 录播切片音源。

## 快速启动

```bash
npm install
npm run dev
```

打开浏览器访问 `http://localhost:5173`，**佩戴立体声耳机**后点击「开启双耳声场」或「演示预设」。

如需重新拉取/重建 `48kHz / 24-bit` 高解析音源库（`public/audio/`，原始下载自动缓存在 `scripts/.audio_cache/`，建 Git 时请将其加入 `.gitignore`）：

```bash
npm run build:audio
```

## 内置 17 款虚拟道具与音源出处

当前内置 **56 个 `48kHz / 24-bit PCM` WAV 文件（共 21.25 MB）**，清单见 [manifest.json](public/audio/manifest.json)：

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

- **许可边界**：DIMENSHOP 素材部允许免费/商用但**禁止将原音频直接二次打包转售**；Google Open Sound Library 属免版税自由使用。
- **扩展自定义 / AI 生成 / 录播切片音源**：在左侧道具坞底部「导入自定义音源」直接拖入本地 `.wav` / `.flac` / `.ogg` / `.mp3`，选择「连续摩擦循环」或「瞬态点击切片」，即可立即挂载到舞台参与双耳空间化与录制。

## 展示设计实验室取材清单

取材自 `c:\Users\SUMiRE\Desktop\展示设计实验室\设计库\候选资源.md` 与 `已试用手法.md`：

| 来源条目 | 借鉴细节 | 刻意舍弃的部分 |
|---|---|---|
| `Leonxlnx/taste-skill` | 暗夜精密声学硬件色板（哑光深炭底 + 暖钨丝琥珀微光）、`tabular-nums` 等宽读数防跳动、克制边框 | 舍弃大面积毛玻璃卡片堆叠与高饱和渐变 |
| `emilkowalski/skills` | 手搓拖拽 1:1 零延迟跟手（音频平滑 `tau=25ms`），切换与按钮使用临界阻尼弹簧 `cubic-bezier(0.22, 1, 0.36, 1)` | 舍弃拖拽光标滞后缓动（避免手眼耳失步） |
| 原生 `Canvas` 动态层 | 60fps 绘制各向异性声波涟漪、双耳 RMS 光晕、Ping-Pong Delay 交替回声环与 Looper 轨迹丝带 | 舍弃重型 3D WebGL 场景以防风扇噪音与音频爆音 |
| `Explorable Explanations` | 参数即因果：调 Delay 时双耳胶囊按真实毫秒交替闪烁回声；贴耳时近讲环同步浮现温热光晕 | 舍弃复杂 DAW 路由矩阵 |
| `Lucide` | 线性清晰道具与耳廓控制图标 | 舍弃干扰沉浸听感的炫技文字特效 |

## 30 秒戴耳机验收路径

1. 点击底部「**演示预设**」（每次点击轮换 3 套实录配方）：**日式耳搔馆**（梵天绒球 + 医用棉签）→ **深夜头疗 SPA**（洗发水泡沫 + 精油耳沐）→ **呼噜伴眠屋**（猫咪贴耳呼噜 + 耳廓揉捏）。
2. 在左侧分类栏筛选 `耳搔敲击` 或 `脉冲呼噜`，试搓 **魔术贴耳搔**、**近场轴体打字**、**碎冰琉璃** 或 **猫咪贴耳呼噜**。
3. 按快捷键 `Q` / `E`（或点舞台两侧耳罩按钮）：验证左/右耳独立低通闷响与 `145Hz` 耳压腔体感。
4. 点击右下角「**无损 WAV 内录**」录 3–5 秒后停止，试听并导出 `48kHz / 24-bit` 无损立体声 PCM WAV。

## 快捷键

- `Q` / `E`：独立切换左耳 / 右耳捂耳耳压效应
- `Space`：待命 / 结束 Motion Looper 轨迹循环录制
- `M`：一键静音护耳
- 鼠标滚轮（舞台内）：调节道具高度角（头顶 / 耳道平齐 / 颈侧）
