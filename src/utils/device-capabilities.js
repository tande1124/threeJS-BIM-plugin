/**
 * 设备能力与内存预算
 *
 * 取代原先「按显卡型号分 low/medium/high/ultra 四档」的方案。原因：
 * 实测（GTX 1650 + 3D Tiles 场景）显示 GPU 端 `gl.finish` 平均仅 0.01ms，
 * 渲染稳定 60FPS，真正的瓶颈在主线程与瓦片流式加载，而非 GPU 算力；
 * 按显卡型号做静态分档既测不准，也会让高端机无谓降质。
 *
 * 这里只做两件事：
 * 1. 读取设备真实的内存/并发能力，推导一个**瓦片缓存内存预算**（字节）；
 * 2. 暴露可覆盖入口，便于现场按机型调参。
 *
 * 与 WebGL 绘图缓冲溢出保护（utils/webgl-dpi-patch.js）互补：
 * 那个管「单帧像素量」，这个管「常驻瓦片内存」。
 */

const MB = 1024 * 1024;

/** 库（3d-tiles-renderer LRUCache）默认的瓦片缓存上限：0.4GB */
const LIBRARY_DEFAULT_BUDGET_BYTES = 400 * MB;

/** 手写覆盖值（字节）；null 表示按设备能力自动推导 */
let overrideBudgetBytes = null;

/** 检测结果缓存（同页多实例共享，只探测一次） */
let cachedCaps = null;

/**
 * 读取设备内存（GB）。
 * 仅 Chromium 系支持 navigator.deviceMemory，且会被量化到 0.25/0.5/1/2/4/8。
 * @returns {number|null}
 */
function readDeviceMemoryGB() {
    if (typeof navigator === 'undefined') return null;
    const v = navigator.deviceMemory;
    return typeof v === 'number' && v > 0 ? v : null;
}

/**
 * 按设备内存推导瓦片缓存预算。
 *
 * 取值依据：瓦片缓存属于「可丢弃的常驻内存」，占用设备物理内存的 1/16 左右比较安全，
 * 同时不高于库默认值太多（避免弱机被瓦片缓存挤爆内存），也不低于 192MB
 * （否则大量瓦片反复卸载-重载，反而拖慢加载）。
 *
 * @param {number|null} deviceMemoryGB
 * @returns {number} 字节
 */
export function deriveTileMemoryBudgetBytes(deviceMemoryGB) {
    if (deviceMemoryGB == null) {
        // 未知（Firefox/Safari 等）：保持库默认行为，不做激进调整
        return LIBRARY_DEFAULT_BUDGET_BYTES;
    }
    if (deviceMemoryGB <= 2) return 192 * MB;
    if (deviceMemoryGB <= 4) return 256 * MB;
    if (deviceMemoryGB <= 8) return LIBRARY_DEFAULT_BUDGET_BYTES;
    return 640 * MB;
}

/**
 * 获取设备能力快照（带缓存）。
 * @returns {{
 *   deviceMemoryGB: number|null,
 *   cpuCores: number|null,
 *   tileMemoryBudgetBytes: number,
 *   budgetSource: 'override'|'auto'|'default'
 * }}
 */
export function getDeviceCapabilities() {
    if (cachedCaps) return cachedCaps;

    const deviceMemoryGB = readDeviceMemoryGB();
    const cpuCores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? navigator.hardwareConcurrency
        : null;

    let tileMemoryBudgetBytes;
    let budgetSource;
    if (overrideBudgetBytes != null) {
        tileMemoryBudgetBytes = overrideBudgetBytes;
        budgetSource = 'override';
    } else {
        tileMemoryBudgetBytes = deriveTileMemoryBudgetBytes(deviceMemoryGB);
        budgetSource = deviceMemoryGB == null ? 'default' : 'auto';
    }

    cachedCaps = { deviceMemoryGB, cpuCores, tileMemoryBudgetBytes, budgetSource };

    console.info(
        `[BimViewer] 瓦片缓存上限 ${(tileMemoryBudgetBytes / MB).toFixed(0)}MB` +
        `（设备内存 ${deviceMemoryGB ?? '未知'}GB，CPU ${cpuCores ?? '未知'} 核，来源 ${budgetSource}）`
    );

    return cachedCaps;
}

/**
 * 手动覆盖瓦片缓存预算（必须在首次 getDeviceCapabilities 之前调用才生效，
 * 或调用后清理缓存）。传 null 恢复自动推导。
 * @param {number|null} megabytes
 */
export function setTileMemoryBudgetOverride(megabytes) {
    if (megabytes == null) {
        overrideBudgetBytes = null;
    } else if (Number.isFinite(megabytes) && megabytes > 0) {
        overrideBudgetBytes = Math.round(megabytes * MB);
    }
    cachedCaps = null;
}

/** 清空缓存（一般仅测试使用） */
export function resetDeviceCapabilitiesCache() {
    cachedCaps = null;
}
