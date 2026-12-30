# AsimR — 3D 拟物双耳人头麦实时 ASMR 工作台

> **在线体验（GitHub Pages）**：https://sumire233.github.io/AsimR/ （请佩戴立体声耳机）

纯前端、零后端依赖的 **浏览器原生虚拟双耳声学引擎（`AsimR v0.8.0`）**：以拟真可旋转 `Neumann KU 100` 3D 模型为舞台，融合 **实测 KU100 近场 HRIR 卷积**、**RWTH Aachen AIR 真实房间 BRIR 声场**、**L1 硅胶耳五分区气导/结构双层声学**、**特征引导无限非重复颗粒纹理合成**、**程序化行为树自动演奏导演** 与 **`48kHz / 24-bit` 无损立体声 WAV 内录导出**。

## 核心声学与交互特性

- **实测 `Neumann KU 100` 近场 HRIR 双耳引擎（`v0.5.0`）**
  - 基于 **TH Köln Audio Group** 公开实测库（`CIRC360_NF025` + `L2702_NF050/100/150`，`48kHz / 128-tap`，`CC-BY-4.0`），编译为紧凑二进制表 `public/acoustics/ku100_nf_hrir.{bin,json}`（`292 KB`，146 球面方向 × 4 距离壳体）。
  - 自研 `AudioWorklet`（`public/worklets/ku100-hrir-worklet.js`）实时完成球面 Top-3 + 距离插值 FIR 卷积与 128-sample 无爆音交叉淡化切换；右侧栏支持 **`KU100 实测近场` ⇄ `标准 Web HRTF`** 实时 A/B 对比。
  - 实测侧向 `ILD` 随距离递进：`1.50m +13.90 dB` → `1.00m +14.70 dB` → `0.50m +17.37 dB` → `0.25m +22.48 dB`（`ITD 673.8 → 714.2 µs`）。贴耳与耳道（`d > 0`）仍交由 `L1` 近耳直耦模型处理，不强行外推远场测量。
- **真实房间双耳脉冲响应 BRIR（`v0.6.0`）**
  - 提取自 **RWTH Aachen AIR Database v1.4**（`MIT License`，4 间真实人头麦房间：`录音棚`、`静谧书房`、`瓷砖回廊`、`木质厅堂`，总计 `497 KB`）。
  - 离线剥离直达声尖峰（避免与 KU100 直达声梳状滤波）并做 2.5ms half-Hann 起音与等能归一化；前端 `ConvolverNode(normalize=false)` + 18% 立体声交叉馈送，贴耳刮擦自动压干，且 **3D 舞台光影色温随房间预设同步联动**。
- **特征引导无限非重复颗粒纹理（`v0.7.0`）**
  - 对现有 48kHz 实录摩擦/流体素材做 `[RMS, ZCR, EnvFlux]` 特征秩切片语料分析，运行时按手速与耳距检索 Top-7 相近颗粒（8 步防重复环 + 50% Hann 窗等功率重叠 + 微音高抖动），消除 6 秒循环接缝；支持 **`无限颗粒重构` ⇄ `原始采样循环`** 即时 A/B 切换。
- **程序化 ASMR 自动演奏导演（`v0.8.0`）**
  - 零 LLM / 零 API 的层次行为状态机 + C1 Catmull-Rom 3D 样条 + **3D Ornstein-Uhlenbeck 相关随机手部微颤**，内置 **匠人耳搔** / **水沐头疗** / **助眠轻抚** 3 套节目单与 3 档节奏强度，自动完成接近、耳轮/耳背拂扫、耳甲/耳屏轻揉、耳道轻探、换耳环绕、停顿与换道具，并在 3D 舞台实时渲染动态轨迹丝带。

- **原生 3D 拟真 `Neumann KU 100` 棚拍舞台（Three.js + Blender 5.0 校准）**
  - 基于 Neumann 官方高清 `KU 100` 实拍图进行 Image-to-3D 重建并经 Blender 5.0 校准比例（实测宽 `190mm` / 深 `220mm` / 高 `274mm`）、还原 Nextel 暖橄榄深灰哑光涂层、下颌红色菱形 Neumann 铭牌、背部双旋钮与 `LOW BATT.` 开关面板及 CNC 阳极氧化圆盘底座（`public/models/ku100.glb`，`0.69 MB`），配合 `RoomEnvironment` PBR 棚拍反射。
  - 简洁纯净视口：当前版本已移除鼠标球体探头、涟漪波纹与模型表面发光高亮，仅保留 `Motion Looper` 3D 轨迹、`Q`/`E` 捂耳声学罩与双耳微弱声压/Delay 状态环（为后续 3D 道具模型与卡通指针预留空间）。
  - 右手坐标系与 Web Audio 1:1 统一（`+X` 右耳 / `+Y` 头顶 / `-Z` 额前人脸 / `+Z` 后脑），**无需再手动调节高度角滑杆**——射线拾取命中头颅/硅胶耳表面时磁吸贴合，未命中时自动投射到随镜头朝向旋转的 3D 空间平面。
  - 一键 4 枚平滑运镜预设：**全景俯斜**（左耳在左、右耳在右，与耳机直觉一致）、**左耳特写**、**右耳特写**、**耳背/后脑**。
  - 左键拖拽操作道具、右键/中键旋转视角、滚轮缩放；顶栏提供「道具操作中 / 旋转视角中」单键切换照顾触控板。
- **L1 硅胶耳 5 大解剖分区 + 耳道直耦声学建模**
  - 基于双耳近场「**气导层（HP/LP + 腔体谐振 + 耳廓反射凹陷）**」与「**硅胶结构传导层（`165Hz` 带通 + 软饱和）**」实时双层插值：
    - **耳轮外沿（Helix）**：`240Hz` 高通去闷响 + `7.6kHz` 窄带反射凹陷，气导明亮。
    - **耳背沟（Behind Pinna）**：`1.75kHz` 强低通 + 抬升硅胶结构传导低中频，模拟隔着耳背搓。
    - **耳甲腔（Concha Bowl）**：`3.65kHz` 碗腔宽谐振峰（`+5.8 dB`），空腔清脆。
    - **耳屏（Tragus）**：随手速动态开合低通（`580–4800Hz`）+ 鼓膜气压泵动，模拟耳道气门。
    - **耳垂（Earlobe）**：削减高频脆响，突出 `150–600Hz` 柔和黏滞摩擦。
    - **耳道深处（Ear Canal）**：纯单侧直耦（理论隔离 `> 42 dB`）+ 半闭管腔体塑形 + 回声自动闪避（切断 95% 延迟发送）。
  - 提供 **`L1 耳廓分区塑形`** 与 **`入耳直耦深度`** 滑杆，支持即时 `0% ⇄ 100%` A/B 对比。
- **人头麦效果器链与无损录制**
  - 双耳 `Ping-Pong Delay`、独立左/右耳 **捂耳耳压效应（Ear Cupping）**、3Dio 底噪/细雨/篝火环境铺底、末端 `-2 dB` 护耳 Limiter。
  - 3 套立体 3D `Motion Looper` 演示配方：**日式耳搔馆**、**深夜头疗 SPA**、**呼噜伴眠屋**；最多叠加 3 条自定义 3D 循环轨迹。
  - `AudioWorklet` 采集渲染线程 Float32 PCM 封装为 **`48kHz / 24-bit` RIFF WAV**，支持页内回放与一键下载；道具坞底部支持拖入本地音频挂载自定义道具。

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

## 本地开发与构建

```bash
npm install
npm run dev          # 本地开发预览（http://localhost:5173）
npm run build        # 标准生产构建
npm run build:pages  # GitHub Pages 子路径（/AsimR/）构建
npm run build:audio  # 可选：重建 public/audio/ 下 48kHz/24-bit WAV 音源库
python scripts/build_ku100_hrir.py   # 可选：重编 KU100 NF-HRIR 二进制表
python scripts/build_brir_assets.py  # 可选：按需切片提取 AIR v1.4 四间 BRIR
python scripts/generate_ku100_model.py  # 可选：拉取官方参考图并重建原始 GLB
```

> **声学数据与模型版权鸣谢**：
> - `KU100 NF-HRIR`：TH Köln Audio Group（Arend et al.，`CC-BY-4.0`）。
> - `BRIR` 房间脉冲响应：RWTH Aachen University AIR Database v1.4（Jeub et al.，`MIT License`，OpenSLR SLR20 镜像）。
> - `KU 100` 原始参考照片来源为 Neumann 官方公开产品页面，仅作为 3D 重建与声学工作台非商业演示校准参考；请勿将品牌商标或原始资产打包二次商用转售。

## 快捷键与鼠标操作

- **左键拖拽**：定位 3D 道具并刮擦硅胶耳各分区（可切换为左键旋转视角）
- **右键/中键拖拽**：360° 自由旋转 KU100 模型；**滚轮**：缩放视角
- `Q` / `E`：独立切换左耳 / 右耳捂耳耳压效应
- `Space`：待命 / 结束 3D `Motion Looper` 轨迹循环录制
- `M`：一键静音护耳
