/**
 * 渲染性能档位
 *
 * 部署侧只在 biz-config.js 配置一个 renderLevel（high / medium / low），
 * 其余参数全部由本文件的预设表决定，避免配置项过多导致部署出错。
 *
 * 档位只调整「画质与资源预算」，不关闭任何功能：
 * 3D 标签、双透视、拾取、描边等均照常工作。
 *
 * low 档通过降低 pixelRatio 实现「地形与模型变糊」，直接减少首屏需要渲染的像素量；
 * high 档用 1.5 倍超采样提升清晰度（受显卡绘图缓冲上限约束）。
 * CSS2D 标签按 CSS 尺寸定位，不受 pixelRatio 影响，不会因此错位。
 */

import sceneConfig from '../config/scene-config'

const MB = 1024 * 1024

/** 3d-tiles-renderer 默认的瓦片缓存上限（0.4GB） */
const DEFAULT_TILE_BUDGET_BYTES = 400 * MB

/**
 * 设备内存（GB）。
 * 仅 Chromium 支持，且必须在安全上下文（HTTPS 或 localhost）下才暴露；
 * 通过 http:// 内网 IP 访问时固定为 undefined，值会被量化且上限为 8。
 */
export function getDeviceMemoryGB() {
    const v = typeof navigator !== 'undefined' ? navigator.deviceMemory : null
    return typeof v === 'number' && v > 0 ? v : null
}

/** 按设备内存推导的瓦片缓存预算；未知设备保持库默认值 */
function autoTileBudgetBytes() {
    const gb = getDeviceMemoryGB()
    if (gb == null) return DEFAULT_TILE_BUDGET_BYTES
    if (gb <= 2) return 192 * MB
    if (gb <= 4) return 256 * MB
    return DEFAULT_TILE_BUDGET_BYTES
}

/** 预设表：未配置或配置非法时使用 medium（与既有线上行为一致） */
const PRESETS = {
    high: {
        antialias: true,
        // 1.5 倍超采样：在 1x 屏上也能明显更锐利（上限由显卡绘图缓冲尺寸收敛）
        pixelRatio: 1.5,
        shadows: true,
        shadowMapSize: 4096,
        bloom: true,
        anisotropy: 16,
        // 3D Tiles 屏幕空间误差：越小越精细、加载瓦片越多（库默认 16）
        tileErrorTarget: 8,
        tileBudgetBytes: 768 * MB,
    },
    medium: {
        antialias: true,
        pixelRatio: 1,
        shadows: true,
        shadowMapSize: 4096,
        bloom: true,
        anisotropy: 8,
        // 3D 库默认值，保持既有加载行为
        tileErrorTarget: 16,
        // null 表示按设备内存自动推导（见 autoTileBudgetBytes）
        tileBudgetBytes: null,
    },
    low: {
        antialias: false,
        // 0.6 倍分辨率渲染再放大：地形/模型明显变糊，像素量约为 1x 的 36%
        pixelRatio: 0.6,
        shadows: false,
        shadowMapSize: 1024,
        bloom: false,
        anisotropy: 1,
        // 放大屏幕空间误差，显著减少首屏瓦片数量、加快可见
        tileErrorTarget: 32,
        tileBudgetBytes: 256 * MB,
    },
}

/** 读取并归一化部署侧配置的档位（独立项目读取 src/config/scene-config.js） */
export function getRenderLevel() {
    const raw = sceneConfig?.renderLevel
    const level = String(raw || '').trim().toLowerCase()
    return PRESETS[level] ? level : 'medium'
}

/** 获取当前档位的完整预设（含 level 字段） */
export function getRenderPreset() {
    const level = getRenderLevel()
    return { level, ...PRESETS[level] }
}

/**
 * 计算最终瓦片缓存预算。
 * 低配设备即使被误配成 high，也不会突破设备内存推导出的安全线。
 * @param {{level: string, tileBudgetBytes: number|null}} preset
 * @returns {number} 字节
 */
export function resolveTileBudgetBytes(preset) {
    const auto = autoTileBudgetBytes()
    if (preset.tileBudgetBytes == null) return auto
    const gb = getDeviceMemoryGB()
    // low 档或明确识别为低内存（≤4GB）的设备：不得高于自动推导值
    if (preset.level === 'low' || (gb != null && gb <= 4)) {
        return Math.min(preset.tileBudgetBytes, auto)
    }
    // 高内存设备，或浏览器未上报内存时：按档位值放宽（显式 high 不再被未知值压回 400MB）
    return Math.max(preset.tileBudgetBytes, auto)
}
