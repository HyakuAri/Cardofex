#!/usr/bin/env node
/**
 * rail-lab · 轨交与积木车站全场景自动化断言 + CLI（D53–D55）
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createView } from '../src/l0-geom/view.js'
import { validateStationSlots } from '../src/l0-model/catalog.js'
import { PROJECT_VERSION, migrate, projectStats } from '../src/l0-model/schema.js'
import { createRailModePicker, isRailMicro } from '../src/l1-derive/rail.js'
import { buildScene } from '../src/l2-scene/build.js'
import { GROUP, compareZ, transitLayer } from '../src/l2-scene/sort.js'
import { movePassageNode, updateRail, updateStationUnit, upsertTransitLine } from '../src/l5-commands/rail.js'
import { buildRailLab } from './rail-lab-zones.mjs'

export { buildRailLab } from './rail-lab-zones.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = join(HERE, '..', 'tests', 'fixtures', 'generated')

function makeLabView(scale) {
  const width = Math.max(1200, Math.ceil(4 * scale))
  const height = Math.max(800, Math.ceil(3 * scale))
  return createView({ scale, baseX: 1.8, baseY: 1.15, offsetX: width / 2, offsetY: height / 2, width, height })
}

export function checkRailLab(project) {
  const results = []
  const add = (zone, name, ok, detail) => results.push({ zone, name, ok: !!ok, detail })

  // 0. Schema v9 & 唯一性规则（D55.2）
  const stats = projectStats(project)
  add('Schema', 'v9 版本与逻辑线路/站体/通道统计齐全', project.version === PROJECT_VERSION && PROJECT_VERSION === 9 && stats.transitLines >= 10 && stats.stationUnits >= 10 && stats.stationPassages >= 5, `v${project.version}, lines=${stats.transitLines}, units=${stats.stationUnits}, passages=${stats.stationPassages}`)

  const dupMetroColor = upsertTransitLine(project, { preset: 'metro', name: '撞色地铁', color: '#E53935' })
  const dupRailColor = upsertTransitLine(project, { preset: 'rail', name: '京广干线', color: '#111111' })
  add('D55.2', '线路唯一性：metro 颜色唯一（撞色拦截），rail 允许同色不同名', dupMetroColor.transitLines.length === project.transitLines.length && dupRailColor.transitLines.length === project.transitLines.length + 1, `metroSame=${dupMetroColor.transitLines.length === project.transitLines.length}, railAdded=${dupRailColor.transitLines.length - project.transitLines.length}`)

  // 1. 积木断面语法校验（D55.3）
  const badAdjacentPlat = validateStationSlots([{ type: 'track', lineId: 'line_1' }, { type: 'platform', widthM: 6 }, { type: 'platform', widthM: 6 }, { type: 'track', lineId: 'line_1' }])
  const bad3Stacked = validateStationSlots([
    { type: 'track', lineId: 'line_1', stacked: true },
    { type: 'platform', widthM: 8 },
    { type: 'track', lineId: 'line_2', stacked: true },
    { type: 'track', lineId: 'line_3', stacked: true },
  ])
  add('D55.3', '槽位校验：拦截相邻站台与叠岛超 2 线特例', !badAdjacentPlat.valid && !bad3Stacked.valid, `adjPlatErr=${badAdjacentPlat.errors.length}, stacked3Err=${bad3Stacked.errors.length}`)

  // 2. 宏/微观 150% 切换与滞回
  const picker = createRailModePicker()
  const okHyst = !picker.pick(makeLabView(1000)) && !picker.pick(makeLabView(1550)) && picker.pick(makeLabView(1700)) && picker.pick(makeLabView(1400)) && !picker.pick(makeLabView(1300))
  add('LOD', '150% 阈值 + ±10% 滞回防抖 + 强制开关', okHyst && !isRailMicro(makeLabView(3000), { railMode: 'macro' }) && isRailMicro(makeLabView(500), { railMode: 'micro' }), 'hyst=ok')

  const macroScene = buildScene(project, makeLabView(800))
  const microScene200 = buildScene(project, makeLabView(2000))
  const microScene400 = buildScene(project, makeLabView(4000))

  // 3. Zone A：大层序（道路名称 < metro/站体 < rail < air < 站名）
  const zOf = (scene, prefix) => scene.items.find((it) => it.key.startsWith(prefix))?.z
  const zRoad = zOf(macroScene, 'surface:road_A_bridge:')
  const zRoadLabel = macroScene.items.find((it) => it.group === 'road-labels')?.z
  const zUg = zOf(macroScene, 'surface:rail_A_metro_ug:')
  const zEl = zOf(macroScene, 'surface:rail_A_metro_el:')
  const zRail = zOf(macroScene, 'surface:rail_A_national:')
  const zAir = zOf(macroScene, 'surface:rail_A_air:')
  const zStationLabel = macroScene.items.find((it) => it.group === 'station-labels')?.z
  add('A', '大层序严格递增：road(L2) < 路名 < metro(L-1) < metro(L+1) < rail < air < 站名', !!(zRoad && zRoadLabel && zUg && zEl && zRail && zAir && zStationLabel && compareZ(zRoad, zRoadLabel) < 0 && compareZ(zRoadLabel, zUg) < 0 && compareZ(zUg, zEl) < 0 && compareZ(zEl, zRail) < 0 && compareZ(zRail, zAir) < 0 && compareZ(zAir, zStationLabel) < 0), `L=${[zRoad?.[0], zRoadLabel?.[0], zUg?.[0], zEl?.[0], zRail?.[0], zAir?.[0], zStationLabel?.[0]].join('<')}`)

  const ugCasings = macroScene.items.filter((it) => it.key.startsWith('casing:rail_A_metro_ug:'))
  const elCasings = macroScene.items.filter((it) => it.key.startsWith('casing:rail_A_metro_el:'))
  add('A', '地铁地下段(level<0)不描边，高架段(level>=0)描边', ugCasings.length === 0 && elCasings.length >= 1, `ug=${ugCasings.length}, el=${elCasings.length}`)

  // 4. Zone B：曲线站多边形采样 + 站端展宽 + 未展开双股分岔
  const curvePlat = microScene200.items.find((it) => it.key === 'area:station_B_curve:u:unit_B_curve:p1')
  const curveNodes = (curvePlat?.geometry?.points?.length ?? 0) / 7
  const bBranchMicro = microScene200.items.filter((it) => it.key.startsWith('surface:rail_B_branch:'))
  add('B', '曲线车站沿同心圆弧平滑采样，且未展开单线道岔微观双股引出', curveNodes >= 16 && bBranchMicro.length === 2, `curvePlatNodes=${curveNodes}, dualForkTracks=${bBranchMicro.length}`)

  // 5. Zone C：同层国铁三阶段外框融通 + 微观单股 trackAttach
  const railCore = microScene200.items.find((it) => it.key.includes('rail_C_classic') && it.key.endsWith(':w'))
  const railDash = microScene200.items.find((it) => it.key.includes('rail_C_classic') && it.key.endsWith(':d'))
  const railCasing = microScene200.items.find((it) => it.key.includes('rail_C_classic') && it.key.endsWith(':c'))
  const turnoutSideMicro = microScene200.items.filter((it) => it.key.startsWith('surface:rail_C_turnout_side:') && it.key.endsWith(':d'))
  add('C', '国铁三阶段排序 casing < railCore < dash + 单股道岔微观直贴 R 轨', railCasing?.z[1] === GROUP.casing && railCore?.z[1] === GROUP.railCore && railDash?.z[1] === GROUP.surface && turnoutSideMicro.length === 1, `groups=${railCasing?.z[1]}<${railCore?.z[1]}<${railDash?.z[1]}, sideTracks=${turnoutSideMicro.length}`)

  const w200 = microScene200.items.find((it) => it.key.startsWith('surface:rail_A_metro_ug:'))?.style.width ?? 0
  const w400 = microScene400.items.find((it) => it.key.startsWith('surface:rail_A_metro_ug:'))?.style.width ?? 0
  add('C', '微观轨宽按真实世界米线性缩放（400% = 2× 200%）', w200 > 0 && Math.abs(w400 / w200 - 2) < 0.05, `w200=${w200.toFixed(2)}px, w400=${w400.toFixed(2)}px`)

  // 6. Zone D：100% 不透明无描边纯实色站台 + 三宽模型
  const allStationAreas = microScene200.items.filter((it) => it.group === 'stations' && it.kind === 'area')
  const allOpaqueBorderless = allStationAreas.length >= 12 && allStationAreas.every((it) => it.style.opacity === 1 && it.style.stroke === 'none')
  const spanishPlats = microScene200.items.filter((it) => it.key.startsWith('area:station_D_spanish:'))
  const islandSidePlats = microScene200.items.filter((it) => it.key.startsWith('area:station_D_is:'))
  add('D', '微观站台全部 100% 实色无描边；西班牙 3 块 / 一岛一侧 2 块', allOpaqueBorderless && spanishPlats.length === 3 && islandSidePlats.length === 2, `areas=${allStationAreas.length}, spanish=${spanishPlats.length}, is=${islandSidePlats.length}`)

  // 7. Zone E：沙园站叠岛紧贴平行双轨（不交汇）+ 中间共享岛硬切 + 南村万博 90° 硬切零缺角 + 移站通道随行
  const shayuanHalves = microScene200.items.filter((it) => it.key.startsWith('area:station_E_shayuan:u:unit_E_shayuan:p1:'))
  const shayuanColors = new Set(shayuanHalves.map((x) => x.style.fill))
  const shayuanTracks = microScene200.items.filter((it) => it.key.startsWith('surface:station_E_shayuan:u:unit_E_shayuan:t'))
  const syTrack0Y = shayuanTracks[0]?.geometry?.points?.[1] ?? 0
  const syTrack1Y = shayuanTracks[1]?.geometry?.points?.[1] ?? 0
  add('E', '沙园叠岛同台：中间共享岛硬切两色 + 每侧保留 2 条紧贴平行独立轨（绝不交汇）', shayuanHalves.length === 2 && shayuanColors.size === 2 && shayuanTracks.length === 4 && Math.abs(syTrack1Y - syTrack0Y) > 0.0015, `halves=${shayuanHalves.length}, tracks=${shayuanTracks.length}, pairGapM=${(Math.abs(syTrack1Y - syTrack0Y) * 1000).toFixed(2)}m`)

  const ncXferParts = microScene200.items.filter((it) => it.key.startsWith('surface:station_E_nancun:psg:psg_nc_xfer:'))
  const ncMidLabels = macroScene.items.filter((it) => it.key.startsWith('label:station_E_nancun:'))
  const ncCapsules = macroScene.items.filter((it) => it.key.includes('station_E_nancun:cap:'))
  const farScene = buildScene(project, makeLabView(40)) // 4% 低缩放合并换乘环 + 仍显示站名
  const tinyScene = buildScene(project, makeLabView(10)) // 1% 极小总览隐藏站名
  const ncFarLabels = farScene.items.filter((it) => it.key.startsWith('label:station_E_nancun:'))
  const ncTinyLabels = tinyScene.items.filter((it) => it.key.startsWith('label:station_E_nancun:'))
  const ncPassagesOpaque = microScene200.items.filter((it) => it.key.includes('station_E_nancun:psg:')).every((it) => it.style.opacity === 1 && it.style.lineCap === 'butt')
  add('E', '南村万博：取消胶囊；中缩放分站重名→低缩放合并单名→极小隐藏，且通道 100% 实色硬切', ncCapsules.length === 0 && ncMidLabels.length === 2 && ncFarLabels.length === 1 && ncTinyLabels.length === 0 && ncXferParts.length === 2 && ncPassagesOpaque, `caps=${ncCapsules.length}, midLbl=${ncMidLabels.length}, farLbl=${ncFarLabels.length}, tinyLbl=${ncTinyLabels.length}`)

  // 禁止选中后修改单/双线（防端口与道岔错乱）
  const lockedTracksP = updateRail(project, 'rail_A_metro_ug', { tracks: 1, level: -3 })
  const lockedRail = lockedTracksP.rails.find((r) => r.id === 'rail_A_metro_ug')
  add('E', '已建轨道禁止互切单/双线（仅允许改任意整数层高）', lockedRail.tracks === 2 && lockedRail.level === -3, `tracks=${lockedRail.tracks}, level=${lockedRail.level}`)

  // 独立拖动通道中线节点 + 移动站体同步随行出入口与换乘通道
  const movedP = movePassageNode(project, 'station_E_nancun', 'psg_nc_exitA', 2, { x: 1.93, y: 1.64 })
  const movedNode = movedP.stations.find((s) => s.id === 'station_E_nancun').passages.find((p) => p.id === 'psg_nc_exitA').points
  const movedUnitP = updateStationUnit(project, 'station_E_nancun', 'unit_E_nc7', { x: 1.9, y: 1.56 })
  const exitAfterMove = movedUnitP.stations.find((s) => s.id === 'station_E_nancun').passages.find((p) => p.id === 'psg_nc_exitA').points
  const exitBefore = project.stations.find((s) => s.id === 'station_E_nancun').passages.find((p) => p.id === 'psg_nc_exitA').points
  const xferAfterMove = movedUnitP.stations.find((s) => s.id === 'station_E_nancun').passages.find((p) => p.id === 'psg_nc_xfer').points
  add('E', '伪道路通道可独立拖中线 + 移动站体时出入口整条随行、换乘通道端点紧跟边框', Math.abs(movedNode[14] - 1.93) < 1e-6 && Math.abs((exitAfterMove[0] - exitBefore[0]) - 0.04) < 1e-5 && Math.abs((exitAfterMove[14] - exitBefore[14]) - 0.04) < 1e-5 && Math.abs(xferAfterMove[0] - 1.9) < 1e-5, `exitDx=${(exitAfterMove[0] - exitBefore[0]).toFixed(3)}, xferStartX=${xferAfterMove[0].toFixed(3)}`)

  // 8. Zone F：航线与轮渡
  const ferryLabels = macroScene.items.filter((it) => it.key.startsWith('label:rail_F_'))
  const airArrows = microScene200.items.filter((it) => it.key.includes('arrow') && it.key.includes('rail_F_'))
  add('F', '航线/轮渡同色不同名共存 + 名称标注 + 零箭头', ferryLabels.length === 3 && airArrows.length === 0, `labels=${ferryLabels.length}, arrows=${airArrows.length}`)

  add('Sort', 'transitLayer 大层序单调隔离', transitLayer('metro', 50) < transitLayer('rail', -50) && transitLayer('rail', 50) < transitLayer('air', -50), 'ok')

  const failed = results.filter((r) => !r.ok).length
  return { results, failed }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const noWrite = process.argv.includes('--no-write')
  const project = buildRailLab()
  if (!noWrite) {
    mkdirSync(OUT_DIR, { recursive: true })
    writeFileSync(join(OUT_DIR, 'rail-lab.json'), JSON.stringify(project, null, 2))
  }
  const { results, failed } = checkRailLab(project)
  console.log('\n── rail-lab D55 积木车站与轨交试验场断言 ────────────────────────')
  for (const r of results) {
    console.log(`[${r.ok ? 'PASS' : 'FAIL'}] [${r.zone}] ${r.name}  (${r.detail})`)
  }
  console.log(`\n总计：${results.length - failed} PASS / ${failed} FAIL`)
  if (failed > 0) process.exit(1)
}
