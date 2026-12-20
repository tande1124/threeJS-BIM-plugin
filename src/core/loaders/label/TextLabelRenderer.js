import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { resolveLabelPosition } from '../../../utils/geo-coordinate'

/**
 * 文本标签渲染器（CSS2DObject / DOM）。
 *
 * 与 3D 标签（LabelRenderer）并列的独立职责：
 * - 3D 标签负责 GLB 图标、圆环、涟漪、实例化、动画与拾取；
 * - 文本标签只负责场景定位（x/y/z 优先，缺失时经纬度 → 场景），以及 DOM 面板的渲染、激活与飞行。
 *
 * 两者只通过回调联系：
 * - onBeforeActivate：点击文本标签前清理 3D 标签高亮；
 * - onClick：把单击信息交给上层（deps.onLabelClick）；
 * - onDblClick：把双击信息交给上层（deps.onLabelDblClick）。
 */
export class TextLabelRenderer {
    /** @type {Map<string|number, CSS2DObject>} 文本标签，按 id 管理 */
    labels = new Map()

    /** 当前激活（与 :hover 同效果）的标签 ID */
    _activeId = null

    /**
     * @param {Object} [options]
     * @param {THREE.Scene} [options.scene] - 场景
     * @param {function(): THREE.Matrix4|undefined} [options.getEcefToSceneTransform] - ECEF → 场景变换
     * @param {function(Object): void} [options.onBeforeActivate] - 激活前回调（用于清 3D 高亮）
     * @param {function(Object): void} [options.onClick] - 单击回调，参数为统一 info 对象
     * @param {function(Object): void} [options.onDblClick] - 双击回调，参数为统一 info 对象
     */
    constructor({ scene, getEcefToSceneTransform, onBeforeActivate, onClick, onDblClick } = {}) {
        this.scene = scene
        this.getEcefToSceneTransform = getEcefToSceneTransform
        this.onBeforeActivate = onBeforeActivate
        this.onClick = onClick
        this.onDblClick = onDblClick
    }

    /**
     * 批量渲染文本标签。
     * @param {Object} config
     * @param {Object} [config.style] - 全局 CSS 样式（可被条目 style 覆盖）
     * @param {Array} config.list - 标签列表
     */
    render(config) {
        // 场景坐标 x/y/z 条目不依赖该变换；经纬度条目在缺少变换时逐条跳过
        const ecefToScene = this.getEcefToSceneTransform?.() ?? null
        const globalStyle = config.style || {}

        for (const item of config.list) {
            // 坐标解析：场景坐标 x/y/z 优先，缺失时经纬度 → ECEF → 场景
            const position = resolveLabelPosition(item, ecefToScene)
            if (!position) {
                console.warn(`[TextLabelRenderer] ECEF → 场景变换不可用，且条目 ${item.id} 未提供 x/y/z，已跳过。`)
                continue
            }

            // 移除同 id 旧标签
            if (this.labels.has(item.id)) {
                this.remove([item.id])
            }

            // 外层容器：CSS2DRenderer 定位
            const el = document.createElement('div')
            el.className = 'bim-text-label'
            // 内层面板：视觉内容
            const inner = document.createElement('div')
            inner.className = 'bim-text-label-inner'
            inner.textContent = item.text ?? item.name ?? ''
            // 合并全局样式 + 条目样式覆盖到内层
            const style = { ...globalStyle, ...item.style }
            Object.assign(inner.style, style)
            el.appendChild(inner)

            const label = new CSS2DObject(el)
            label.center.set(0, 1)
            label.position.copy(position)
            label.userData.labelId = item.id
            label.userData.labelData = { ...item }
            label.userData.labelMaxDistance = item.labelMaxDistance ?? 0

            // 单击事件：先清理 3D 高亮，再激活当前标签并上报
            inner.addEventListener('click', (e) => {
                e.stopPropagation()
                // 双击过程中的第二次 click 忽略，避免同一操作上报两次
                if (e.detail > 1) return
                this.onBeforeActivate?.()
                this.setActive(item.id)
                this.onClick?.({
                    type: 'text-label',
                    id: item.id,
                    name: item.name ?? item.text ?? '',
                    position: label.position.clone(),
                    labelData: item,
                })
            })

            // 双击事件：只上报，不改变激活状态（首次 click 已完成激活）
            inner.addEventListener('dblclick', (e) => {
                e.stopPropagation()
                this.onDblClick?.({
                    type: 'text-label',
                    id: item.id,
                    name: item.name ?? item.text ?? '',
                    position: label.position.clone(),
                    labelData: item,
                })
            })

            this.scene.add(label)
            this.labels.set(item.id, label)
        }
    }

    /**
     * 根据文本标签 ID 返回飞行定位目标。
     * 视角方向从 window._cameraConfig 推导，距离固定 500。
     * @param {number|string} id - 标签 ID
     * @returns {{ center: THREE.Vector3, cameraPosition: THREE.Vector3 } | null}
     */
    flyTo(id) {
        const label = this.labels.get(id)
        if (!label) return null

        const FLY_DISTANCE = 500
        const center = label.position.clone()

        const cfg = window._cameraConfig
        let cameraPosition
        if (cfg?.position && cfg?.target) {
            const dir = new THREE.Vector3(
                cfg.position.x - cfg.target.x,
                cfg.position.y - cfg.target.y,
                cfg.position.z - cfg.target.z,
            ).normalize()
            cameraPosition = center.clone().addScaledVector(dir, FLY_DISTANCE)
        } else {
            const az = THREE.MathUtils.degToRad(225)
            const el = THREE.MathUtils.degToRad(45)
            const h = FLY_DISTANCE * Math.cos(el)
            cameraPosition = new THREE.Vector3(
                center.x + h * Math.sin(az),
                center.y + FLY_DISTANCE * Math.sin(el),
                center.z + h * Math.cos(az),
            )
        }
        this.setActive(id)

        return { center, cameraPosition }
    }

    /**
     * 设置文本标签的激活状态（与 :hover 同效果）。
     * 同时只能有一个标签处于激活状态，自动清除上一个。
     * @param {string|number|null} id - 标签 ID，传 null 清除激活
     */
    setActive(id) {
        // 清除旧高亮
        if (this._activeId !== null && this._activeId !== id) {
            const prev = this.labels.get(this._activeId)
            prev?.element?.querySelector('.bim-text-label-inner')
                ?.classList.remove('is-active')
        }
        // 设置新高亮
        if (id !== null) {
            const label = this.labels.get(id)
            label?.element?.querySelector('.bim-text-label-inner')
                ?.classList.add('is-active')
        }
        this._activeId = id
    }

    /**
     * 移除指定文本标签。
     * @param {Array<string|number>} ids - 标签 ID 数组
     */
    remove(ids) {
        for (const id of ids) {
            const label = this.labels.get(id)
            if (!label) continue
            this.scene.remove(label)
            if (label.element?.parentNode) {
                label.element.parentNode.removeChild(label.element)
            }
            this.labels.delete(id)
            // 移除的是当前激活项时同步清空，避免 setActive 操作到已删除的元素
            if (this._activeId === id) this._activeId = null
        }
    }

    /** 移除所有文本标签 */
    clear() {
        for (const [, label] of this.labels) {
            this.scene.remove(label)
            if (label.element?.parentNode) {
                label.element.parentNode.removeChild(label.element)
            }
        }
        this.labels.clear()
        this._activeId = null
    }

    /**
     * 控制文本标签显隐。
     * @param {string|number} id - 标签 ID
     * @param {boolean} visible
     * @returns {boolean} 是否找到
     */
    setVisible(id, visible) {
        const label = this.labels.get(id)
        if (!label) return false
        label.visible = visible
        return true
    }

    dispose() {
        this.clear()
    }

    /**
     * 根据相机位置更新文本标签可见性。
     * 当标签设置了 labelMaxDistance 时，距离超过阈值自动隐藏。
     * @param {THREE.Vector3} cameraPosition - 当前相机位置
     */
    updateVisibility(cameraPosition) {
        for (const label of this.labels.values()) {
            const maxDist = label.userData.labelMaxDistance
            if (!maxDist) continue
            const dx = cameraPosition.x - label.position.x
            const dy = cameraPosition.y - label.position.y
            const dz = cameraPosition.z - label.position.z
            const dist2 = dx * dx + dy * dy + dz * dz
            label.visible = dist2 <= maxDist * maxDist
        }
    }
}
