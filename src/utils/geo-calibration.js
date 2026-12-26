/**
 * 多模型地理配准配置（geoInfoConfig）工具。
 *
 * 结构：
 * {
 *   centralMeridianDeg: 114,
 *   base: { offsetX, offsetY, offsetZ, headingDeg },
 *   models: {
 *     [sourceId]: { dOffsetX, dOffsetY, dOffsetZ, dHeadingDeg }   // 相对 base 的增量
 *       或 { mode: 'absolute', centralMeridianDeg, offsetX, offsetY, offsetZ, headingDeg }
 *   }
 * }
 *
 * 说明：
 * - 没有 models 条目的模型直接继承 base（同源模型完全共用一套参数）；
 * - 中央经线全局唯一，只有 absolute 条目允许自带不同中央经线；
 * - 兼容旧版扁平结构 { centralMeridianDeg, offsetX, offsetY, offsetZ, headingDeg }，
 *   迁移时整体视为 base，models 为空。
 */
import { gaussKrugerForward, gaussKrugerInverse } from './geo-coordinate'

const OFFSET_PRECISION = 3 // 0.001 m
const HEADING_PRECISION = 3 // 0.001°
const EPS_OFFSET = 0.0005
const EPS_HEADING = 0.0005

function round(value, precision) {
    const num = Number(value)
    if (!Number.isFinite(num)) return 0
    const factor = 10 ** precision
    return Math.round(num * factor) / factor
}

function normalizeHeading(deg) {
    return ((Number(deg) || 0) + 540) % 360 - 180
}

/** 参数是否完整（中央经线 + 东/北/高程） */
export function isFiniteGeo(geo) {
    if (!geo) return false
    return ['centralMeridianDeg', 'offsetX', 'offsetY', 'offsetZ'].every(
        (key) => geo[key] !== null && geo[key] !== undefined && geo[key] !== '' && Number.isFinite(Number(geo[key])),
    )
}

/** 把一组绝对配准参数规整为统一结构并做精度收敛 */
export function normalizeGeo(geo, fallbackHeading = 0) {
    if (!isFiniteGeo(geo)) return null
    return {
        centralMeridianDeg: round(geo.centralMeridianDeg, 6),
        offsetX: round(geo.offsetX, OFFSET_PRECISION),
        offsetY: round(geo.offsetY, OFFSET_PRECISION),
        offsetZ: round(geo.offsetZ, OFFSET_PRECISION),
        headingDeg: round(geo.headingDeg ?? fallbackHeading, HEADING_PRECISION),
    }
}

/** 深拷贝配置（纯数据） */
export function cloneGeoConfig(config) {
    return config ? JSON.parse(JSON.stringify(config)) : null
}

/**
 * 把任意形态（旧版扁平 / base+models）的配准配置规整为统一结构。
 * 无法识别时返回 null。
 * @param {Object|null|undefined} raw
 * @returns {{centralMeridianDeg:number, base:Object, models:Object}|null}
 */
export function normalizeGeoConfig(raw) {
    if (!raw || typeof raw !== 'object') return null

    // 兼容宿主直接保存 geo-change 事件负载：{ ..., geoConfig: { base, models } }
    if (!raw.base && raw.geoConfig && typeof raw.geoConfig === 'object') {
        return normalizeGeoConfig(raw.geoConfig)
    }

    // 多模型结构：带 base
    if (raw.base && typeof raw.base === 'object') {
        const cm = Number.isFinite(Number(raw.centralMeridianDeg))
            ? Number(raw.centralMeridianDeg)
            : Number(raw.base.centralMeridianDeg)
        const base = normalizeGeo({ ...raw.base, centralMeridianDeg: cm })
        if (!base) return null

        const models = {}
        for (const [id, entry] of Object.entries(raw.models || {})) {
            if (!entry || typeof entry !== 'object') continue
            if (entry.mode === 'absolute') {
                const abs = normalizeGeo({
                    ...entry,
                    centralMeridianDeg: Number.isFinite(Number(entry.centralMeridianDeg))
                        ? Number(entry.centralMeridianDeg)
                        : base.centralMeridianDeg,
                })
                if (abs) models[id] = { mode: 'absolute', ...abs }
            } else {
                models[id] = {
                    dOffsetX: round(entry.dOffsetX ?? 0, OFFSET_PRECISION),
                    dOffsetY: round(entry.dOffsetY ?? 0, OFFSET_PRECISION),
                    dOffsetZ: round(entry.dOffsetZ ?? 0, OFFSET_PRECISION),
                    dHeadingDeg: round(entry.dHeadingDeg ?? 0, HEADING_PRECISION),
                }
            }
        }

        return {
            centralMeridianDeg: base.centralMeridianDeg,
            base: {
                offsetX: base.offsetX,
                offsetY: base.offsetY,
                offsetZ: base.offsetZ,
                headingDeg: base.headingDeg,
            },
            models,
        }
    }

    // 旧版扁平绝对参数 → base
    const geo = normalizeGeo(raw)
    if (!geo) return null
    return {
        centralMeridianDeg: geo.centralMeridianDeg,
        base: {
            offsetX: geo.offsetX,
            offsetY: geo.offsetY,
            offsetZ: geo.offsetZ,
            headingDeg: geo.headingDeg,
        },
        models: {},
    }
}

/** 判断是否已经是规整过的配置（避免重复深拷贝） */
function isNormalizedConfig(raw) {
    return !!raw
        && typeof raw === 'object'
        && !!raw.base
        && typeof raw.base === 'object'
        && !!raw.models
        && typeof raw.models === 'object'
        && Number.isFinite(Number(raw.centralMeridianDeg))
        && Number.isFinite(Number(raw.base.offsetX))
        && Number.isFinite(Number(raw.base.offsetY))
        && Number.isFinite(Number(raw.base.offsetZ))
}

/**
 * 解析某个模型最终的绝对配准参数。
 * 没有条目（或 sourceId 为空）时继承 base。
 */
export function resolveModelGeo(config, sourceId) {
    const cfg = isNormalizedConfig(config) ? config : normalizeGeoConfig(config)
    if (!cfg) return null

    const entry = sourceId !== null && sourceId !== undefined ? cfg.models[sourceId] : null
    if (entry?.mode === 'absolute') {
        return normalizeGeo(entry)
    }

    if (!entry) {
        return normalizeGeo({ ...cfg.base, centralMeridianDeg: cfg.centralMeridianDeg })
    }

    return normalizeGeo({
        centralMeridianDeg: cfg.centralMeridianDeg,
        offsetX: cfg.base.offsetX + (Number(entry.dOffsetX) || 0),
        offsetY: cfg.base.offsetY + (Number(entry.dOffsetY) || 0),
        offsetZ: cfg.base.offsetZ + (Number(entry.dOffsetZ) || 0),
        headingDeg: normalizeHeading(cfg.base.headingDeg + (Number(entry.dHeadingDeg) || 0)),
    })
}

/**
 * 写入/更新某个模型的配准参数。
 * - 与 base 一致且中央经线相同 → 删除条目（继承基准）；
 * - 中央经线不同 → 存 absolute；
 * - 其余 → 存相对 base 的增量。
 */
export function upsertModelGeo(config, sourceId, absoluteGeo) {
    const cfg = normalizeGeoConfig(config)
    return _upsertNormalized(cfg, sourceId, normalizeGeo(absoluteGeo))
}

/** 在已规整的配置上原地写入模型条目（供内部循环复用，避免重复深拷贝） */
function _upsertNormalized(cfg, sourceId, geo) {
    if (!cfg || sourceId === null || sourceId === undefined || !geo) return cfg

    const cmSame = Math.abs(geo.centralMeridianDeg - cfg.centralMeridianDeg) < 1e-9
    if (!cmSame) {
        cfg.models[sourceId] = { mode: 'absolute', ...geo }
        return cfg
    }

    const dOffsetX = geo.offsetX - cfg.base.offsetX
    const dOffsetY = geo.offsetY - cfg.base.offsetY
    const dOffsetZ = geo.offsetZ - cfg.base.offsetZ
    const dHeadingDeg = normalizeHeading(geo.headingDeg - cfg.base.headingDeg)

    if (
        Math.abs(dOffsetX) < EPS_OFFSET
        && Math.abs(dOffsetY) < EPS_OFFSET
        && Math.abs(dOffsetZ) < EPS_OFFSET
        && Math.abs(dHeadingDeg) < EPS_HEADING
    ) {
        delete cfg.models[sourceId]
        return cfg
    }

    cfg.models[sourceId] = {
        dOffsetX: round(dOffsetX, OFFSET_PRECISION),
        dOffsetY: round(dOffsetY, OFFSET_PRECISION),
        dOffsetZ: round(dOffsetZ, OFFSET_PRECISION),
        dHeadingDeg: round(dHeadingDeg, HEADING_PRECISION),
    }
    return cfg
}

/** 删除某个模型的独立参数（恢复继承基准） */
export function removeModelGeo(config, sourceId) {
    const cfg = normalizeGeoConfig(config)
    if (!cfg || sourceId === null || sourceId === undefined) return cfg
    delete cfg.models[sourceId]
    return cfg
}

/** 把一组绝对参数从旧中央经线重投影到新中央经线（保持实际落点不变） */
function reprojectGeo(geo, fromCM, toCM) {
    if (!isFiniteGeo(geo) || Math.abs(fromCM - toCM) < 1e-9) return geo
    try {
        const { longitude, latitude } = gaussKrugerInverse(geo.offsetX, geo.offsetY, fromCM)
        const { easting, northing } = gaussKrugerForward(longitude, latitude, toCM)
        if (!Number.isFinite(easting) || !Number.isFinite(northing)) return geo
        return normalizeGeo({ ...geo, centralMeridianDeg: toCM, offsetX: easting, offsetY: northing })
    } catch (e) {
        return geo
    }
}

/**
 * 修改全局基准，保留现有模型条目语义：
 * - 增量条目继续相对新基准（即跟随基准整体平移/旋转）；
 * - 独立（absolute）条目保持原有绝对位置；
 * - 若中央经线变更，条目按新经线重投影，保持实际落点不变。
 */
export function setGeoBase(config, absoluteGeo) {
    const geo = normalizeGeo(absoluteGeo)
    if (!geo) return normalizeGeoConfig(config)

    const cfg = normalizeGeoConfig(config) || normalizeGeoConfig(geo)
    if (!cfg) return null

    const prevCM = cfg.centralMeridianDeg
    const cmChanged = Math.abs(geo.centralMeridianDeg - prevCM) > 1e-9

    if (!cmChanged) {
        const headingDelta = normalizeHeading(geo.headingDeg - cfg.base.headingDeg)
        cfg.centralMeridianDeg = geo.centralMeridianDeg
        cfg.base = {
            offsetX: geo.offsetX,
            offsetY: geo.offsetY,
            offsetZ: geo.offsetZ,
            headingDeg: geo.headingDeg,
        }
        // 基准方向角变化视为整组绕基准旋转：增量条目的偏移向量同步旋转，
        // 与拖拽整体旋转的视觉结果保持一致；独立（absolute）条目不受影响。
        if (Math.abs(headingDelta) > EPS_HEADING) {
            const rad = (headingDelta * Math.PI) / 180
            const cos = Math.cos(rad)
            const sin = Math.sin(rad)
            for (const entry of Object.values(cfg.models)) {
                if (!entry || entry.mode === 'absolute') continue
                const dE = Number(entry.dOffsetX) || 0
                const dN = Number(entry.dOffsetY) || 0
                entry.dOffsetX = round(dE * cos - dN * sin, OFFSET_PRECISION)
                entry.dOffsetY = round(dE * sin + dN * cos, OFFSET_PRECISION)
            }
        }
        return cfg
    }

    // 中央经线变化：先解析每个条目的绝对参数，再按新经线重投影后重新写入
    const resolved = {}
    for (const id of Object.keys(cfg.models)) {
        resolved[id] = resolveModelGeo(cfg, id)
    }
    cfg.centralMeridianDeg = geo.centralMeridianDeg
    cfg.base = {
        offsetX: geo.offsetX,
        offsetY: geo.offsetY,
        offsetZ: geo.offsetZ,
        headingDeg: geo.headingDeg,
    }
    cfg.models = {}
    for (const [id, abs] of Object.entries(resolved)) {
        if (!abs) continue
        _upsertNormalized(cfg, id, reprojectGeo(abs, prevCM, geo.centralMeridianDeg))
    }
    return cfg
}

/**
 * 以某个模型的参数作为新的全局基准，同时保持其他模型的实际落点不变。
 * 目标模型与 base 相同，因此不生成条目（继承基准）。
 *
 * @param {Object} config - 当前配置
 * @param {string} sourceId - 目标模型来源 ID
 * @param {Object} absoluteGeo - 目标模型的绝对参数（作为新基准）
 * @param {string[]} [allSourceIds] - 场景中全部模型的 sourceId；
 *   继承基准的模型（无条目）也会按“原基准位置”换算成相对新基准的增量，
 *   避免切换基准后一起跳到新基准上。
 */
export function rebaseToModel(config, sourceId, absoluteGeo, allSourceIds = []) {
    const geo = normalizeGeo(absoluteGeo)
    if (!geo) return normalizeGeoConfig(config)

    const cfg = normalizeGeoConfig(config) || normalizeGeoConfig(geo)
    if (!cfg) return null

    const prevCM = cfg.centralMeridianDeg
    const cmChanged = Math.abs(geo.centralMeridianDeg - prevCM) > 1e-9

    // 记录除目标模型外所有模型（含继承基准的模型）当前的绝对参数
    const others = {}
    const ids = new Set([...Object.keys(cfg.models), ...(allSourceIds || [])])
    for (const id of ids) {
        if (id === sourceId) continue
        others[id] = resolveModelGeo(cfg, id)
    }

    cfg.centralMeridianDeg = geo.centralMeridianDeg
    cfg.base = {
        offsetX: geo.offsetX,
        offsetY: geo.offsetY,
        offsetZ: geo.offsetZ,
        headingDeg: geo.headingDeg,
    }
    cfg.models = {}

    for (const [id, abs] of Object.entries(others)) {
        if (!abs) continue
        const target = cmChanged ? reprojectGeo(abs, prevCM, geo.centralMeridianDeg) : abs
        _upsertNormalized(cfg, id, target)
    }
    return cfg
}
