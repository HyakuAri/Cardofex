/**
 * neo · 契约层（波次 0 冻结；只写 JSDoc，无运行时代码）
 *
 * 本文件是全工程**唯一的跨层数据契约**。任何模块都不得在别处定义跨层数据结构，
 * 也不得私自扩展字段；要改契约先改这里，并在 `docs/changes/` 留报告。
 *
 * ── 单位与坐标 ────────────────────────────────────────────────
 * - 世界坐标单位是 **km**（1 世界单位 = 1 km），精度 1e-6 km = 1 mm。
 * - 世界 y 轴**向下**（与屏幕同向），因此 View 变换里不需要翻转 y。
 * - 屏幕坐标单位是 **CSS px**（不是设备像素）；`View.dpr` 负责乘到 canvas 上。
 * - 变换公式：`screen = (world - base) * scale + offset`，见 {@link View}。
 * - 100% 缩放 = 1000 px/km（`BASE_SCALE`），见第 4 章与附录 B。
 *
 * ── 节点数组（stride 7，第 4.6 节）────────────────────────────
 * ```
 * points = [x1,y1,z1,ix1,iy1,ox1,oy1,  x2,y2,z2,ix2,iy2,ox2,oy2, ...]
 * ```
 * | 字段 | 含义 |
 * |---|---|
 * | `x, y` | 坐标（km） |
 * | `z` | 节点级高度（km）；**段级 Z = 段起点节点的 z**，负值有效 |
 * | `ix, iy` | 入向手柄 = 上一段三次贝塞尔的第 2 控制点 |
 * | `ox, oy` | 出向手柄 = 下一段三次贝塞尔的第 1 控制点 |
 * 手柄 == 自身坐标 表示该侧为直线；两侧都是自身坐标 → 该段用 `L`，否则用 `C`。
 *
 * ── 版本 ──────────────────────────────────────────────────────
 * | version | 内容 | 说明 |
 * |---|---|---|
 * | 1 | 旧工程存档 | `preset/width/fill/stroke` 平铺、`nodeStyles`、stride 3/5 |
 * | 2 | neo 第一版 | `category` + `style{}` + `styleRanges[]` + `nameCustom` |
 * | 3 | neo 断面版（已废弃） | v2 + `profile` + `spans`；`profile` 已被决策 D12 删除 |
 * | 4 | neo 车道版 | `lanes{count, divided, separator}` + `attach`；见决策 D12 |
 * | 5 | neo 路口版 | v4 + `junctions[]`（连接 provenance，D14 / D20） |
 * | 6 | neo 插入点版 | v5 + `pins[]`（`X` 实体化的单点 provenance，D22） |
 * | 7 | neo 地块版（E-5 / D35） | v6 + 地块只认 `type`（删 `preset/z/typeIndex/closed/stroke`）；**v≤6 不再兼容** |
 * | 8 | neo 区划版（D52） | v7 + `Region.type = 'custom'`（独立填充透明度、描边、虚线） |
 * | 9 | neo 轨交版（当前，D53 / D54） | v8 + `Rail.{level,spans,tracks,spacing}` + 顶层 `stations[]`（锚节点停靠点 + 换乘通道） |
 *
 * `migrate()` 接受 v7–v9（自动无损迁移到 v9；v≤6 直接报错）。
 *
 * ── 分层（只准往下 import）────────────────────────────────────
 * ```
 * l6-ui → l5-store → l5-commands
 *   ↓        ↓           ↓
 * l4-tools → l4-hit    l2-scene
 *   ↓                    ↓
 * l3-backend ←───────────┘
 *   ↓
 * l1-* → l0-*（l0-geom 是叶子：零 import，可被任何 l0 子域依赖）
 * ```
 * 每个模块只通过 `Project` / `View` / `Scene` / `DrawItem` / `Command` 与外界通信。
 * `src/debug.js` 是零依赖的基础设施叶子，任何层可 import。
 */

/* ============================================================
 * Project —— 存档格式（唯一落盘真值）
 * ============================================================ */

/**
 * 地图存档根对象。
 * @typedef {Object} Project
 * @property {number} version               当前为 9，见文件头版本表
 * @property {Crs} crs
 * @property {Extent} extent                地图范围（km）
 * @property {Road[]} roads
 * @property {Region[]} regions
 * @property {TransitLine[]} transitLines   唯一逻辑线路表（D55.2：metro 颜色+名字唯一；rail/air 名字唯一）
 * @property {Rail[]} rails
 * @property {Station[]} stations           轨交车站（D55：积木站体 units + 伪道路通道 passages + 共享站名）
 * @property {Junction[]} junctions         拓扑连接的 provenance（D14 / D20）；视觉交叉**不落盘**
 * @property {Pin[]} pins                   `X` 实体化出来的单个插入点（D22）；不是连接，不参与渲染/命中
 * @property {Poi[]} pois
 * @property {TextNote[]} texts             纯净文字注记（独立实体，不是标签）
 * @property {Style[]} styles               用户自定义样式（内置预设样式不存盘）
 * @property {Basemap[]} basemaps
 * @property {PoiIcon[]} poiIcons           用户导入的 POI 图标（SVG 源码）
 * @property {ProjectMeta} meta
 */

/**
 * 坐标参考：本地平面坐标，不做投影。
 * @typedef {Object} Crs
 * @property {'local'} type
 * @property {number} scale                 每 1 世界单位 = X km（默认 1）
 */

/**
 * 地图范围（km）。用于"适合画布"与网格尺度；数据可越界。
 * @typedef {Object} Extent
 * @property {number} width
 * @property {number} height
 */

/**
 * @typedef {Object} ProjectMeta
 * @property {string} name
 * @property {number} created               epoch ms；由 store 在保存时写入（schema 不造默认时间）
 * @property {number} modified
 */

/**
 * 道路。
 *
 * 一条路 = **中线 + 车道数 + 单车道宽 + 隔离带**（决策 D12）。
 * `style.width` 是**单车道宽**（含两侧呼吸宽度），总宽是派生量、不存盘：
 * `total = count × width + (divided ? separator : 0)`。
 * @typedef {Object} Road
 * @property {string} id
 * @property {number[]} points              stride 7 节点数组（见文件头）
 * @property {boolean} closed
 * @property {number} z                     道路级 Z（节点 z 优先；v1 迁移用）
 * @property {string} category              道路类别（快速路/主路/次级/支路…，目录见 l0-model/catalog）
 * @property {{width:number, step:number, fill:string, stroke:string}} style
 *                                          `width` = **第一条车道**宽（含呼吸）、`step` = 每多一条车道增加的宽度，
 *                                          都是参考 px @20% 缩放（决策 D12 · 12.2）
 * @property {Lanes} lanes                  车道数与隔离带（决策 D12）
 * @property {RoadAttach} attach            接头：端点是否落在别的某条车行道上（缺省两端 null）
 * @property {StyleRange[]} styleRanges     区间样式覆盖（取代旧的 nodeStyles）
 * @property {Span[]} spans                 结构区段（桥/隧/地面 + level）
 * @property {number} level                 平面层次（任意整数：0 地面，>0 高架层，<0 地下层）
 * @property {'ground'|'bridge'|'tunnel'} structure
 * @property {'no'|'yes'|'-1'} oneway       单向行驶。**分离路忽略此字段**（方向由 drivingSide 决定，见 D12 · 12.4）
 * @property {'right'|'left'} drivingSide
 * @property {Object} properties            自由扩展字段（不参与渲染）
 * @property {boolean} visible
 * @property {boolean} locked
 * @property {string} name
 * @property {boolean} nameCustom           用户是否编辑过名称（决定是否显示路名）
 */

/**
 * 区间样式覆盖。**段**指 `i -> i+1` 这一段；闭合路的最后一段是 `n-1 -> 0`。
 * `from`/`to` 都是**段起点节点下标**，闭区间。
 * `style.lanes` 是**部分覆盖**（只写要改的字段，其余继承道路级），用于沿路改变车道数 / 隔离带（D12 · 12.10）。
 * @typedef {Object} StyleRange
 * @property {number} from
 * @property {number} to
 * @property {{category?:string, fill?:string, stroke?:string, width?:number, step?:number, oneway?:'no'|'yes'|'-1', lanes?:Partial<Lanes>}} style
 */

/**
 * 结构区段（第 6.5 节）。`from`/`to` 是节点下标，闭区间。
 * @typedef {Object} Span
 * @property {number} from
 * @property {number} to
 * @property {'bridge'|'tunnel'|'ground'} kind
 * @property {-1|0|1} level
 */

/**
 * 区域（面）。Z 是**类型级共享值**，不可逐块调；
 * 洞与块对齐：`holes[0]` 属于 `points`，`holes[i]` 属于 `pieces[i-1]`（第 6.4 节，洞是一等环）。
 *
 * **v8 / D52 修订（2026-12-07，用户批准）**：新增第 4 类 `custom`（自定义区划，`z = -0.5`，
 * 始终高于 `land / green / water`、低于道路 `0`），支持独立填充透明度 `fillOpacity`、描边 `stroke`、
 * 描边宽度 `strokeWidth`（CSS px）与虚线 `dash`；`land / green / water` 仍保持无描边。
 * @typedef {Object} Region
 * @property {string} id
 * @property {'land'|'green'|'water'|'custom'} type 唯一权威：`z`、缺省样式与同层次序由它推
 * @property {number} [z]                   类型级 Z（land -3 < green -2 < water -1 < custom -0.5 < 道路 0）；**运行期派生**，不落盘
 * @property {number[]} points              主块，stride 7
 * @property {number[][]} pieces            副块（多块区域），每项 stride 7
 * @property {number[][][]} holes           洞环，与 `[points, ...pieces]` 对齐
 * @property {string} fill                  地块填充色（`custom` 可为 `'none'`）；缺省由 type 给，可被用户覆盖
 * @property {number} [fillOpacity]         仅 `custom`：填充独立透明度 0..1（默认 0.22）
 * @property {string} [stroke]              仅 `custom`：描边颜色或 `'none'`
 * @property {number} [strokeWidth]         仅 `custom`：描边宽度（CSS px，0..24）
 * @property {number[]|null} [dash]         仅 `custom`：虚线样式（如 `[8, 4]`），`null` 为实线
 * @property {number} opacity
 * @property {boolean} visible
 * @property {boolean} locked
 * @property {string} name
 */

/**
 * 逻辑线路表条目（v9 / D55.2）：
 * - `metro`：`id`、`name`、`color` 各自唯一（同色即同一条地铁线）；
 * - `rail` / `air`：`id`、`name` 唯一（颜色可复用）。
 * @typedef {Object} TransitLine
 * @property {string} id
 * @property {'metro'|'rail'|'air'} preset
 * @property {string} name
 * @property {string} color                 主色（metro 填充色 / rail 交替主色 / air 虚线色）
 * @property {string} [platformColor]       100% 不透明站台/通道柔和实色（缺省自动由 color 派生）
 * @property {number} [width]               宏观参考宽度（CSS px @20%）
 * @property {number[]|null} [dash]         仅 air：虚线段长 `[长, 距]`
 */

/**
 * 铁路 / 地铁 / 航线（v9 / D53–D55）。
 * 大层序固定 `air > rail > metro > 全部道路`，类内各自支持独立整数 `level` 与 `spans`。
 * @typedef {Object} Rail
 * @property {string} id
 * @property {string|null} [lineId]         指向 Project.transitLines[].id（D55.2 唯一逻辑线路）
 * @property {number[]} points              stride 7
 * @property {boolean} closed
 * @property {number} z                     逐条微调 Z；节点 z 与它同步
 * @property {number} level                 类内独立整数层（metro <0 地下不描边、>=0 地面/高架描边）
 * @property {Span[]} spans                 段级 level 覆盖（from/to 闭区间，同线可局部地下/高架）
 * @property {'rail'|'metro'|'air'} preset
 * @property {1|2} tracks                   1 = 单线，2 = 双线（air 恒 1）
 * @property {number} spacing               双线中心距（真实世界米，默认 4.5 m；高缩放线性展开）
 * @property {{start:RailPortAttach|null, end:RailPortAttach|null}} [portAttach] 站体积木端点接入（微观自动平滑展宽对准槽位）
 * @property {{start:RailTrackAttach|null, end:RailTrackAttach|null}} [trackAttach] 微观单轨侧边道岔附着（复用 D12.6 语义）
 * @property {{width:number, fill:string, stroke:string, dash:number[]|null}} style
 * @property {boolean} visible
 * @property {boolean} locked
 * @property {string} name
 */

/**
 * @typedef {Object} RailPortAttach
 * @property {string} stationId
 * @property {string} unitId
 * @property {string} lineId
 * @property {'start'|'end'} end            接入站体的起点端或终点端
 * @property {number} [slotIndex]           单线接入指定轨道槽位下标（可选）
 */

/**
 * @typedef {Object} RailTrackAttach
 * @property {string} railId                被接入的双线轨道 id
 * @property {'L'|'R'} side                 左股或右股
 */

/**
 * 轨交车站（v9 / D55）：聚合 1 个或多个积木站体 `units[]` + 伪道路通道 `passages[]`（出入口+换乘）+ 共享站名。
 * @typedef {Object} Station
 * @property {string} id
 * @property {string} name
 * @property {StationUnit[]} units          积木式站体组合体（默认含面+轨）
 * @property {StationPassage[]} passages    出入口通道与换乘通道（伪道路中线，可独立拖选修改）
 * @property {boolean} visible
 * @property {boolean} locked
 */

/**
 * 积木式站体（面 + 轨刚体组合，支持直线与同心弧线）。
 * @typedef {Object} StationUnit
 * @property {string} id
 * @property {'station'|'depot'} [kind]     'station' 客运站体（默认）| 'depot' 停车场（梯形、无内部轨线、仅窄端 2 点引出）
 * @property {number} x                     中心世界坐标（km）
 * @property {number} y
 * @property {number} angle                 主切线方向角（弧度）
 * @property {number} lengthM               站台长度（真实世界米）
 * @property {string} consist               编组预设 id（4B/6B/8B/6A/8A/cr8/cr16/custom）
 * @property {number} curveRadiusM          曲线半径（m；0 = 直线，正左弯/负右弯，同心圆弧）
 * @property {StationSlot[]} slots          一维断面槽位数组（platform 两侧只能是 track；叠岛最多 1 对同台换乘）
 */

/**
 * @typedef {Object} StationSlot
 * @property {'track'|'platform'} type
 * @property {number} [widthM]              仅 platform：站台宽度（m，>0）
 * @property {string} [lineId]              仅 track：所属逻辑线路 id
 * @property {'metro'|'rail'} [preset]      仅 track：回落类别
 * @property {number} [level]               仅 track（非叠岛）：层高整数
 * @property {boolean} [stacked]            仅 track：是否上下叠放（占 1 列）
 * @property {[number, number]} [levels]    仅 stacked=true：[上层, 下层]
 * @property {string} [consist]             仅 track（可选）：该轨独立编组预设 id（不同编组同台时相交取最大）
 * @property {number} [lengthM]             仅 track（可选）：该轨独立有效长度（m，缺省继承 StationUnit.lengthM）
 * @property {boolean} [passing]            仅 track（可选）：是否为越行线（同色非越行线最多 2 条；越行线仅按住 Alt 单线识别）
 */

/**
 * 伪道路通道（出入口通道与换乘通道统一模型，保留独立 stride 7 中线可拖改）。
 * @typedef {Object} StationPassage
 * @property {string} id
 * @property {string} [name]                出入口编号/名称（仅单端吸附的自由末端显示，双端连接时永不显示）
 * @property {'exit'|'transfer'} kind
 * @property {string} lineId                主归属线路 id（前段纯实色）
 * @property {string|null} [toLineId]       仅跨线换乘：后段线路 id（异色时按 splitRatio 硬切）
 * @property {number} [splitRatio]          0..1 硬切位置比例（默认 0.5）
 * @property {number} widthM                通道宽度（真实世界米，默认出入口 5 m / 换乘 8 m）
 * @property {number[]} points              stride 7 中心线（随时可单独点选修改节点）
 */

/**
 * POI 标记（D56：独立点 / 街区自动填充 / 手绘范围块 + 图标/文字双独立开关）。
 * `x,y` 是**图标尖端锚点**（水滴尖 = 点击点）；`area` 渲染在地块之上、道路之下，绝不混入 `regions`。
 * @typedef {Object} Poi
 * @property {string} id
 * @property {number} x
 * @property {number} y
 * @property {string} icon                  内置图标 id 或 `custom:<poiIconId>`
 * @property {string} label                 显示文本（空串 = 未命名，不显示文字）
 * @property {boolean} labelCustom          用户是否编辑过标签
 * @property {string} color                 图标与文字主色（缺省取图标组色）
 * @property {boolean} [showIcon]           是否显示大头针图标（默认 true）
 * @property {boolean} [showLabel]          是否显示文字标签（默认 true；label 为空时永不显示）
 * @property {boolean} fixed                不随缩放变化（≥5% 恒定、永不隐藏）
 * @property {{points:number[], pieces?:number[][], holes?:number[][][], fill?:string, opacity?:number}|null} [area] 可选范围块
 * @property {boolean} visible
 * @property {boolean} locked
 */

/**
 * 纯净文字注记（行政区划名等）。与路名/面名自动标注无关：这是用户画的独立实体。
 * @typedef {Object} TextNote
 * @property {string} id
 * @property {number} x
 * @property {number} y
 * @property {string} text
 * @property {number} size                  屏幕字号（CSS px）
 * @property {number} [letterSpacing]       字间距（CSS px，横向拉宽，默认 0）
 * @property {number} [strokeWidth]         描边宽度（CSS px，默认 3）
 * @property {string} color
 * @property {string} stroke                白描边色（paint-order 先 stroke 后 fill）
 * @property {number} rotation              度
 * @property {'left'|'center'|'right'} align
 * @property {boolean} visible
 * @property {boolean} locked
 */

/**
 * 用户自定义道路样式（第 6.9 节）。内置预设样式不存盘，见 l0-model/catalog。
 * @typedef {Object} Style
 * @property {string} id
 * @property {string} name
 * @property {string} category              样式对应的道路类别
 * @property {number} width
 * @property {string} fill
 * @property {string} stroke
 * @property {boolean} builtin
 */

/**
 * 底图（第 11 步语义：原图不压缩，src = 原始 dataURL）。
 * @typedef {Object} Basemap
 * @property {string} id
 * @property {string} src
 * @property {string} originalName
 * @property {number} x                     左上角世界坐标
 * @property {number} y
 * @property {number} worldWidth            km；纵横比由原图保持
 * @property {number} worldHeight
 * @property {number} rotation              度，绕图片中心
 * @property {boolean} visible
 * @property {number} opacity
 */

/**
 * 用户导入的 POI 图标。
 * @typedef {Object} PoiIcon
 * @property {string} id
 * @property {string} name
 * @property {string} svg                   SVG 源码字符串
 */

/* ============================================================
 * Lanes / Attach —— 车道模型（决策 D12）
 * ============================================================ */

/**
 * 车道数与隔离带。**三个参数正交**，不能互相推：
 * - `count` 回答"总共有几条车道"；
 * - `divided` 回答"中间有没有隔离带（有没有两条独立车行道）"；
 * - `oneway`（在 {@link Road} 上）回答"是不是单向通行"。
 *
 * 所以 `count=2, divided=false, oneway='no'` 是**双向单车道不分隔**（最常见的城市支路），
 * `count=2, divided=false, oneway='yes'` 是**单行道 2 车道**——几何完全一样，区别只在箭头。
 *
 * 派生量（**不存盘**，`l1-profile/section` 算）：
 * ```
 * divided=false:  total = count × width
 * divided=true :  lanesL = ceil(count/2), lanesR = floor(count/2)
 *                 cwL = lanesL × width, cwR = lanesR × width
 *                 total = cwL + cwR + separator
 *                 δ = (cwR − cwL) / 2      // 整条带的中心相对中线的偏移
 * ```
 * @typedef {Object} Lanes
 * @property {number} count                总车道数（≥1）。`divided=true` 时会被钳到 ≥2
 * @property {boolean} divided             是否双向分离（两条车行道 + 隔离带）
 * @property {number} separator            隔离带宽度（参考 px @20% 缩放，默认 0）。`divided=false` 时忽略
 */

/**
 * 接头（D12 · 12.6）。端点坐标与对方节点**完全相同（真共享节点）**；
 * 横向偏移量 `d = separator/2 + 车行道宽/2` **不存盘**，渲染时算。
 *
 * `side` 指**被接入那条路**的车行道（按其自身 `points` 走向的左右）。
 * `road` 必须存：一个节点常被 3–4 条路共用，光看坐标判断不出接的是哪条。
 * 引用的路被删除后**不算错**，按"无 attach"（不偏移）处理。
 * @typedef {Object} RoadAttach
 * @property {AttachEnd|null} start
 * @property {AttachEnd|null} end
 */

/**
 * @typedef {Object} AttachEnd
 * @property {string} road                 被接入的道路 id
 * @property {'L'|'R'} side                该路的左 / 右车行道
 */

/* ============================================================
 * Junction —— 拓扑连接的 provenance（决策 D14 / D20）
 * ============================================================ */

/**
 * 一个拓扑连接（T 口 / 并入 / 显式 connect）。**视觉交叉不产生记录**（D14）。
 *
 * 数据真相：共享节点仍是 N 个坐标相同的节点；本记录只说"谁和谁在这里连、谁插的点"，
 * 用于删除成员时**解散并把目标路的两段合并回去**（E-7 heal，D14.2-3）。
 *
 * 不变量：
 * - `members[].node` 是各成员路**当前**的节点下标；成员节点坐标相同（1e-6）且 `level` 相同；
 * - `inserted[]` 只记"由吸附插出来的"节点：`t` 是原段上的 de Casteljau 参数（heal 反算原曲线用）；
 * - 引用的路被删掉后**不算错**：命令层在删除时先解散（E-7 实现 heal，E-4 只负责写记录）。
 * @typedef {Object} Junction
 * @property {string} id                   `junction_1`（id 规则同道路，`ids.js` 统一发号）
 * @property {-1|0|1} level                同 level 才成立（D15：路口面只做同层）
 * @property {Array<{road:string, node:number}>} members   成员路在路口的节点
 * @property {Array<{road:string, node:number, t:number}>} inserted  吸附插入的节点（t ∈ [0,1]）
 */

/* ============================================================
 * Pin —— 单点实体化的 provenance（决策 D22 / 存档 v6）
 * ============================================================ */

/**
 * `X` 在**一条路**上插出来的那个节点（不在任何 junction 里时）。
 *
 * 它不是连接：`Z` 靠 `t` 反算原段并精确还原（D22），渲染 / 命中 / E-7 heal 都忽略它。
 * 同点出现第二条真实节点时 pin **升级**成 junction；junction 降到 1 个成员时**降级**成 pin。
 * 不变量：结构编辑（插/删/拆分/合并/反转）要像 junction 一样同步 `node` 下标。
 * @typedef {Object} Pin
 * @property {string} road                 道路 id
 * @property {number} node                 该路上的节点下标
 * @property {number} t                    插入时的段内 de Casteljau 参数（0..1），`Z` 反算原段用
 */

/* ============================================================
 * View / Scene / DrawItem —— 渲染输入（第 4.2 / 4.3 节）
 * ============================================================ */

/**
 * 视图变换：`screen = (world - base) * scale + offset`。
 * `base` 是渲染基准点：平移时只改 offset；大坐标高缩放下用 rebase 把中间值拉回小量级
 * （数学见 `_已废弃/src/core/Camera.js`，接口不变，别重写）。
 * @typedef {Object} View
 * @property {number} scale                 px per km（100% = 1000）
 * @property {number} baseX                 渲染基准点（世界坐标）
 * @property {number} baseY
 * @property {number} offsetX               base 在屏幕上的位置（CSS px）
 * @property {number} offsetY
 * @property {number} width                 视口宽（CSS px）
 * @property {number} height
 * @property {number} dpr                   设备像素比
 */

/**
 * 一次渲染的完整输入。三条强制保证：
 * 1. 纯函数产物（同输入必得同输出，可哈希）
 * 2. 只含可见项（视口外含 1.7× 边距外**不进入** items）
 * 3. 已排序（后端按数组顺序画，**不得重排、不得裁剪、不得解析样式**）
 * @typedef {Object} Scene
 * @property {View} view
 * @property {number} zoom                  = view.scale / 1000
 * @property {number} lodLevel              0..4
 * @property {string} key                   内容哈希（缓存键）
 * @property {DrawItem[]} items             已排序、已裁剪、样式已解析
 * @property {DrawItem[]} decorations       叠加层（选择框/手柄/草稿），画在 items 之上
 * @property {SceneImage[]} images          本帧用到的位图（底图、自定义图标）
 */

/**
 * @typedef {Object} SceneImage
 * @property {string} id
 * @property {string} src
 * @property {number[]} transform           图像像素空间 -> 世界坐标 的仿射矩阵 `[a,b,c,d,e,f]`
 */

/**
 * 一个绘制单元。`key` 是稳定的身份串，形如
 * `casing:road_5:0` / `surface:road_5:forward` / `area:region_2:0` / `label:road_5` / `icon:poi_3`。
 * @typedef {Object} DrawItem
 * @property {string} key
 * @property {'casing'|'surface'|'area'|'text'|'icon'|'image'} kind
 * @property {number[]} z                   排序键分量（字典序升序绘制）；后端只读不比较，items 已排好
 * @property {DrawItemGeometry} geometry
 * @property {DrawItemStyle} style
 * @property {string} [text]                仅 kind='text'：要绘制的字符串
 * @property {string} [imageId]             仅 kind='icon'/'image'：引用 Scene.images 里的 id
 * @property {number[]} [transform]         世界坐标仿射矩阵 `[a,b,c,d,e,f]`；
 *                                          **仅 text + point / icon** 取旋转分量 `atan2(b, a)`
 *                                          （位置/字号另算）；text + polyline 忽略它
 */

/**
 * 绘制几何。
 * `points` 一律 stride 7：`polyline` 忽略手柄；`bezier` 用手柄生成 C 曲线；
 * `polygon` 闭合填充；`point` 只取前两个数（icon/text 的锚点）。
 *
 * **决策 D13**：`kind='text'` 允许 `type='polyline'` —— 语义是「从路径起点逐字排字，
 * 每个字沿局部切线旋转」（`l1-layout/road-label` 产出，`canvas.js` 的 textPath 分支消费）。
 * 字距按 `measureText` 累加、整段居中于路径；路径由标签模块裁成「正好一个标签长」。
 * @typedef {Object} DrawItemGeometry
 * @property {'polyline'|'polygon'|'bezier'|'point'} type
 * @property {number[]} points
 * @property {boolean} closed
 * @property {number[][]} [subpaths]        附加子环（洞 / 多块）。与 points 一起按 evenodd 填充。
 *                                          第 4.3 节只写了单环，而第 4.1 节的 Region 有 holes/pieces，
 *                                          故在冻结时补上这一个可选字段（见 docs/changes 报告）。
 */

/**
 * 已解析的样式。所有像素语义字段都是 **CSS px**，后端负责按 `View.scale` 折算成世界单位。
 * @typedef {Object} DrawItemStyle
 * @property {string} fill                  CSS 颜色；'none' = 不填充
 * @property {string} stroke                CSS 颜色；'none' = 不描边
 * @property {number} width                 CSS px；kind='text' 时是白描边宽度
 * @property {number[]|null} dash           CSS px 段长；null = 实线
 * @property {number} opacity               0..1
 * @property {number} [fillOpacity]         0..1；仅 area 填充时与 opacity 相乘（不影响描边透明度）
 * @property {'butt'|'round'|'square'} lineCap
 * @property {'round'|'miter'|'bevel'} lineJoin
 * @property {number} fontSize              CSS px（仅 text）
 * @property {string} fontFamily            仅 text
 * @property {'left'|'center'|'right'} [textAlign]  仅 text，缺省 'center'
 */

/* ============================================================
 * Command / Tool —— 交互层与数据层的唯一通道（第 4.4 / 4.5 节）
 * ============================================================ */

/**
 * 命令：**纯函数**，接收旧 Project，返回新 Project（不做 in-place 修改）。
 * 工具不得直接改 project，必须 dispatch 命令（第 1.3 节禁止 4）。
 * @typedef {Object} Command
 * @property {string} id
 * @property {string} label
 * @property {(project: Project) => Project} apply
 */

/**
 * @typedef {Object} Tool
 * @property {string} id
 * @property {(ctx: ToolCtx) => void} activate
 * @property {(ctx: ToolCtx) => void} deactivate
 * @property {(ctx: ToolCtx, pt: WorldPoint, ev: PointerEvent) => void} [onPointerDown]
 * @property {(ctx: ToolCtx, pt: WorldPoint, ev: PointerEvent) => void} [onPointerMove]
 * @property {(ctx: ToolCtx, pt: WorldPoint, ev: PointerEvent) => void} [onPointerUp]
 * @property {(ctx: ToolCtx, ev: KeyboardEvent) => void} [onKeyDown]
 * @property {(ctx: ToolCtx) => DrawItem[]} [overlay]
 */

/**
 * @typedef {Object} ToolCtx
 * @property {Project} project              只读
 * @property {View} view                    只读
 * @property {Selection} selection
 * @property {(cmd: Command) => void} dispatch
 * @property {() => void} requestRedraw
 */

/**
 * 选择状态。`ids` 是要素级选中，`nodes` 是节点级选中（`"road_5#3"` 形式）。
 * @typedef {Object} Selection
 * @property {string[]} ids
 * @property {Set<string>} nodes
 */

/**
 * 世界坐标点（km）。
 * @typedef {Object} WorldPoint
 * @property {number} x
 * @property {number} y
 */

export {}
