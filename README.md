<div align="center">

# 🌲 PRIMAL WOODS

### DeepSeek-V4.1-Flash-1214 · 3D Capability Test

**From Code to a Living World.**

*Exploring the 3D World-Building Capabilities of DeepSeek-V4.1-Flash-1214.*

> A procedural 3D forest ecosystem built to explore the 3D world-building, coding and visual engineering capabilities of DeepSeek-V4.1-Flash-1214.

一个用于测试 **DeepSeek-V4.1-Flash-1214** 3D 开发能力的实验项目。<br>
从一片草地开始，逐步构建完整的原始森林生态世界，涵盖程序化地形、植被生成、动态水体、风场模拟、天气系统、空间音频和实时渲染优化。

[![Model: DeepSeek-V4.1-Flash-1214](https://img.shields.io/badge/Model-DeepSeek--V4.1--Flash--1214-1f5c44?style=flat-square)](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214)
[![Project: Primal Woods](https://img.shields.io/badge/Project-Primal%20Woods-2f6f5e?style=flat-square)](https://github.com/violet-evergarden/forest)
[![Engine: Three.js](https://img.shields.io/badge/Engine-Three.js-3b7a68?style=flat-square)](https://threejs.org/)
[![Language: TypeScript](https://img.shields.io/badge/Language-TypeScript-4b8f7a?style=flat-square)](https://www.typescriptlang.org/)
![Rendering: WebGL2 / GLSL](https://img.shields.io/badge/Rendering-WebGL2%20%2F%20GLSL-5c9e8a?style=flat-square)
![Build: Vite / pnpm](https://img.shields.io/badge/Build-Vite%20%2F%20pnpm-6eae9a?style=flat-square)

[**Live Demo**](https://violet-evergarden.github.io/forest/) · [**GitHub Repository**](https://github.com/violet-evergarden/forest) · [**Model on Hugging Face**](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214)

![Primal Woods — 清晨启动界面](docs/previews/01-start-dawn.png)

</div>

<p align="center">
<a href="#about-this-experiment">About</a> ·
<a href="#live-demo">Live Demo</a> ·
<a href="#gallery">Gallery</a> ·
<a href="#core-capabilities">Capabilities</a> ·
<a href="#seven-biomes">Biomes</a> ·
<a href="#technical-architecture">Architecture</a> ·
<a href="#performance-engineering">Performance</a> ·
<a href="#quick-start">Quick Start</a> ·
<a href="#controls">Controls</a> ·
<a href="#roadmap">Roadmap</a> ·
<a href="#about-and-credits">Credits</a>
</p>

## About This Experiment

> **From Code to a Living World.** — Exploring the 3D World-Building Capabilities of DeepSeek-V4.1-Flash-1214.

This project explores how far **DeepSeek-V4.1-Flash-1214** can go in building a complete interactive 3D environment.

**测试范围 / Test Scope**

1. Procedural 3D World Generation
2. Terrain and Ecosystem Construction
3. Three.js Scene Architecture
4. GLSL Shader Development
5. Dynamic Water and Vegetation
6. Environmental Audio and Weather
7. LOD and Runtime Optimization
8. Iterative Debugging and Visual Refinement

**测试目的**：不是单纯测试模型能否生成一个 Three.js 页面，而是通过持续迭代，让模型参与复杂 3D 场景的构建、问题诊断、视觉优化和性能调优。

**实际开发方式**：项目由人类作者设定阶段任务、验收标准与性能约束（例如「未经实测，不允许宣称达到 50 FPS」），DeepSeek-V4.1-Flash-1214 在 AI 编程环境中完成架构设计、Three.js / GLSL 实现、重构、测试脚本编写与问题定位，并通过多智能体协作并行推进各子系统。每个阶段都经过真实构建、`scripts/smoke.mjs` 自动化冒烟测试、逐场景截图与像素差分、`scripts/perf-test.mjs` 性能实测；所有性能数字均来自本机真实运行并记录于 `docs/perf-results.json`。

本项目**不是官方 Benchmark**，也不声称模型在无人工干预下独立完成全部工作；未实测的项目（Retina / 高 DPR、其他浏览器与 GPU、音频听感等）在文中均标注为**待测**或已知限制。

## Live Demo

**在线体验 → [https://violet-evergarden.github.io/forest/](https://violet-evergarden.github.io/forest/)**

已验证在线可访问（2026-12-28 检查：GitHub Pages 页面与 JS / CSS 资源均返回 HTTP 200，使用相对资源路径）。点击「进入森林」后即可用键鼠探索；桌面浏览器需支持 **WebGL2**，首次加载约 4–8 秒。

| Entry | Link | Notes |
| --- | --- | --- |
| **Live Demo** | [https://violet-evergarden.github.io/forest/](https://violet-evergarden.github.io/forest/) | GitHub Pages 在线运行，无需安装 |
| **GitHub Repository** | [https://github.com/violet-evergarden/forest](https://github.com/violet-evergarden/forest) | 源码、Issue 与 Actions 部署工作流 |
| **Source Code** | [https://github.com/violet-evergarden/forest/tree/main/src](https://github.com/violet-evergarden/forest/tree/main/src) | `src/` 下的 TypeScript / GLSL 源码 |

## Gallery

以下画面全部来自项目实际运行截图（1440×900，DPR 1，Headless Chrome + ANGLE Metal），存放于 `docs/previews/`。

### A. Forest World

| | |
| :---: | :---: |
| ![清晨草甸与树林](docs/previews/02-hud-meadow.png) | ![正午原始丛林](docs/previews/06-jungle-noon.png) |
| **清晨草甸 · Sunlit Meadow**<br>出生点的开阔草地、成片野花与秋色橡树、枫树；HUD 显示当前区域、天气胶囊、罗盘与小地图。 | **正午丛林 · Primeval Jungle**<br>芭蕉、翠竹、藤蔓、板根与巨型蕨类交叠的潮湿低地，树冠透光与林间薄雾同时生效。 |
| ![古树圣地](docs/previews/05-ancient-grove.png) | ![黄昏幽深密林](docs/previews/07-deep-forest-dusk.png) |
| **古树圣地 · Elder Grove**<br>约 50 米高的程序化古树：板根、贴地巨根、树洞与垂藤；近景是芭蕉大叶与林下野花。 | **黄昏密林 · Deep Woods**<br>针阔混交密林、蕨类、苔藓、枯立木与树桩；紫粉暮色中萤火虫开始出现。 |

### B. Water Ecosystem

| | |
| :---: | :---: |
| ![清晨蜿蜒河谷](docs/previews/03-river-dawn.png) | ![飞瀑深潭](docs/previews/04-waterfall-pool.png) |
| **清晨河谷 · Winding River**<br>河面宽度由地形与水边线扫描决定，倒映森林与远山；前景香蒲、芦苇与睡莲贴合岸线。 | **飞瀑深潭 · Cascade Pool**<br>约 24 米落差的 3 层水帘沿崖面自动贴合，落点白沫、水雾与彩虹；潭面使用 HDR 平面反射。 |
| ![晴日河面反射](docs/previews/10-weather-sunny-river.png)<br>**晴日河面 · Reflection & Refraction**<br>晴朗天气下的河面反射、折射、浅滩白沫与焦散；水面与河床卵石、岸边植物的关系清晰可见。 | **Water Boundary System**<br><br>启动时沿地形高度场扫描水陆交界，生成 128 段水潭边界表与下折裙边；河道着色器裁掉落进水潭的片元。<br><br>每次启动自动执行 5 项边界审计，当前 **0 处穿模 / 悬空**。 |

### C. Dynamic Environment

| | |
| :---: | :---: |
| ![微风中的草地](docs/previews/14-grass-breeze.png) | ![阵风扫过草地](docs/previews/15-grass-gust.png) |
| **微风草地 · Breeze**<br>每片草拥有独立的相位、频率、幅度与初始倾斜；近景叠加双频摆动与局地阵风，根部固定、草尖柔软弯曲。 | **阵风过境 · Gust**<br>阵风前沿自远及近依次扫过，草叶沿悬臂剖面伏低，过境后以各自节奏阻尼回摆。 |
| ![多云草甸](docs/previews/11-weather-cloudy-meadow.png) | ![轻雾水潭](docs/previews/12-weather-fog-pool.png) |
| **多云 · Cloudy**<br>云量上升、天空偏灰蓝，光斑与阴影随风变化，草甸与树林保持通透。 | **轻雾 · Fog**<br>雾密度升高、地平线泛白；瀑布水雾在雾中更浓，潭面反射与远山逐渐柔化。 |
| ![小雨水潭](docs/previews/13-weather-rain-pool.png)<br>**小雨 · Rain**<br>1400 条顶点着色器雨丝、水面雨滴涟漪、湿润变暗的地表与调整后的天空散射同时出现。 | **One State, One World**<br><br>同一份 `EnvironmentState` 驱动风、云、雨、雾、湿度、水面、植被、粒子与音频：<br><br>风力增强 → 草浪 / 树冠 / 落叶 / 水纹 / 风声同步增强；<br>下雨 → 雨丝 / 涟漪 / 湿润地表 / 雨声同步出现。 |

### D. Technical Showcase

| | |
| :---: | :---: |
| ![Water Debug Mode](docs/previews/08-water-debug.png) | ![Performance HUD](docs/previews/09-performance-hud.png) |
| **Water Debug Mode**<br>按 `G` 或 `?debug=water` 开启：黄色水体网格、青色边界、绿色法线、品红瀑布流向与左下角审计面板（0 穿模）。 | **Performance HUD**<br>按 `F` 或 `?perf=1` 开启：FPS、帧时间、CPU / GPU 分通道、Draw Calls、Chunk / LOD、粒子与内存估算。 |

**LOD 与动态加载**没有单独的静态截图：上图右侧 Performance HUD 中的可见 / 已加载 Chunk（25 / 30）、LOD 对象与区块统计即为其运行时状态；阈值与预算见 [Forest Streaming and LOD](#forest-streaming-and-lod)。

## Core Capabilities

### World Generation

- **Procedural Terrain** — 216×216 高度网格（约 9.4 万三角形），由 fbm / 山脊噪声与 `heightfield.ts` 雕刻出山谷、丘陵、河床、水潭、瀑布高原与环形山脉。
- **Seven Biome Regions** — 7 个生态区以高斯权重 + 噪声平滑过渡、没有硬边界；HUD 随位置实时识别区域并提示新发现。
- **Forest Vegetation** — 1020 棵树（松 / 杉 / 橡 / 枫共 8 种树形与多套秋色）、约 4.4 万草丛、4080 株野花、1600 株蕨类、520 灌木、863 芦苇香蒲、300 芭蕉、223 竹，全部程序化生成。
- **Ancient Trees** — 约 50 米高的独立古树模型：盘根巨根、板根褶皱、树洞、约 300 张大型叶簇卡片与垂挂藤帘。
- **Natural Caves** — 西北岩石山谷中的巨石拱门岩洞，包含钟乳石、暗部光照、岩缝与碰撞体。

### Water Simulation

- **Dynamic River** — 约 458 米长的 Catmull-Rom 河道，水面宽度与河床由地形雕刻决定，浅滩急流、深水弯道与流向变化在着色器中完成。
- **Water Boundary System** — 启动时扫描地形-水面交线生成水边线、128 段水潭边界表与下折裙边，河道着色器裁掉与水潭重叠的片元，水陆交界由地形与水面自然相交形成。
- **Waterfall Simulation** — 约 24 米落差的 3 层水帘沿崖面自动贴合，120 个水雾团、240 个水花粒子与彩虹随距离 / 天气 / 接近度显隐。
- **Reflection and Refraction** — 640×360 HDR 平面反射按需重绘（每 2 帧、仅近水且位于视野前方时），折射、深度吸收与风纹、雨滴涟漪、岩石绕流在共享水面着色器中完成。
- **Foam and Caustics** — 浅滩白沫、落点白沫、岩石环泡沫与尾流、近岸焦散由 256² 噪声贴图与 512² 绕流图驱动。

### Environmental Simulation

- **3D Wind Field** — 基础风 + 双行进波（主风向与偏转 37° 波）+ 最多 3 条传播中的局地阵风前沿 + 区域风纹理，写入共享 uniform 驱动全场景。
- **Grass Animation** — 每片草 / 叶携带 `aGust` / `aFlex` 独立参数，在顶点着色器中完成悬臂式弯曲、双频摆动、阵风伏低、草尖细颤与阻尼回摆。
- **Tree Sway** — 乔木、针叶、藤蔓、芭蕉、竹按刚度分级做主干、侧枝、叶尖的多频摆动；阔叶保留逆光透光与冠层内部明暗。
- **Dynamic Weather** — 晴 / 多云 / 轻雾 / 小雨自动调度与 7.5–13.5s 平滑过渡，联动雨丝、湿度、天空、雾、光照、水雾与音频。
- **Environmental Audio** — 纯程序化 WebAudio 分层引擎：风与树叶底噪、14 种鸟鸣、昆虫、随机事件、3 层瀑布 + 10 段河流 3D Panner、地形遮挡与 6 类地表脚步。

### Rendering & Performance

- **Chunk Streaming** — 64m × 64m 共 64 个 Chunk；收集器懒烘焙合并，每帧构建预算 2.4ms / 最多 3 个任务，重任务后限 1 个。
- **Three-Level LOD** — LOD0 ≤ 42m、LOD1 ≤ 108m、LOD2 ≤ 195m 预加载，带迟滞与 0.32s 抖动交叉淡化；LOD2 使用 4×2 HalfFloat Impostor 图集。
- **Frustum Culling** — 以 Chunk 包围球做视锥与朝向判定，背后 Chunk 不预加载 / 不构建 LOD2，超出保留距离自动释放。
- **GPU Instancing** — 雨丝、水雾、水花、光柱、萤火虫、花粉、蝴蝶、鸟群、落叶与 2220 颗卵石使用 InstancedBufferGeometry / InstancedMesh。
- **Performance HUD** — `F` 键或 `?perf=1` 实时显示 FPS、帧时间、CPU / GPU 分通道耗时、Draw Calls、三角形、Chunk / LOD、粒子与内存估算。

## Seven Biomes

整片森林约 520 × 520 米，可活动半径约 214 米；各区域之间通过权重高斯 + 噪声自然过渡。HUD 左上角随位置实时显示当前区域，第一次进入新区域时弹出「新发现」提示。

| # | Biome | 区域 | 位置（世界坐标） | 生态特征 | 预览 |
| --- | --- | --- | --- | --- | --- |
| 1 | Meadow | 外围草甸 Sunlit Meadow | 出生点 `(38, 144)` 一带 | 开阔草地、成片野花、稀疏橡树 / 枫树、蝴蝶与飘落秋叶；河流从西北蜿蜒而来 | [02](docs/previews/02-hud-meadow.png) |
| 2 | Deep Forest | 幽深密林 Deep Woods | 东北 `(66, -62)` 附近 | 高密度松树、杉树与阔叶树，厚苔藓、蕨类、倒木、树桩、枯立木；萤火虫主要栖息地 | [07](docs/previews/07-deep-forest-dusk.png) |
| 3 | River Valley | 蜿蜒河谷 Winding River | 自水潭 `(-40, -103)` 向东南贯穿全图 | 宽度随地形变化的水面、浅滩急流白沫、深水弯道、岸边芦苇香蒲、倒映林木的流动水面 | [03](docs/previews/03-river-dawn.png) |
| 4 | Waterfall Sanctuary | 飞瀑深潭 Cascade Pool | 北部 `(-42, -116)` / 崖壁 `z ≈ -151` | 约 24 米落差主水帘 + 两条副水帘、岩壁、天然水潭、睡莲与荷花、水雾、水花与彩虹 | [04](docs/previews/04-waterfall-pool.png) |
| 5 | Tropical Jungle | 原始丛林 Primeval Jungle | 东部 `(112, 34)` 附近 | 芭蕉 / 大叶植物、翠竹、缠绕藤蔓与垂挂藤帘、板根、巨型蕨类与丰富的林下层次 | [06](docs/previews/06-jungle-noon.png) |
| 6 | Ancient Tree Sanctuary | 古树圣地 Elder Grove | 西部 `(-102, 30)` | 约 50 米高巨型古树：板根、贴地巨根、朝向草甸的树洞、垂藤与垂叶；周围厚落叶层与野花 | [05](docs/previews/05-ancient-grove.png) |
| 7 | Rocky Valley | 岩石山谷 Rocky Valley | 西北 `(-118, -45)` 一带 | 起伏山丘、山脊、巨石露头、天然岩洞（巨石拱门 + 钟乳石）、岩缝与苔藓 | 暂无独立预览图 |

**推荐探索路线**：草甸 → 沿河向西北 → 古树圣地 → 岩石山谷与岩洞 → 飞瀑深潭 → 瀑布顶端高原溪流或东侧原始丛林 → 穿过竹林回到草甸。

## Technical Architecture

### Tech Stack

| Layer | Technology |
| --- | --- |
| 3D Engine | Three.js 0.188（WebGL2、WebGLRenderTarget、PMREMGenerator、InstancedMesh） |
| Language | TypeScript 5（严格模式） |
| Rendering | WebGL2（HalfFloat HDR 渲染目标、DepthTexture） |
| Shader | GLSL（风场、水面、瀑布、天空、Impostor、雨丝与粒子） |
| Build Tool | Vite 6 |
| Package Manager | pnpm |
| Deployment | GitHub Pages（GitHub Actions） |

### Source Modules

| Module | Key files | 职责 |
| --- | --- | --- |
| **World Generation** | `src/world/config.ts`, `heightfield.ts`, `terrain.ts`, `rocks.ts`, `sky.ts`, `src/core/noise.ts` | 世界尺度与生态权重、高度场与水系雕刻、地形网格与烘焙材质、岩石 / 岩洞 / 崖壁、天空 CubeMap 烘焙 |
| **Vegetation System** | `src/vegetation/forest.ts`, `trees.ts`, `ancient.ts`, `undergrowth.ts`, `vines.ts`, `materials.ts`, `geometry.ts`, `textures.ts`, `instancer.ts` | 树种 / 古树 / 草丛 / 花 / 蕨 / 灌木 / 藤蔓几何与贴图、风场材质注入、Chunk 收集器适配 |
| **Water System** | `src/world/waterBounds.ts`, `water.ts`, `waterfall.ts`, `waterTex.ts` | 岸线扫描与边界表、水域网格与共享水面着色器、水帘 / 水雾 / 水花 / 彩虹、噪声贴图、启动审计 |
| **Environment Controller** | `src/world/environment.ts`, `envUniforms.ts`, `src/effects/weatherFx.ts` | 风场 / 天气 / 局地阵风 / 玩家交互状态计算，写入共享 uniform；雨丝粒子 |
| **Audio Engine** | `src/audio/audio.ts`, `ground.ts` | 分层环境声、3D Panner、地形遮挡、天气雨声、六类地表脚步 |
| **Streaming & LOD** | `src/world/streaming.ts`, `impostor.ts` | 64m Chunk 收集与懒烘焙、三级 LOD、构建预算与资源释放、Impostor 图集 |
| **Rendering Pipeline** | `src/core/pipeline.ts`, `src/effects/atmosphere.ts`, `src/main.ts` | HDR 多通道管线、按需反射 / 阴影、色调映射与后处理、GPU 计时、主循环 |
| **Player & UI** | `src/player/player.ts`, `colliders.ts`, `src/ui/hud.ts` | 第一人称控制、空间哈希碰撞、HUD / 小地图 / Performance HUD |

<details>
<summary><strong>Directory tree &amp; key files</strong></summary>

```text
.
├── index.html                  # 启动 / 暂停界面、HUD、Performance HUD、探索指南
├── src
│   ├── main.ts                 # 启动流程、主循环、输入、调试接口
│   ├── style.css
│   ├── core
│   │   ├── noise.ts            # 确定性随机、值噪声、fbm、山脊噪声
│   │   └── pipeline.ts         # HDR 管线、按需反射 / 阴影、GPU 计时
│   ├── world
│   │   ├── config.ts           # 世界尺度、生态权重、河流 / 水潭 / 瀑布参数
│   │   ├── heightfield.ts      # 高度场与水系雕刻
│   │   ├── terrain.ts          # 地形网格与烘焙材质
│   │   ├── envUniforms.ts      # 共享环境 uniform 与 3D 风场 GLSL
│   │   ├── environment.ts      # EnvironmentController（风 / 天气 / 局地阵风 / 玩家交互）
│   │   ├── sky.ts              # 天空 CubeMap、PMREM、时段预设、天气叠加
│   │   ├── waterBounds.ts      # 岸线扫描、水潭边界表、穿模审计
│   │   ├── waterTex.ts         # 水体噪声贴图
│   │   ├── water.ts            # 水域网格、水面着色器、Water Debug Mode、audit()
│   │   ├── waterfall.ts        # 贴壁水帘、水雾 / 水花 / 彩虹、瀑布审计
│   │   ├── impostor.ts         # LOD2 Impostor 图集
│   │   ├── streaming.ts        # Forest Streaming System 与三级 LOD
│   │   └── rocks.ts            # 岩石、崖壁、洞穴、卵石
│   ├── vegetation
│   │   ├── textures.ts / geometry.ts / materials.ts
│   │   ├── trees.ts / ancient.ts / forest.ts / undergrowth.ts / instancer.ts / vines.ts
│   ├── effects
│   │   ├── atmosphere.ts       # 光柱、萤火虫、花粉、蝴蝶、鸟群、落叶
│   │   └── weatherFx.ts        # 雨丝粒子（1400 实例，1 draw call）
│   ├── player
│   │   ├── player.ts           # 第一人称控制
│   │   └── colliders.ts        # 空间哈希碰撞
│   ├── audio
│   │   ├── audio.ts            # 分层 / 3D 空间化环境音频引擎
│   │   └── ground.ts           # 六类地表分类（脚步音色）
│   └── ui/hud.ts               # HUD、小地图、Performance HUD
├── scripts
│   ├── smoke.mjs               # 端到端冒烟测试（33 项）
│   └── perf-test.mjs           # 自动性能测试（9 场景）
├── docs
│   ├── previews/               # 预览图 01–15
│   ├── perf-baseline.json      # 优化前基线实测
│   └── perf-results.json       # 最终性能实测
├── public/.nojekyll            # GitHub Pages 关闭 Jekyll
├── .github/workflows/deploy.yml
├── pnpm-workspace.yaml
├── vite.config.ts / tsconfig.json / package.json
└── README.md
```

</details>

### Rendering Pipeline

所有渲染工作在**线性 HDR**（HalfFloat 渲染目标）中完成，`src/core/pipeline.ts` 按 5 个阶段组织：

1. **平面反射（按需）** — 镜像相机 + 斜裁剪近平面只渲染 Layer 0 到 640×360 的 `reflectionRT`（`?quality=low` 为 448×252）；仅靠近水体且水体位于视野前方时启用，镜头移动 / 转动时每 2 帧刷新一次，静止时复用已有反射贴图。
2. **不透明主通道** — Layer 0（地形、天空、LOD0 / LOD1 树木、岩石、古树、崖壁）+ Layer 2（LOD2 Impostor、林下 LOD1 大植物等远景层）渲染到 `sceneRT`（颜色 + DepthTexture）；阴影贴图（1024² PCF，±48m）仅在相机移动 > 4.2m、切换时段或 12 秒兜底时重绘。
3. **背景 + 深度重建** — 全屏通道采样 `sceneRT` 的颜色与深度并写入 `beautyRT`，用 `gl_FragDepth` 把不透明深度带入透明通道（材质必须保持 `depthTest: true` + `AlwaysDepth` + `depthWrite: true`）。
4. **水体与透明特效通道（Layer 1）** — 河流、水潭、溪流、瀑布水帘、水雾、水花、彩虹、光柱、萤火虫、花粉等叠加进 `beautyRT`，复用不透明深度做遮挡；调试模式额外渲染 Layer 3。
5. **最终合成** — 6 步径向神光（仅太阳位于屏幕范围内时执行）→ 4 邻域 HDR FXAA-lite → ACES 色调映射 → 饱和度 / 冷暖分离调色 → 暗角 → 颗粒 → sRGB 输出。

**光照与氛围**：三时段预设（清晨 / 正午 / 黄昏）在约 1.6 秒内平滑插值；启动时把程序化天空渲染为 512² HalfFloat CubeMap（三套预设）并经 `PMREMGenerator` 生成环境贴图，运行时穹顶只需一次 `textureCube` 采样（opaque 通道天空成本约 6ms → 1ms）。`FogExp2` 指数雾与所有材质、水面、瀑布、粒子接入同一雾参数；约 80 道世界空间光柱沿太阳方向重定向。GPU 计时通过 `EXT_disjoint_timer_query_webgl2` 采集每通道耗时 EMA。

### Water Boundary System

项目中最大的一次「问题诊断 → 系统化修复」：不再用固定宽度的河道条带与固定半径的水潭圆盘，而是让水面网格严格服从地形高度场。

- **岸线扫描**：`findShoreSpan()` 沿任意横截面从中心向两侧扫描 `heightAt()`，返回地形与水面相交的左右水边线；河流 / 溪流水面宽度与水潭半径全部由此求得。水潭用 128 段极角查找表 `POOL_RIM[θ]`（打包为 129×1 浮点纹理 `pool-rim-table`）描述边界。
- **互补拼接与裙边**：水潭覆盖 `r < POOL_RIM(θ)`；河道从 `t = 0` 生成，片元着色器 `uClipPool` 裁掉落入水潭内部的片元，绘制顺序固定（水潭 9 → 河道 10）。所有水体最外圈为比水面低 7cm 的下折裙边，顶点压在地形内，可见水陆交界由地形与水面自然相交形成。
- **地形配合**：`carvePool` 过渡带不再向下拉扯高出水面的崖壁 / 台地；`carveRiver` 从 `t = 0` 平滑切入；`carvePlateauStream` 抬升最低堤岸并以 `cliffLineZ(x)` 收束为溢流缺口；瀑布水帘用 7 步二分沿 `cliffFrontZ(x, y)` 贴合崖面。
- **管线深度修复**：`beautyRT` 深度重建材质必须使用 `depthTest: true` + `AlwaysDepth` + `depthWrite: true`，否则 WebGL 在关闭深度测试时不会写入深度缓冲，effects 通道的水体 / 粒子遮挡会全部失效。

启动时 `water.audit()` 与 `waterfall.audit()` 自动执行并打印 `[WaterBoundary]` 日志，可通过 `__forest.getWaterAudit()` 查看：

| Check | 判定规则 | 当前结果 |
| --- | --- | --- |
| `water-over-land` | 水面内部顶点（`aShore > 0.3`）处地形高于水面超过 0.12m | 0 |
| `edge-floating` | 边界裙边顶点处地形低于裙边超过 0.06m | 0 |
| `edge-buried` | 裙边埋入地形超过 0.85m | 0 |
| `sheet-in-rock` | 水帘顶点处地形高于该点 0.35m 以上 | 0 |
| `fall-outside-pool` | 水帘底部一行越出水潭范围或高于潭面 | 0 |

<details>
<summary><strong>修复前的根因记录（为什么需要 Water Boundary System）</strong></summary>

- 水潭网格按固定半径 `edge + 2.38` 画圆盘，而地形真实水陆交线在 `edge + 3.1 ~ 3.5` 随角度与噪声起伏，交界处靠深度测试硬切；河流网格是固定宽度 `s.w * 1.03` 的条带，与地形雕刻宽度不一致。
- 水潭出口处河面与潭面高度不连续，潭缘抬升的土坎在 `t = 0.018~0.055` 才被切开；`carvePool` 的 19m 过渡半径把高出水面 25m 的崖顶台地也向下拉，局部地形被压到水面以下。
- 高原溪流末端越过崖口悬空、低洼侧外溢；瀑布水帘用常数 `lipZ`，而崖口线 `cliffLineZ(x)` 沿 x 倾斜约 ±2m，右侧副水帘顶部嵌入台地。
- 远景河面在关闭平面反射后退化为解析天空，掠射角菲涅尔≈1 形成发白「纸带」；反射每 2 帧无条件重绘并与阴影刷新叠加形成掉帧尖峰。
- `beautyRT` 的深度重建 pass 使用 `depthTest: false`，WebGL 不写深度，导致 effects 通道中水面 / 水帘 / 水雾 / 粒子对不透明场景的遮挡全部失效。

</details>

### Wind and Grass System

`src/world/environment.ts` 的 `EnvironmentController` 统一产生风场、天气与玩家交互状态并写入 `src/world/envUniforms.ts` 的共享 uniform；草地、树木、水面、瀑布、雨丝、粒子与音频全部读取同一份状态。

- **多层 3D 风场**：基础风（多周期正弦慢变 + 区域风力纹理）→ 中尺度行进波 `envWaveField`（主风向与偏转 +37° 两组波，波长 1× / 1.72×，速度 1× / 1.43×，64×64 区域纹理 G/B 通道提供相位扭曲与斑块包络）→ 局地阵风前沿 `envLocalGust`（最多 3 条同时存在，独立起点 / 方向 / 传播速度 7.5–12 m/s / 寿命 2.6–4.5s / 前沿宽度 4.6–8.8m，含渐起、峰值、衰减与 `rear` 恢复区包络）。
- **每片草独立参数**：`aGust`（相位、频率倍率、幅度倍率、高度）与 `aFlex`（初始倾斜、响应速度、弹性恢复速度、叶宽）在几何生成时烘焙、流式合并时拷贝；当前约 70+ 个带属性 Mesh、约 103 万顶点。根部 `aWind = 0` 位移恒为 0，位移按悬臂剖面 `prof = w·(0.5 + 0.5w)` 分配。
- **多层草叶运动**：整体倾斜 + 双频风波摆动（带 `resp` 滞后）+ 局地阵风伏低 + 阵风过境阻尼回摆（`rear` 包络 × 每片草 `recov`）+ 草尖细颤 + 强风高度下降 `drop`。近景（< 42m）完整双波 + 局地阵风，中远景退化为单波单频，LOD1 草毯使用低成本材质 `grassCardFar`。
- **不同植物不同响应**：短草高频小幅、高草低频大摆、花头相对花茎延迟回弹、蕨类每片羽叶独立相位、灌木外围枝叶幅度大、芦苇低频大摆；乔木 / 针叶使用单波 `envWaveField1` + 含阵风分量的全局 `uWindGust`，阔叶与针叶按刚度分级摆动。
- **风力分级**：微风（< 0.36）、和风（0.36–0.78）、强风（> 0.78）、阵风（阵风包络 > 0.28 且 strength > 0.68）。
- **玩家交互**：1.75m 半径推草力（沿平滑后的移动方向与速度，越高倾斜越大），停步后约 0.6s 衰减回正；涉水触发 3 个环形缓冲的玩家涟漪与入水水花。

<details>
<summary><strong>aGust / aFlex 参数范围与 Shader 核心公式</strong></summary>

| 属性 | 分量 | 含义 | 烘焙范围 |
| --- | --- | --- | --- |
| `aGust` (vec4) | x / y / z / w | 相位 0..1 / 摆动频率倍率 / 摆动幅度倍率 / 草叶高度（米） | 短草频率 ~1.1–1.42、高草 ~0.74–1.0；短草幅度 0.6–0.95、高草 1.0–1.5、花 / 蕨 1.0–1.5 |
| `aFlex` (vec4) | x / y / z / w | 初始倾斜 0..1 / 响应速度 / 弹性恢复速度 / 草叶宽度（米） | 倾斜 0–0.24；响应：短草 0.8–1.16、高草 0.72–0.95、花头 ×0.52–0.68（延迟）、蕨 0.82–1.02；恢复 0.66–1.35 |

- 悬臂剖面：`prof = w · (0.5 + 0.5w)`；根部固定，草尖最大。
- 双频摆动：`sway1 = sin(ts·0.97 + a1 − lag·0.8)`，`sway2 = sin(ts·1.72 + a2 − lag·1.2)`，`lag = (1 − resp)·1.5`。
- 阵风伏低：`gustBend = (localGust·1.42 + uWindGust·field·0.5)·(0.76 + 0.24·resp)`，沿 `lg.xy` 方向弯曲。
- 回弹：`recOsc = sin(uTime·(2.5 + 2.1·recov) + phase·7π) × rear × (0.55 + 0.55·recov)`。
- 草尖细颤：`flutterV = sin(ts·5.6 + …) × (0.3 + 0.7·field) × (0.45 + 1.1·w²)`。
- 强风伏低：`drop = min(d2 / (2·max(H, 0.16)·1.35), 0.72·H·w)`，`d2 = |bendXZ|²`，保证草尖不穿地。

| 植物 | 模式 | 行为 |
| --- | --- | --- |
| 短草（grass-a/b/low/wide、dry-grass） | `grass` | 根部固定；高频小幅细颤，对轻风敏感；强风沿风向伏低 |
| 高草（grass-tall 带草穗） | `grass` | 低频大摆（`freq` 0.72–0.95、`amp` 1.2–1.5），草穗明显伏低 |
| 草毯卡片（grass-carpet） | `grass` + LOD1 `grassCardFar` | LOD0 完整双波 + 局地阵风 + 回弹；LOD1 单波廉价风场 |
| 野花（6 种花朵、羽扇豆） | 柔叶 `bladeKind = 1` | 花茎独立相位柔软摆动；花头 `resp × 0.52–0.68`、`amp × 1.06–1.24` → 延迟与回弹 |
| 蕨类（林地蕨 + 树干旁蕨） | 柔叶 `bladeKind = 2` | 每片羽状复叶独立相位，叶尖 `aWind` 权重大，叠加高频颤动 |
| 灌木（橡叶 / 阔叶） | 柔叶 `bladeKind = 3` | 每张枝叶卡片独立相位 / 方向；外围幅度大、中心枝干稳定；次级侧摆 ×1.45 |
| 芦苇 / 香蒲 | 柔叶 `bladeKind = 0` | 低频大摆（`freq` 0.66–0.92、`amp` 1.1–1.42），蒲棒独立响应 |
| 树冠 / 针叶 / 藤 / 芭蕉 / 竹 | `envPlantMotion` / `envConiferMotion` | 单波 + 斑块行进 + 主摆 / 次级侧摆 / 叶片细颤；随含阵风分量的全局 `uWindGust` 起伏 |

</details>

### Forest Streaming and LOD

`src/world/streaming.ts` 的 `StreamingSystem` 用唯一一套流式系统管理树木、倒木、岩石、草丛、野花、蕨类、灌木、芦苇、芭蕉、竹子等全部可加载景物：

- **空间划分与懒烘焙**：世界 `[-256, 256]²` 划分为 `64m × 64m` 的 `8×8 = 64` 个 Chunk。各模块启动时只向 Chunk 追加紧凑的实例数组，不创建 GPU 资源；Chunk 首次需要某档 LOD 时才按材质合并为「每材质一个 Mesh」，并一并拷贝 `aWind` / `aGust` / `aFlex` 等顶点属性。
- **调度与预算**：任务按 `score = nearDist + 权重 + 视野加成` 排序，每帧最多构建 3 个任务且受 `buildBudgetMs = 2.4ms` 约束；若上一帧构建超过 6ms，本帧只处理 1 个任务。释放只看距离，已加载且未超出保留距离的 LOD 不会因转动镜头被重建。
- **Impostor 图集**：启动时用真实近景树几何体 + 受光材质渲染 8 个变体（橡 / 枫 / 松 / 杉 × 2）到 1024×768 HalfFloat 图集（4×2 格，每格 256×384），LOD2 烘焙为两张交叉四边形并随风摆动、Bayer 4×4 抖动淡入淡出。
- **平滑过渡**：LOD 切换时旧档 `uFade 1 → 0`、新档 `0 → 1`，交叉淡化 0.32 秒；每个 Chunk 每档的材质克隆通过 `makeFadeVariant` 注入屏幕空间哈希抖动。

距离均为**相机到 Chunk 包围盒的最近水平距离**（米）：

| 档位 | 进入 / 预构建 | 退出保持（迟滞） | 资源释放 | 内容 |
| --- | --- | --- | --- | --- |
| **LOD0** | 进入 ≤ 42；预构建 ≤ 50 且 `viewDot > -0.15` | ≤ 49 | 62m | 完整近景树、枯木 / 树桩 / 倒木、PBR 巨石、全部草丛 / 花 / 蕨 / 灌木 / 芦苇 / 芭蕉 / 竹；投射并接收阴影 |
| **LOD1** | 进入 ≤ 108；预构建 ≤ 116 | ≤ 118 | 140m | 稀疏远景树冠与 `barkFar` 树干、Lambert 巨石、每 3 丛取 1 的稀疏草毯、合并的大植物；无阴影、Layer 2 |
| **LOD2** | 视锥内或前方（`viewDot > 0.15`）且 ≤ 195 预加载；构建上限 270 | — | 285m（背后且 > 140m 提前释放） | Impostor 交叉卡片树 + 合并森林轮廓；无阴影、Layer 2、关闭动态细节 |

统计暴露在 `__forest.streaming.stats` 与 Performance HUD：`chunksVisible / chunksLoaded / chunksTotal`、`lod {lod0, lod1, lod2}`、`lodChunks`、`pendingBuilds`、`buildsTotal`、`disposalsTotal`、`lastBuildMs`、`objectsLoaded`、`verticesLoaded` 等。

### Environmental Audio

`src/audio/audio.ts` 的 `AudioEngine` 是纯程序化 WebAudio（无外部音频文件）：

- **L1 森林底噪**：主风（带通 + 低通随风力开合）、阵风高频层、远处树叶摩擦层、极轻环境底噪。
- **L2 鸟类**：14 个鸟种（鹟 / 云雀 / 雀 / 鸫 / 䴓 / 啄木鸟 / 鹦鹉 / 巨嘴鸟 / 树蛙 / 猫头鹰 / 鹰 / 翠鸟 / 雨燕 / 渡鸦），8 种合成音色，按 7 个生态区域加权选种，随昼夜 / 天气 / 风力调整；每鸟种 4 变体 + 冷却 + 距离低通。
- **L3 昆虫**：蟋蟀（黄昏 / 清晨）、蝉鸣（正午）、林间细昆虫，随昼夜 / 天气 / 区域调节。
- **L4 随机事件**：树枝断裂、落叶沙沙、翅膀拍动、远处动物移动、鸟群齐鸣、蛙鸣；按区域 / 时段 / 风 / 雨加权，带冷却与并发上限。
- **3D 空间音频与遮挡**：WebAudio Listener 约 30Hz 跟随相机；瀑布 3 层 HRTF Panner、河流 10 段 equalpower Panner；约 6.7Hz 用 `heightAt` 对听者 → 声源连线采样 6 点，被地形挡住时平滑驱动低通（16k → ~1.1kHz）与增益（×0.52）。
- **天气与脚步**：雨幕噪声 + 打叶层 + 雨滴 tick 随雨量平滑起落；六类地表脚步（`grass` / `tallgrass` / `wetgrass` / `dirt` / `stone` / `water`）由位移累计驱动步频。

<details>
<summary><strong>Audio API</strong></summary>

```ts
import { AudioEngine, type AudioFrameInfo } from './audio/audio';
const audio = new AudioEngine();
await audio.start();                             // 必须在用户手势（点击「进入森林」）中调用，幂等
audio.setTimeOfDay('dusk');                      // 清晨 / 正午 / 黄昏的鸟鸣、虫鸣与风
audio.update(dt, elapsed, info: AudioFrameInfo); // 主循环每帧调用：env 快照 + 听者位姿 + 速度 / 涉水 / 区域
audio.setMuted(true); audio.toggleMute();        // M 键或右上角喇叭按钮
audio.getState();                                // 各层增益、事件计数、最近鸟种 / 地表、并发数、遮挡系数
audio.dispose();
```

</details>

### Tests and Debug Interface

- **冒烟测试** `scripts/smoke.mjs`（基于 `playwright-core`）：当前 **33/33 项通过**，开发服务器、生产预览与 GitHub Pages 子路径模拟（将 `dist/` 部署到 `/primal-woods/`）均通过。覆盖场景加载与元素数量、启动界面 / 时刻预览 / 移动 / 疾行 / FOV / 时刻切换 / 静音 / 隐藏 HUD / 重置、区域发现与古树碰撞、Streaming Chunk 与三级 LOD、Water Boundary 审计（0 问题）、Water Debug Mode、Performance HUD、Environment Controller、天气平滑切换与雨丝、阵风调度、分层 3D 音频、`aGust` / `aFlex` 独立参数（相位种类 ≥ 30、跨度 > 0.8）、局地阵风包络（渐起 → 峰值 → 衰减）与风力分级，以及零控制台错误 / 零着色器与 WebGL 警告。
- **自动性能测试** `scripts/perf-test.mjs`：9 个场景（开阔草甸、森林密集区、河谷区域、瀑布水潭、原始丛林、快速旋转视角、连续移动加载、小雨河畔、阵风森林），每场景稳定后连续采样 4s，输出 `docs/perf-results.json`。
- **类型检查与构建**：`pnpm build` = `tsc --noEmit && vite build`；当前产物 `dist/assets/index-*.js` 约 921 KB（gzip 约 272 KB）。

<details>
<summary><strong>Debug API (window.__forest)</strong></summary>

```js
__forest.getStats()                      // fps / 帧时间 / CPU 耗时 / calls / triangles / 位置 / 区域 / 分辨率
__forest.getPerfStats()                  // Performance HUD 的完整快照（含 gpuPasses / lodChunks / streaming / memMB）
__forest.setPerfPanel(true)              // 打开性能面板并启用 GPU 计时
__forest.getWaterAudit()                 // { water: {...}, waterfall: {...} } 水体与瀑布审计结果
__forest.setWaterDebug(true)             // Water Debug Mode（等同按 G）
__forest.env                             // EnvironmentController 实例
__forest.getEnv()                        // { weather:{cloudCover,rain,fog,wetness,dim,kind,target,transitioning,auto}, wind:{dirX,dirZ,angle,strength,base,gust,level,sway,localGust}, regionWind, fallsProximity, time }
__forest.setWeather('rain', true)        // 立即 / 平滑切换天气；cycleWeather()、forceGust(0.9)、setWeatherAuto(false)
__forest.setWind(0.2)                    // 临时固定基准风力（0.1 微风 / 0.5 和风 / 0.95 强风；传 null 恢复自动变化）
__forest.forceLocalGust(1.0)             // 在镜头前草地生成一条局地阵风前沿（最多 3 条同时存在）
__forest.audio.getState()                // 分层音频诊断（各层增益 / 事件 / 脚步 / 遮挡 / 并发数）
__forest.weatherFx                       // 雨丝粒子（particleCount = 1400）
__forest.streaming.stats                 // 流式加载统计（chunks / lod / pendingBuilds / buildsTotal / lastBuildMs …）
__forest.pipeline.frameStats             // 当前帧各通道 calls / triangles / CPU ms
__forest.pipeline.gpuProfiler.getStats() // GPU 各通道 ms / ema / 支持与启用状态
__forest.setTime('dusk', true)           // 立即切换时段
__forest.lookAt(x, z, tx, tz, pitch)     // 传送到 (x, z) 并面向 (tx, tz)
__forest.lookAtWithY(x, z, tx, ty, tz)   // 面向带高度的目标点
__forest.setCameraPose(x, y, z, yaw, pitch)
__forest.info                            // 各类实例数量统计
```

</details>

## Performance Engineering

### Test Conditions

- **设备**：Mac（2018 款 13" MacBook Pro 级，**Intel Iris Plus Graphics 645** 核显，无独立显卡）。
- **显示与浏览器**：**1440×900 视口、DPR 1**，Headless Chrome 159（Google Chrome for Testing），ANGLE Metal 后端，`EXT_disjoint_timer_query_webgl2` 可用。
- **方法**：`pnpm perf` → `scripts/perf-test.mjs`，每场景稳定 1.1s 后连续采样 4s 的 `requestAnimationFrame` 帧间隔，记录 FPS、帧时间均值 / p95 / p99、Draw Calls、三角形、CPU Update、GPU 各通道 EMA、Chunk / LOD、粒子与内存估算，同时写入宿主机 1 分钟平均负载。
- **本次最终运行**：`docs/perf-results.json`，时间 `2026-12-27T14:10:01Z`，宿主机负载 5.29 → 5.69；基线为 `docs/perf-baseline.json`（时间 `2026-12-27T04:30:08Z`，优化前 7 场景，同一设备 / 视口 / 脚本，未采集 CPU / GPU 通道耗时）。
- **说明**：宿主机为共享环境，后台任务会使 GPU 时钟 / 调度波动 ±20–30%（重构期间同一份代码在不同时刻曾测得 51–60 FPS）；下表为最终源码的一次完整运行，复测请以本机 `pnpm perf` 实时结果为准。未实测的硬件 / 浏览器不做任何「达到 50 / 60 FPS」的保证。

### Results

9 个测试场景全部达到 **60.0–60.2 FPS**（60Hz 垂直同步上限），p95 帧时间 16.7–16.8ms；CPU Update 0.45–0.77ms，GPU 合计 10.22–13.54ms。基线 7 场景为 12.2–16.7 FPS。

| 场景 | 基线 FPS | 最终 FPS | 帧时间均值 / p95 | CPU Update | GPU 合计 | Draw Calls（基线 → 最终） | 三角形（基线 → 最终） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 开阔草甸 | 12.2 | **60.2** | 16.60 / 16.7 ms | 0.77 ms | 13.24 ms | 532 → 162 | 3.98M → 0.83M |
| 森林密集区 | 12.6 | **60.2** | 16.62 / 16.8 ms | 0.75 ms | 12.53 ms | 470 → 123 | 3.98M → 0.76M |
| 河谷区域 | 15.2 | **60.1** | 16.63 / 16.7 ms | 0.45 ms | 10.60 ms | 359 → 86 | 3.54M → 0.68M |
| 瀑布水潭 | 14.1 | **60.1** | 16.63 / 16.7 ms | 0.59 ms | 10.97 ms | 404 → 112 | 2.52M → 0.50M |
| 原始丛林 | 13.8 | **60.0** | 16.67 / 16.7 ms | 0.54 ms | 13.54 ms | 531 → 104 | 4.41M → 0.80M |
| 快速旋转视角 | 15.3 | **60.2** | 16.62 / 16.8 ms | 0.61 ms | 11.50 ms | 334 → 116 | 3.30M → 0.79M |
| 连续移动加载 | 16.7 | **60.2** | 16.61 / 16.7 ms | 0.69 ms | 11.54 ms | 471 → 164 | 3.37M → 0.64M |
| 小雨河畔（rain=1） | — | **60.2** | 16.60 / 16.7 ms | 0.58 ms | 10.22 ms | — → 86 | — → 0.69M |
| 阵风森林（gust=0.90） | — | **60.2** | 16.61 / 16.7 ms | 0.52 ms | 13.08 ms | — → 123 | — → 0.76M |

- `小雨河畔` 强制 `rain`：雨量 1、湿度 0.95、粒子数 2658（含 1400 雨丝）；`阵风森林` 持续阵风：`windStrength = 1.39`、`windGust = 0.89`、`level = gust`。最终运行期间多条场景恰好有局地阵风前沿经过（`localGust` 0.03–1.10），帧率仍保持 60。
- 上表数据全部取自 `docs/perf-baseline.json` 与 `docs/perf-results.json`；`docs/perf-baseline.json` 的 CPU / GPU 通道字段为 `null`（未采集）。

<details>
<summary><strong>GPU 通道明细与内存 / Chunk 统计（最终运行，EMA ms）</strong></summary>

| 场景 | reflection | opaque | backdrop | effects | final | GPU 合计 | 内存估算 | 可见 / 已加载 Chunk |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 开阔草甸 | — | 11.11 | 0.55 | 0.16 | 1.42 | 13.24 | 271 MB | 41 / 42 |
| 森林密集区 | — | 10.51 | 0.53 | 0.11 | 1.38 | 12.53 | 288 MB | 32 / 34 |
| 河谷区域 | — | 8.52 | 0.52 | 0.65 | 0.91 | 10.60 | 277 MB | 25 / 29 |
| 瀑布水潭 | — | 7.03 | 0.47 | 2.59 | 0.88 | 10.97 | 262 MB | 26 / 27 |
| 原始丛林 | — | 11.30 | 0.53 | 0.82 | 0.90 | 13.54 | 295 MB | 27 / 28 |
| 快速旋转视角 | — | 9.64 | 0.51 | 0.12 | 1.23 | 11.50 | 283 MB | 30 / 32 |
| 连续移动加载 | 1.47 | 7.46 | 0.48 | 1.24 | 0.89 | 11.54 | 298 MB | 38 / 40 |
| 小雨河畔 | — | 7.96 | 0.49 | 0.88 | 0.90 | 10.22 | 285 MB | 25 / 29 |
| 阵风森林 | — | 11.05 | 0.53 | 0.11 | 1.39 | 13.08 | 294 MB | 32 / 34 |

- 反射仅在镜头移动 / 转动时每 2 帧重绘一次（静止时复用已有贴图），多数静止场景末帧的活跃通道不含 `reflection`；`连续移动加载` 含 reflection 1.47ms。
- `effects` 在瀑布水潭为 2.59ms（水潭水面 + 3 层水帘 + 120 水雾 + 240 水花 + 彩虹 + 光柱等），是最重的透明通道。
- 内存估算口径为 JS 堆 + 纹理 + 几何体 + 流式 Chunk 顶点（不含草地 `aGust` / `aFlex` 额外约 34MB 显存）。

</details>

### Optimization Techniques

- **水体边界自动审计** — 用 `findShoreSpan` / 水潭边界表 / 裙边 / `uClipPool` 代替写死的固定宽度与半径；每次启动执行 5 项审计，当前 0 处穿模 / 悬空，问题不会在后续修改中悄悄回归。
- **Chunk Streaming** — 64m Chunk 懒烘焙：启动时只收集实例数组，Chunk 首次需要某档 LOD 时才合并为每材质一个 Mesh；每帧构建预算 2.4ms、最多 3 个任务（上一帧 > 6ms 时限 1 个），静止时 `pendingBuilds = 0`。
- **三级 LOD** — LOD0 / LOD1 / LOD2 + Impostor 图集（4×2 HalfFloat），带迟滞距离与 0.32s 交叉淡化；LOD1 / LOD2 放入 Layer 2，不参与阴影与平面反射；全场景三角形从基线 2.52M–4.41M 降到 0.50M–0.83M。
- **GPU Instancing 与合并烘焙** — 雨丝、水雾、水花、光柱、萤火虫、花粉、蝴蝶、鸟群、落叶与 2220 颗卵石使用实例化缓冲；流式系统把每 Chunk 每材质合并为少数 Mesh，Draw Calls 从基线 334–532 降到 86–164。
- **Shader 动画** — 草 / 树叶的风场位移、水面法线与泡沫、瀑布水帘、雨丝、水花等全部在顶点 / 片元着色器完成，CPU 不逐帧遍历草叶、不修改水体网格；每帧 JS 更新（输入、相机、流式规划、环境场、音频、HUD）仅 0.45–0.77ms。
- **反射分辨率与调度管理** — 反射缓冲 640×360（`?quality=low` 时 448×252），只渲染 Layer 0；仅在靠近水体且水体位于视野前方时启用，镜头移动 / 转动时每 2 帧刷新，静止时复用（150 帧兜底），并限制层与渲染目标尺寸。
- **视锥体剔除与可见性** — 以 Chunk 包围球做 `Frustum.intersectsSphere` 与 `viewDot` 判定：背后 Chunk 不构建 LOD2，前方 / 视锥内 Chunk 获得预加载优先级；资源按距离释放，透视相机视锥外的合并 Mesh 由 Three.js `frustumCulled` 剔除。
- **材质与光照降本（阶段性实测记录）** — 植被 Lambert 化；地形宏观烘焙色图 + 细节采样；天空 CubeMap 烘焙（opaque 天空约 6ms → 1ms）；水体 / 瀑布改用 256² 噪声贴图（瀑布水潭 effects 通道阶段实测约 7.2ms → 2.7ms）；阴影按需刷新（移动 > 4.2m / 切时段 / 12s 兜底）；移除游戏内 HUD 的 `backdrop-filter`（无头环境下曾占 3–4ms/帧，使带 HUD 帧率从 60 降到 52–56 FPS）；自适应像素比（默认上限 1.35，`fpsSmooth < 31` 持续 2 秒时每 2 秒降 0.25，最低 1.0）。
- **Performance HUD** — `F` 键或 `?perf=1`：FPS、帧时间、CPU Update / Render CPU、Draw Calls、Triangles、GPU 总耗时与各通道 EMA、可见 / 已加载 Chunk、LOD 对象与区块数、水体 / 瀑布件 / 粒子数、内存估算、风 / 天气、渲染分辨率与像素比；每 0.25s 刷新，`__forest.getPerfStats()` 返回同口径 JSON。
- **自动化性能测试** — `pnpm perf` 运行 9 个场景并写入 `docs/perf-results.json`（含设备、视口、宿主机负载、每场景完整指标与环境快照）；`docs/perf-baseline.json` 保留优化前基线，便于同机对比。

### Bottlenecks and Untested

- **GPU 余量很小** — opaque 通道 7.0–11.3ms、GPU 合计 10.2–13.5ms，贴近 16.67ms 的 60Hz 帧预算；`阵风森林` / `原始丛林` / `森林密集区` 最敏感。宿主机存在重负载时（开发期间曾出现 `ApplicationsStorageExtension` 占用 90–100% CPU、load 9–13），同一场景可掉到 42–56 FPS；沉浸感 2.0 阶段的一次运行中 `阵风森林` 为 56.0 FPS（p95 33.3ms），草地风场重构后的最终运行为 60.2 FPS。
- **高 DPR / Retina 与更多硬件待测** — 全部实测仅在 1440×900、DPR 1 下完成；默认像素比上限 1.35 在 Retina 屏上渲染像素数约为实测的 1.8 倍，尚未在 2880×1800 或 DPR 1.35 下实测，**待测**。Firefox / Safari、NVIDIA / AMD / Apple Silicon 同样**待测**。
- **单块 Chunk 首次合并耗时** — 最重的 LOD0 Chunk 首次合并仍可能单帧 6–15ms（任务不可拆分，预算只在任务之间检查）；已通过「重任务后每帧最多 1 个 + 2.4ms 预算」限制连续掉帧，但更快移动 / 瞬移时仍可能出现单帧 33ms。
- **瀑布水潭与透明叠加** — effects 通道 2.59ms（水潭水面 + 3 层水帘 + 水雾 + 水花 + 彩虹 + 光柱）；提高分辨率或增加水雾 / 粒子数量时会先成为瓶颈。
- **音频听感未验证** — 无头环境无法「试听」，各层增益与音色参数按经验设定并加了总线压缩器防削波，真机听感需人工确认与微调。
- **加载时间** — 4–8 秒（一次性水体边界扫描、8 变体 Impostor 烘焙、三张天空 CubeMap 烘焙、地形宏观色图与贴图生成），全部在主线程同步完成，期间显示进度条。

## Quick Start

**环境要求**：Node.js ≥ 18（开发使用 Node 24）、pnpm（本地开发与 CI 使用 pnpm 12，lockfile v9）、支持 **WebGL2** 与半浮点渲染目标 / 浮点纹理线性过滤的桌面浏览器。首次加载需 4–8 秒生成世界。

### Local Development

```bash
# 1. 安装依赖
pnpm install

# 2. 启动开发服务器
pnpm dev            # http://localhost:5173

# 3. 生产构建与本地预览
pnpm build          # tsc --noEmit && vite build → dist/
pnpm preview        # http://localhost:4173

# 4. 自动化测试（需要先启动 dev 或 preview 服务器）
pnpm smoke                                              # 冒烟测试 33 项（默认访问 5173）
node scripts/smoke.mjs "http://localhost:4173/?dpr=1"   # 针对生产构建
pnpm perf                                               # 自动性能测试 → docs/perf-results.json
```

> 仓库中的 `pnpm-workspace.yaml` 已声明 `allowBuilds: esbuild: true`，正常情况下 `pnpm install` 不会出现 esbuild 构建脚本被忽略的问题。

### URL Parameters

| 参数 | 说明 |
| --- | --- |
| `?quality=low` | 低画质模式：降低初始像素比上限与反射缓冲尺寸（448×252） |
| `?dpr=1` | 强制指定渲染像素比（截图 / 低配设备） |
| `?perf=1` | 启动后直接打开 Performance HUD，并启用 GPU 计时 |
| `?debug=water` | 启动后直接打开 Water Debug Mode（默认关闭） |
| `?weather=sunny\|cloudy\|fog\|rain` | 启动时立即设为指定天气（默认晴朗，之后由自动调度器平滑演变） |
| `?wind=gust` | 启动时立即触发一次阵风 |

### Deploy to GitHub Pages

- 推送到 `main` 即触发 `.github/workflows/deploy.yml`：`pnpm install --frozen-lockfile` → `pnpm build`（含 `tsc --noEmit`）→ 上传 `dist/` → `actions/deploy-pages`；也可在 Actions 页面手动 **Run workflow**。
- `vite.config.ts` 使用 `base: './'`（相对资源路径），可部署在仓库子路径下；`public/.nojekyll` 关闭 Jekyll 处理。若仓库尚未开启 Pages，工作流中的 `actions/configure-pages`（`enablement: true`）会尝试自动把发布源设为 **GitHub Actions**；如因权限失败，请到 **Settings → Pages → Build and deployment → Source** 手动选择 **GitHub Actions** 后重新运行工作流。
- 当前在线地址：[https://violet-evergarden.github.io/forest/](https://violet-evergarden.github.io/forest/)。本地可把 `dist/` 放到任意静态服务器的子目录下验证相对路径（本项目已验证：将 `dist/` 放到 `/primal-woods/` 子路径后 `node scripts/smoke.mjs` 33/33 通过）。

## Controls

| 按键 / 操作 | 功能 |
| --- | --- |
| `W` `A` `S` `D` / 方向键 | 移动 |
| 鼠标移动 | 环顾四周（点击「进入森林」后锁定指针） |
| `Shift` | 疾行 |
| `Space` | 跳跃 |
| 鼠标滚轮 | 调整视野 FOV（42°–86°，HUD 实时显示） |
| `1` `2` `3` / `T` | 清晨 / 正午 / 黄昏，或循环切换（开始界面与暂停界面同样可点击预览） |
| `M` | 开启 / 静音环境音效（首次进入时自动启动） |
| `H` | 隐藏 / 显示探索界面 |
| `F` | 打开 / 关闭 **Performance HUD**（性能监控面板） |
| `G` | 打开 / 关闭 **Water Debug Mode**（水体网格 / 边界 / 法线 / 地形高度 / 交叉位置 / 瀑布流向） |
| `B` | 切换天气：晴朗 → 多云 → 轻雾 → 小雨（平滑过渡，HUD 顶部胶囊显示） |
| `V` | 召唤一阵强风（阵风横扫草地、树冠、落叶与水面） |
| `P` 或 `/` | 打开 / 关闭探索指南 |
| `R` | 回到初始草甸 |
| `ESC` | 释放鼠标指针并暂停（显示「林间小憩」面板，点击继续探索） |

- 开始界面与暂停面板都是**实时渲染的森林画面**之上的半透明层。
- 在无法锁定指针的环境（如部分嵌入式浏览器）中，可用鼠标按住拖拽环顾四周，键盘依旧可用。
- 移动端未提供虚拟摇杆；本项目面向桌面端键鼠体验。

## Roadmap

> 以下仅列出当前版本尚未完成、未验证或计划继续改进的方向；已完成的功能不在路线图中重复列出。

### Planned Improvements

| 方向 | 当前状态 | 下一步 |
| --- | --- | --- |
| **性能验证覆盖** | 仅在 1440×900 DPR 1、Headless Chrome 159、Intel Iris Plus Graphics 645 上实测 | 补测 Retina / DPR 1.35、Firefox / Safari、NVIDIA / AMD / Apple Silicon；调优自适应分辨率在 30–50 FPS 区间的降档策略（当前仅 `fpsSmooth < 31` 持续 2 秒才降档） |
| **流式烘焙** | 最重 LOD0 Chunk 首次合并可能单帧 6–15ms，任务不可拆分 | 将重 Chunk 的合并拆分到多帧，或迁移到空闲时段 / Worker |
| **音频调校** | 纯程序化 WebAudio，参数按经验设定；无头环境无法试听 | 在真机扬声器 / 耳机上人工试听并微调各层增益与音色 |
| **天气与水体细节** | 雨丝为镜头环绕雨线，地面只有水面雨滴涟漪，无独立地面溅点粒子；水潭边界表与 59 块岩石绕流图在启动时一次性烘焙 | 增加地面雨滴溅点粒子；支持运行时修改地形 / 岩石后的边界表与绕流图重建 |
| **草叶表现** | 8 顶点草毯卡片 + 立体草簇混合，近看仍可见卡片边缘；> 42m 与 LOD1 使用简化单波风场 | 在现有 GPU 预算内评估更细腻的草叶几何与更平滑的远近过渡 |
| **交互与功能范围** | 仅桌面键鼠；无触屏虚拟摇杆、手柄、存档、多人、VR | 不在当前范围内；作为后续候选方向 |
| **可选扩展** | — | 通过 `vegetation/trees.ts` + `impostor.ts` 增加树种；通过 `world/config.ts` 的 `biomeWeights` / `BIOME_INFO` 增加生态区；将天空环境贴图替换为 `.hdr`；调整 `streaming.ts` 顶部 LOD 距离常量 |

### Known Limitations

- 项目**不包含任何外部模型、贴图、HDR 或音频文件**，全部内容在本地程序化生成，离线可运行；极旧的集成显卡或关闭硬件加速的浏览器可能帧率下降或无法启动（可尝试 `?quality=low&dpr=1`）。
- 画面为程序化风格化写实：远景树为 Impostor 卡片 + 雾融合，极近距离观察 LOD2 会看到卡片平面；LOD 过渡期间（0.32s）有轻微抖动溶解。
- 地形为静态高度场；若运行时修改地形需要重新生成水潭边界表，运行时增删岩石需要重新烘焙绕流图。
- 草地「惯性 / 缓慢恢复」为无状态解析近似（恢复区包络 `rear` + 每片草 `recov` 阻尼正弦 + `resp` 相位滞后），并非逐顶点积分模拟；局地阵风最多 3 条同时存在，生成位置在镜头前方 5–13m 附近；乔木 / 针叶不逐顶点采样局地阵风前沿，只读取含阵风分量的全局 `uWindGust`。
- 音频全部为程序化合成，听感未经人工试听确认；小鸟连奏短句使用一次 ≤ 1s 的 `setTimeout`；地面雨滴溅点粒子尚未实现。
- 实测性能数据仅代表 [Test Conditions](#test-conditions) 列出的设备、分辨率、浏览器与宿主机负载组合；其他硬件 / 浏览器请以本机 `pnpm perf` 或 `F` 面板实测为准。
- 头戴显示、手柄、触屏虚拟摇杆、存档与多人联机不在当前范围内。

## About and Credits

**Primal Woods（幽林秘境）** 是一个以 **DeepSeek-V4.1-Flash-1214** 为核心测试模型的 3D 世界构建与工程实现能力探索实验项目，不是商业游戏，也不是官方 Benchmark。场景截图用于展示模型参与开发的最终成果，技术与性能章节用于说明测试覆盖的能力范围与仍需验证的边界。

| | |
| --- | --- |
| **Model** | DeepSeek-V4.1-Flash-1214 · [Hugging Face 官方模型页](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214) |
| **Project** | Primal Woods（幽林秘境）· [GitHub 源码](https://github.com/violet-evergarden/forest) · [Live Demo](https://violet-evergarden.github.io/forest/) |
| **Built with** | Three.js、TypeScript、Vite、WebGL2 / GLSL、WebAudio |

感谢 Three.js、Vite、TypeScript、pnpm 与 Playwright 开源社区，以及所有参与阶段验收与反馈的人。

> **From Code to a Living World.**
>
> 愿你在林间听见风，看见光。
