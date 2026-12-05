/**
 * 安全像素比计算工具（重写版）
 *
 * 修复内容：
 * 1. 旧版在模块加载时直接重写 window.devicePixelRatio 的 getter（封顶 1.25），影响整个
 *    宿主页面——宿主内任何读 DPR 的其他组件（地图/图表/其他 canvas）都会变糊，且几乎无法
 *    排查。新版不再修改任何 window 属性，只导出纯计算函数，由 viewer 在创建 renderer
 *    时主动调用，影响范围收敛到 BIM 视口自身。
 * 2. 旧版的 resize 监听 + dpr-changed 自定义事件没有任何消费者，监听器也永不移除，
 *    已一并移除。
 * 3. DPR 上限由写死的 1.25 改为可配置（默认 2，与 three 常规做法一致），并在视口尺寸
 *    靠近 WebGL 绘图缓冲上限时按比例下调。
 *
 * 使用方法（在 BimViewerController 创建 renderer 前后）：
 * ```javascript
 * import { getSafePixelRatio } from './utils/webgl-dpi-patch.js';
 * renderer.setPixelRatio(getSafePixelRatio(containerEl));
 * ```
 */

// WebGL 能力检测结果缓存（只探测一次，探测后立即释放上下文）
let webglLimitsCache;

/**
 * 获取 WebGL 绘图缓冲能力上限
 * @returns {{maxSize: number} | null}
 */
export function getWebGLDrawingBufferSizeLimit() {
    if (webglLimitsCache !== undefined) return webglLimitsCache;
    webglLimitsCache = null;
    try {
        const gl = document.createElement('canvas').getContext('webgl');
        if (gl) {
            const maxSize = Math.min(
                gl.getParameter(gl.MAX_TEXTURE_SIZE),
                gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)
            );
            const ext = gl.getExtension('WEBGL_lose_context');
            if (ext) ext.loseContext();
            webglLimitsCache = { maxSize };
        }
    } catch (e) { /* ignore */ }
    return webglLimitsCache;
}

/**
 * 计算安全像素比。
 * @param {number} nativeDpr - 原生 devicePixelRatio
 * @param {{width: number, height: number}} viewport - 渲染视口的 CSS 尺寸
 * @param {number} [preferredCap=2] - 期望的 DPR 上限（高分屏收敛用）
 * @returns {number}
 */
export function computeSafePixelRatio(nativeDpr, viewport, preferredCap = 2) {
    let dpr = Math.min(nativeDpr || 1, preferredCap);

    const limits = getWebGLDrawingBufferSizeLimit();
    if (limits && viewport && viewport.width > 0 && viewport.height > 0) {
        // 绘图缓冲尺寸上限的 85% 作为安全线（预留其他 RT 开销）
        const safePixels = limits.maxSize * 0.85;
        const projectedW = viewport.width * dpr;
        const projectedH = viewport.height * dpr;
        if (projectedW > safePixels || projectedH > safePixels) {
            dpr = Math.max(1, Math.min(safePixels / viewport.width, safePixels / viewport.height, dpr));
        }
    }

    return dpr;
}

/**
 * 便捷方法：基于当前 window 状态计算安全像素比
 * @param {number} [preferredCap=2]
 * @returns {number}
 */
export function getSafePixelRatio(preferredCap = 2) {
    return computeSafePixelRatio(
        window.devicePixelRatio || 1,
        { width: window.innerWidth, height: window.innerHeight },
        preferredCap
    );
}

export default getSafePixelRatio;
