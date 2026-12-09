/**
 * rail-lab · 轨交与积木车站全场景验收地图（D53–D55）
 *
 * 6 大功能区（A–F）：
 * - A 区：大层序验证（road L2 < metro L-1 < metro L+1 < rail < air）
 * - B 区：地铁分段 spans（-1/0/+1）+ 曲线积木车站（curveRadiusM=420m）+ 站端 Smoothstep 展宽接轨 + 未展开双股分岔道岔
 * - C 区：国铁黑白相间 + 高铁蓝白 + 微观单股道岔（trackAttach L/R）+ 三阶段外框融通
 * - D 区：单线积木站台全家桶（岛式 0/12/0、双侧 5/0/5、一岛一侧 6/6/0、西班牙 5/10/5、叠岛单线 6/0/0）
 * - E 区：高难度换乘全景（沙园站叠岛共享岛 + 双岛四线红蓝硬切 + 南村万博 100% 实色硬切通道与出入口支路）
 * - F 区：航线与轮渡（自定义虚线、名字唯一颜色可复用、零箭头）
 */

import { buildSlotsFromPreset, defaultLanes, defaultStyle, derivePlatformColor } from '../src/l0-model/catalog.js'
import { migrate } from '../src/l0-model/schema.js'
import { computeUnitPorts, projectPointToUnitBorder } from '../src/l1-derive/station-unit.js'

const corner = (x, y, z = 0) => [x, y, z, x, y, x, y]
const smooth = (x, y, dx, dy, z = 0) => [x, y, z, x - dx, y - dy, x + dx, y + dy]
const rectPoly = (x0, y0, x1, y1) => [...corner(x0, y0), ...corner(x1, y0), ...corner(x1, y1), ...corner(x0, y1)]

function makeRoad(id, category, points, extra = {}) {
  return {
    id,
    category,
    points,
    closed: false,
    z: 0,
    style: defaultStyle(category),
    lanes: defaultLanes(category),
    attach: { start: null, end: null },
    styleRanges: [],
    spans: [],
    level: 0,
    structure: 'ground',
    oneway: 'no',
    drivingSide: 'right',
    properties: {},
    visible: true,
    locked: false,
    name: '',
    nameCustom: false,
    ...extra,
  }
}

export const RAIL_LAB_ZONES = [
  { id: 'all', name: '全景总览', x: 1.8, y: 1.15, scale: 360 },
  { id: 'A', name: 'A 大层序交叉', x: 0.6, y: 0.55, scale: 1800 },
  { id: 'B', name: 'B 曲线站与展宽', x: 1.8, y: 0.55, scale: 2000 },
  { id: 'C', name: 'C 国铁与道岔', x: 3.0, y: 0.55, scale: 2400 },
  { id: 'D', name: 'D 积木站型全家桶', x: 0.6, y: 1.75, scale: 2000 },
  { id: 'E', name: 'E 沙园与南村换乘', x: 1.8, y: 1.75, scale: 2200 },
  { id: 'F', name: 'F 航线与轮渡', x: 3.0, y: 1.75, scale: 900 },
]

export function buildRailLab() {
  const transitLines = [
    { id: 'line_1', preset: 'metro', name: '地铁 1 号线', color: '#E53935', platformColor: derivePlatformColor('#E53935', 0.54), width: 4 },
    { id: 'line_2', preset: 'metro', name: '地铁 2 号线', color: '#1E88E5', platformColor: derivePlatformColor('#1E88E5', 0.54), width: 4 },
    { id: 'line_3', preset: 'metro', name: '地铁 3 号线', color: '#00897B', platformColor: derivePlatformColor('#00897B', 0.54), width: 4 },
    { id: 'line_7', preset: 'metro', name: '地铁 7 号线', color: '#558B2F', platformColor: '#A9CA8C', width: 4 },
    { id: 'line_18', preset: 'metro', name: '地铁 18 号线', color: '#283593', platformColor: '#8B97D1', width: 4 },
    { id: 'line_8', preset: 'metro', name: '地铁 8 号线', color: '#00838F', platformColor: '#86C7CE', width: 4 },
    { id: 'line_gf', preset: 'metro', name: '广佛线', color: '#9E9D24', platformColor: '#D2D188', width: 4 },
    { id: 'line_cr1', preset: 'rail', name: '京沪干线', color: '#111111', platformColor: '#C7CDD4', width: 6 },
    { id: 'line_cr2', preset: 'rail', name: '陇海干线', color: '#111111', platformColor: '#C7CDD4', width: 6 },
    { id: 'line_hsr1', preset: 'rail', name: '城际高铁', color: '#1D5FBF', platformColor: '#9FBCE3', width: 6 },
    { id: 'line_air1', preset: 'air', name: '东海航空快线', color: '#2563EB', width: 4, dash: [14, 8] },
    { id: 'line_ferry1', preset: 'air', name: '港湾轮渡 1 线', color: '#0D9488', width: 3.2, dash: [6, 5] },
    { id: 'line_ferry2', preset: 'air', name: '港湾轮渡 2 线', color: '#0D9488', width: 3.2, dash: [6, 5] },
  ]
  const lineById = new Map(transitLines.map((l) => [l.id, l]))

  const regions = [
    { id: 'reg_land', type: 'land', points: rectPoly(0, 0, 3.6, 2.3), name: '试验区陆地' },
    { id: 'reg_water_f', type: 'water', points: rectPoly(2.55, 1.35, 3.45, 2.15), name: '轮渡港湾' },
    { id: 'reg_park_e', type: 'green', points: rectPoly(1.32, 1.32, 2.32, 2.2), name: '换乘枢纽公园' },
  ]

  const roads = [
    makeRoad('road_A_ground', 'trunk', [...corner(0.2, 0.55), ...corner(1.0, 0.55)], { level: 0, name: '中轴地面主干道', nameCustom: true }),
    makeRoad('road_A_bridge', 'expressway', [...corner(0.6, 0.2), ...corner(0.6, 0.9)], { level: 2, structure: 'bridge', name: '二层高架快速路', nameCustom: true }),
    // E 区伴随道路（可测试放站自动吸附道路切线！）
    makeRoad('road_E_hanxi', 'primary', [...corner(1.86, 1.34), ...corner(1.86, 2.16)], { level: 0, name: '汉溪大道', nameCustom: true }),
    makeRoad('road_E_panyu', 'primary', [...corner(1.36, 1.98), ...corner(2.3, 1.98)], { level: 0, name: '番禺大道', nameCustom: true }),
  ]

  // 先建站体积木，再精确读取端口接轨（完美践行 D55.1「先放站体积木，再接线」！）
  const unitB_curve = {
    id: 'unit_B_curve',
    x: 1.82,
    y: 0.48,
    angle: -0.25,
    consist: '6B',
    lengthM: 130,
    curveRadiusM: 420,
    slots: buildSlotsFromPreset('island', { lineId: 'line_3', level: 1 }),
  }
  const portsB = computeUnitPorts(unitB_curve, lineById, 'station_B_curve').linePorts
  const portBStart = portsB.find((p) => p.end === 'start')
  const portBEnd = portsB.find((p) => p.end === 'end')

  const unitE_shayuan = {
    id: 'unit_E_shayuan',
    x: 1.52,
    y: 1.5,
    angle: 0,
    consist: '6B',
    lengthM: 120,
    curveRadiusM: 0,
    slots: buildSlotsFromPreset('stacked-shayuan', { lineId: 'line_8', line2Id: 'line_gf', level: -1 }),
  }
  const portsShayuan = computeUnitPorts(unitE_shayuan, lineById, 'station_E_shayuan').linePorts
  const syL8Start = portsShayuan.find((p) => p.lineId === 'line_8' && p.end === 'start')
  const syL8End = portsShayuan.find((p) => p.lineId === 'line_8' && p.end === 'end')
  const syGfStart = portsShayuan.find((p) => p.lineId === 'line_gf' && p.end === 'start')
  const syGfEnd = portsShayuan.find((p) => p.lineId === 'line_gf' && p.end === 'end')

  const unitE_dual = {
    id: 'unit_E_dual',
    x: 1.52,
    y: 1.76,
    angle: 0,
    consist: '6A',
    lengthM: 140,
    curveRadiusM: 0,
    slots: buildSlotsFromPreset('dual-island-transfer', { lineId: 'line_1', line2Id: 'line_2', level: -1 }),
  }

  // 南村万博式换乘：7 号线南北向贴汉溪大道 + 18 号线东西向贴番禺大道 + 100% 实色硬切通道 + 出入口支路
  const unitE_nc7 = {
    id: 'unit_E_nc7',
    x: 1.86,
    y: 1.56,
    angle: Math.PI / 2,
    consist: '6B',
    lengthM: 120,
    curveRadiusM: 0,
    slots: buildSlotsFromPreset('island', { lineId: 'line_7', level: -1 }),
  }
  const unitE_nc18 = {
    id: 'unit_E_nc18',
    x: 1.98,
    y: 1.98,
    angle: 0,
    consist: '8A',
    lengthM: 160,
    curveRadiusM: 0,
    slots: buildSlotsFromPreset('island', { lineId: 'line_18', level: -2 }),
  }

  const stations = [
    // B 区：曲线高架岛式站（自动展宽接入双线）
    { id: 'station_B_curve', name: '滨河弯道高架站', units: [unitB_curve], passages: [] },
    // D 区：单线积木站台全家桶
    {
      id: 'station_D_island',
      name: '岛式 0/12/0',
      units: [{ id: 'unit_D_island', x: 0.34, y: 1.46, angle: 0, consist: '6B', lengthM: 110, curveRadiusM: 0, slots: buildSlotsFromPreset('island', { lineId: 'line_1', level: -1 }) }],
      passages: [],
    },
    {
      id: 'station_D_side',
      name: '双侧 5/0/5',
      units: [{ id: 'unit_D_side', x: 0.62, y: 1.46, angle: 0, consist: '6B', lengthM: 110, curveRadiusM: 0, slots: buildSlotsFromPreset('side', { lineId: 'line_1', level: -1 }) }],
      passages: [],
    },
    {
      id: 'station_D_is',
      name: '一岛一侧 6/6/0',
      units: [{ id: 'unit_D_is', x: 0.92, y: 1.46, angle: 0, consist: '6B', lengthM: 110, curveRadiusM: 0, slots: buildSlotsFromPreset('island-side', { lineId: 'line_1', level: -1 }) }],
      passages: [],
    },
    {
      id: 'station_D_spanish',
      name: '西班牙 5/10/5',
      units: [{ id: 'unit_D_spanish', x: 0.36, y: 1.82, angle: 0, consist: '6B', lengthM: 120, curveRadiusM: 0, slots: buildSlotsFromPreset('spanish', { lineId: 'line_2', level: -1 }) }],
      passages: [],
    },
    {
      id: 'station_D_stacked',
      name: '叠岛单线 6/0/0',
      units: [{ id: 'unit_D_stacked', x: 0.68, y: 1.82, angle: 0, consist: '6B', lengthM: 120, curveRadiusM: 0, slots: buildSlotsFromPreset('stacked-single', { lineId: 'line_2', level: -1 }) }],
      passages: [],
    },
    {
      id: 'station_D_cr',
      name: '国铁 2台4线',
      units: [{ id: 'unit_D_cr', x: 0.98, y: 1.82, angle: 0, consist: 'cr8', lengthM: 180, curveRadiusM: 0, slots: buildSlotsFromPreset('cr-2p4t', { lineId: 'line_hsr1', level: 0 }) }],
      passages: [],
    },
    // E1 沙园站叠岛同台（中间共享岛硬切双色）
    { id: 'station_E_shayuan', name: '沙园（叠岛同台）', units: [unitE_shayuan], passages: [] },
    // E2 双岛四线同台换乘
    { id: 'station_E_dual', name: '嘉禾望岗（双岛四线）', units: [unitE_dual], passages: [] },
    // E3 南村万博（全部衍生通道从站台外边框吸附出发，记录 attach；移动站台全部随行且零缝隙/零缺角！）
    (() => {
      const b7A = projectPointToUnitBorder(unitE_nc7, lineById, { x: 1.88, y: 1.56 })
      const b7B1 = projectPointToUnitBorder(unitE_nc7, lineById, { x: 1.84, y: 1.52 })
      const b7South = projectPointToUnitBorder(unitE_nc7, lineById, { x: 1.86, y: 1.63 })
      const b18C = projectPointToUnitBorder(unitE_nc18, lineById, { x: 1.92, y: 1.96 })
      const b18F = projectPointToUnitBorder(unitE_nc18, lineById, { x: 2.04, y: 1.96 })
      const b18Xfer = projectPointToUnitBorder(unitE_nc18, lineById, { x: 1.94, y: 1.96 })
      const att = (u, b) => ({ unitId: u.id, edge: b.edge, sM: b.sM, dM: b.dM })
      return {
        id: 'station_E_nancun',
        name: '南村万博',
        units: [unitE_nc7, unitE_nc18],
        passages: [
          {
            id: 'psg_nc_exitA',
            kind: 'exit',
            lineId: 'line_7',
            widthM: 5,
            points: [...corner(b7A.x, b7A.y), ...corner(1.915, b7A.y), ...corner(1.915, 1.62)],
            attach: { start: att(unitE_nc7, b7A), end: null },
          },
          {
            id: 'psg_nc_exitB1',
            kind: 'exit',
            lineId: 'line_7',
            widthM: 5,
            points: [...corner(b7B1.x, b7B1.y), ...corner(1.78, b7B1.y), ...corner(1.78, 1.6)],
            attach: { start: att(unitE_nc7, b7B1), end: null },
          },
          {
            id: 'psg_nc_exitC',
            kind: 'exit',
            lineId: 'line_18',
            widthM: 5,
            points: [...corner(b18C.x, b18C.y), ...corner(b18C.x, 1.89)],
            attach: { start: att(unitE_nc18, b18C), end: null },
          },
          {
            id: 'psg_nc_exitF',
            kind: 'exit',
            lineId: 'line_18',
            widthM: 5,
            points: [...corner(b18F.x, b18F.y), ...corner(b18F.x, 1.9)],
            attach: { start: att(unitE_nc18, b18F), end: null },
          },
          {
            id: 'psg_nc_xfer',
            kind: 'transfer',
            lineId: 'line_7',
            toLineId: 'line_18',
            splitRatio: 0.5,
            widthM: 8,
            points: [...corner(b7South.x, b7South.y), ...corner(b7South.x, 1.84), ...corner(b18Xfer.x, 1.84), ...corner(b18Xfer.x, b18Xfer.y)],
            attach: { start: att(unitE_nc7, b7South), end: att(unitE_nc18, b18Xfer) },
          },
        ],
      }
    })(),
  ]

  const rails = [
    /* ── Zone A：大层序验证 ── */
    { id: 'rail_A_metro_ug', lineId: 'line_1', preset: 'metro', level: -1, tracks: 2, spacing: 4.5, points: [...corner(0.25, 0.35), ...corner(0.6, 0.55), ...corner(0.95, 0.75)] },
    { id: 'rail_A_metro_el', lineId: 'line_2', preset: 'metro', level: 1, tracks: 2, spacing: 4.5, points: [...corner(0.25, 0.75), ...corner(0.6, 0.55), ...corner(0.95, 0.35)] },
    { id: 'rail_A_national', lineId: 'line_cr1', preset: 'rail', level: 0, tracks: 2, spacing: 4.8, points: [...corner(0.25, 0.45), ...corner(0.6, 0.55), ...corner(0.95, 0.65)] },
    { id: 'rail_A_air', lineId: 'line_air1', preset: 'air', level: 0, tracks: 1, points: [...corner(0.22, 0.82), ...corner(0.6, 0.55), ...corner(0.98, 0.28)] },

    /* ── Zone B：接曲线高架站（站端平滑展宽 + spans -1/0/+1 + 未展开双股分岔）── */
    {
      id: 'rail_B_in',
      lineId: 'line_3',
      preset: 'metro',
      level: -1,
      tracks: 2,
      spacing: 4.5,
      spans: [
        { from: 0, to: 0, level: -1, kind: 'tunnel' },
        { from: 1, to: 1, level: 0, kind: 'ground' },
        { from: 2, to: 2, level: 1, kind: 'bridge' },
      ],
      points: [...corner(1.34, 0.76), ...corner(1.48, 0.68), ...corner(1.62, 0.6), ...corner(portBStart.x, portBStart.y)],
      portAttach: { start: null, end: { stationId: 'station_B_curve', unitId: 'unit_B_curve', lineId: 'line_3', end: 'start' } },
    },
    {
      id: 'rail_B_out',
      lineId: 'line_3',
      preset: 'metro',
      level: 1,
      tracks: 2,
      spacing: 4.5,
      points: [...corner(portBEnd.x, portBEnd.y), ...corner(2.04, 0.36), ...corner(2.26, 0.34)],
      portAttach: { start: { stationId: 'station_B_curve', unitId: 'unit_B_curve', lineId: 'line_3', end: 'end' }, end: null },
    },
    // 未展开接中线节点的单线联络线 → 微观自动双股平滑分岔（不悬空！）
    {
      id: 'rail_B_branch',
      lineId: 'line_3',
      preset: 'metro',
      level: 1,
      tracks: 1,
      points: [...corner(2.04, 0.36), ...corner(2.16, 0.54), ...corner(2.26, 0.72)],
    },

    /* ── Zone C：国铁黑白 + 高铁蓝白 + 微观单股道岔（trackAttach R，图 4 修复！）── */
    {
      id: 'rail_C_classic',
      lineId: 'line_cr1',
      preset: 'rail',
      level: 0,
      tracks: 2,
      spacing: 4.8,
      points: [...corner(2.6, 0.38), ...corner(3.0, 0.38), ...corner(3.4, 0.38)],
    },
    // 复刻道路 D12.6：单线精确落到 rail_C_classic 右股（y = 0.38 + 0.0024 = 0.3824）+ trackAttach: R
    {
      id: 'rail_C_turnout_side',
      lineId: 'line_cr2',
      preset: 'rail',
      level: 0,
      tracks: 1,
      points: [...corner(2.96, 0.3824), ...corner(3.16, 0.49), ...corner(3.38, 0.49)],
      trackAttach: { start: { railId: 'rail_C_classic', side: 'R' }, end: null },
    },
    {
      id: 'rail_C_hsr',
      lineId: 'line_hsr1',
      preset: 'rail',
      level: 1,
      tracks: 2,
      spacing: 5.0,
      points: [...corner(2.6, 0.66), ...smooth(3.0, 0.7, 0.12, 0.01), ...corner(3.4, 0.66)],
    },

    /* ── Zone E：沙园站双线进出紧贴平行 S 弯收拢（绝不交汇，对齐图 3！）── */
    {
      id: 'rail_E_sy8_in',
      lineId: 'line_8',
      preset: 'metro',
      level: -1,
      tracks: 2,
      spacing: 4.5,
      points: [...corner(1.32, syL8Start.y), ...corner(syL8Start.x, syL8Start.y)],
      portAttach: { start: null, end: { stationId: 'station_E_shayuan', unitId: 'unit_E_shayuan', lineId: 'line_8', end: 'start' } },
    },
    {
      id: 'rail_E_sy8_out',
      lineId: 'line_8',
      preset: 'metro',
      level: -1,
      tracks: 2,
      spacing: 4.5,
      points: [...corner(syL8End.x, syL8End.y), ...corner(1.74, syL8End.y)],
      portAttach: { start: { stationId: 'station_E_shayuan', unitId: 'unit_E_shayuan', lineId: 'line_8', end: 'end' }, end: null },
    },
    {
      id: 'rail_E_sygf_in',
      lineId: 'line_gf',
      preset: 'metro',
      level: -1,
      tracks: 2,
      spacing: 4.5,
      points: [...corner(1.32, syGfStart.y), ...corner(syGfStart.x, syGfStart.y)],
      portAttach: { start: null, end: { stationId: 'station_E_shayuan', unitId: 'unit_E_shayuan', lineId: 'line_gf', end: 'start' } },
    },
    {
      id: 'rail_E_sygf_out',
      lineId: 'line_gf',
      preset: 'metro',
      level: -1,
      tracks: 2,
      spacing: 4.5,
      points: [...corner(syGfEnd.x, syGfEnd.y), ...corner(1.74, syGfEnd.y)],
      portAttach: { start: { stationId: 'station_E_shayuan', unitId: 'unit_E_shayuan', lineId: 'line_gf', end: 'end' }, end: null },
    },

    /* ── Zone F：航线与轮渡（名字唯一、同色可复用、零箭头）── */
    { id: 'rail_F_flight', lineId: 'line_air1', preset: 'air', level: 1, tracks: 1, points: [...corner(2.6, 1.48), ...smooth(3.0, 1.58, 0.14, 0.04), ...corner(3.42, 1.44)] },
    { id: 'rail_F_ferry1', lineId: 'line_ferry1', preset: 'air', level: 0, tracks: 1, points: [...corner(2.62, 1.82), ...smooth(3.0, 1.9, 0.12, -0.04), ...corner(3.38, 1.8)] },
    { id: 'rail_F_ferry2', lineId: 'line_ferry2', preset: 'air', level: 0, tracks: 1, points: [...corner(2.64, 2.02), ...smooth(3.0, 2.06, 0.1, 0.03), ...corner(3.36, 2.0)] },
  ]

  return migrate({
    version: 9,
    crs: { type: 'local', scale: 1 },
    extent: { width: 3.6, height: 2.3 },
    roads,
    regions,
    transitLines,
    rails,
    stations,
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: 'rail-lab D55 积木车站与轨交试验场', created: 0, modified: 0 },
  })
}
