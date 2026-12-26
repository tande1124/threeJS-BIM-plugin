import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

/** 相机最远缩小倍数（相对初始聚焦距离） */
const ZOOM_LIMITS = {
    maxDistanceFactor: 1,
}

// ========== 相机管理器 ==========

/**
 * 场景相机统一管理器。
 *
 * 管理主透视相机、OrbitControls、相机聚焦（fitToBox）、平滑飞行（flyTo）、
 * 自动聚焦防抖（scheduleFit）及视口自适应（resize）。
 *
 * 用法：
 * ```js
 * const cam = new CameraManager(domElement, {
 *   onGrounding: () => pointMarkerRenderer.refreshGrounding(),
 * })
 * scene.add(cam.camera)
 * cam.resize(width, height)
 * cam.fitToBox(sceneBounds)
 * ```
 */
export class CameraManager {
    /** 主透视相机 */
    camera
    /** 轨道控制器 */
    controls

    /** 用户手动操作后禁止后续自动聚焦覆盖视角 */
    hasSettledView = false
    fitTimerId = 0

    flyAnimation = {
        active: false,
        startTime: 0,
        duration: 0,
        fromPosition: new THREE.Vector3(),
        toPosition: new THREE.Vector3(),
        fromTarget: new THREE.Vector3(),
        toTarget: new THREE.Vector3(),
    }

    /**
     * @param {HTMLElement} domElement
     */
    constructor(domElement) {

        this.camera = new THREE.PerspectiveCamera(45, 1, 1, 1e7)
        this.camera.position.set(0, 3000, 4000)

        this.controls = new OrbitControls(this.camera, domElement)
        this.controls.enableDamping = true
        this.controls.dampingFactor = 0.08
        this.controls.minDistance = 1
        this.controls.maxDistance = 50000
        this.controls.target.set(0, 0, 0)

        // 环绕视角默认不限制，需要时由 setOrbitConstraint() 开启

        // 用户手动操作后禁止后续自动聚焦覆盖视角
        this.controls.addEventListener('start', () => {
            this.hasSettledView = true
        })
    }

    // ========== 视口自适应 ==========

    /**
     * 同步相机宽高比与投影矩阵。
     * 控制器调用时传入容器尺寸，同时处理内相机与渲染目标的同步。
     * @param {number} width
     * @param {number} height
     */
    resize(width, height) {
        this.camera.aspect = width / height
        this.camera.updateProjectionMatrix()
    }

    // ========== 视角约束 ==========

    /**
     * 开启/关闭环绕视角约束（把视角锁定在模型范围内）。
     * 开启后：相机绕模型 360° 自由旋转；平移可用但 target 被夹紧在模型范围内（clampPan）；
     * 俯仰角受限、缩放距离收紧。默认（不调用本方法）完全不受限。
     *
     * @param {boolean} enabled - 是否启用约束
     * @param {object} [options]
     * @param {number} [options.min=0] - 最小极角（0 = 正上方俯视）
     * @param {number} [options.max=Math.PI*0.4] - 最大极角（略低于水平线，禁止从下方仰视）
     * @param {number} [options.azimuthSpan=Infinity] - 方位角范围；默认不限制（360° 自由水平旋转）
     * @param {number} [options.radius] - 场景包围球半径；缺省按当前轨道距离估算
     * @param {number} [options.maxDistanceFactor=1.8] - 最远距离 = radius × 该系数（收紧缩放）
     * @param {{x?: number, y?: number, z?: number}} [options.center] - 平移夹紧中心（模型中心）；缺省用当前 target
     */
    setOrbitConstraint(enabled, options = {}) {
        const {
            min = 0,
            max = Math.PI * 0.4,
            azimuthSpan = Infinity,
            radius = null,
            maxDistanceFactor = 1.8,
            center = null,
        } = options

        if (enabled) {
            // 1. 限制俯仰角（0 = 正上方俯视，Math.PI = 正下方俯视）
            this.controls.minPolarAngle = min
            this.controls.maxPolarAngle = max
            // 2. 方位角默认不限制，可 360° 绕模型水平旋转
            this.controls.minAzimuthAngle = -azimuthSpan
            this.controls.maxAzimuthAngle = azimuthSpan
            // 3. 收紧缩放距离（radius 缺省时按当前轨道距离估算）
            const sphereR = radius ?? this.camera.position.distanceTo(this.controls.target)
            // 已处于约束状态时不能再次覆盖保存值，否则原始 maxDistance 丢失无法还原
            if (this._savedMaxDistance === undefined) {
                this._savedMaxDistance = this.controls.maxDistance
            }
            this.controls.maxDistance = Math.max(sphereR * maxDistanceFactor, this.controls.minDistance)
            // 4. 平移夹紧：允许平移，但 target 始终限制在模型范围内（参照 clampPan 写法）
            this._panCenter = center
                ? new THREE.Vector3(center.x ?? 0, center.y ?? 0, center.z ?? 0)
                : this.controls.target.clone()
            this._panR = sphereR
            if (!this._clampPanBound) {
                this._clampPanBound = () => this._clampPan()
            }
            this.controls.addEventListener('change', this._clampPanBound)
            this._clampPan()
        } else {
            this.controls.minPolarAngle = 0
            this.controls.maxPolarAngle = Math.PI
            this.controls.minAzimuthAngle = -Infinity
            this.controls.maxAzimuthAngle = Infinity
            // 还原开启前保存的缩放上限
            if (this._savedMaxDistance !== undefined) {
                this.controls.maxDistance = this._savedMaxDistance
                this._savedMaxDistance = undefined
            }
            // 移除平移夹紧监听
            if (this._clampPanBound) {
                this.controls.removeEventListener('change', this._clampPanBound)
            }
            this._panCenter = null
        }

        // 立即收敛当前视角，避免开启/关闭后停在越界位置
        this.controls.update()
    }

    /**
     * 平移夹紧：把 controls.target 限制在模型范围内（LCJ portol clampPan 同款系数）。
     * x/z 左右各 panR×0.45，y 下探 0.15 / 上抬 0.5。
     */
    _clampPan() {
        if (!this._panCenter) return
        const t = this.controls.target
        const c = this._panCenter
        const r = this._panR
        t.x = Math.min(Math.max(t.x, c.x - r * 0.45), c.x + r * 0.45)
        t.z = Math.min(Math.max(t.z, c.z - r * 0.45), c.z + r * 0.45)
        t.y = Math.min(Math.max(t.y, c.y - r * 0.15), c.y + r * 0.5)
    }

    // ========== 聚焦 ==========

    /**
     * 根据包围盒调整相机位置、裁剪面和 OrbitControls 范围。
     * 返回 true 表示成功聚焦（包围盒非空）。
     * @param {THREE.Box3} box
     * @returns {boolean}
     */
    fitToBox(box) {
        if (box.isEmpty()) return false

        const size = box.getSize(new THREE.Vector3())
        const center = box.getCenter(new THREE.Vector3())
        const maxDimension = Math.max(size.x, size.y, size.z)
        const safeDimension = maxDimension > 0 ? maxDimension : 10

        const halfFov = THREE.MathUtils.degToRad(this.camera.fov * 0.5)
        const distance = safeDimension / (2 * Math.tan(halfFov))
        const fitDistance = distance * 1.65

        const offset = new THREE.Vector3(1.2, 0.9, 1.4).normalize().multiplyScalar(fitDistance)

        this.camera.position.copy(center).add(offset)
        this.camera.near = Math.max(safeDimension / 500, 0.1)
        this.camera.far = Math.max(safeDimension * 50, 5000)
        this.camera.updateProjectionMatrix()

        this.controls.minDistance = Math.max(safeDimension / 200, 1)
        this.controls.maxDistance = Math.max(fitDistance * ZOOM_LIMITS.maxDistanceFactor, safeDimension)
        this.controls.target.copy(center)
        this.controls.update()

        return true
    }

    /**
     * 平滑飞行到指定包围盒位置（带动画）。
     * 与 fitToBox 计算逻辑一致，但使用 flyTo 动画平滑过渡。
     *
     * @param {THREE.Box3} box - 目标包围盒（世界坐标）
     * @param {number} [duration=1500] - 飞行动画时长（ms）
     * @returns {boolean}
     */
    flyToBox(box, duration = 1500) {
        if (box.isEmpty()) return false

        const size = box.getSize(new THREE.Vector3())
        const center = box.getCenter(new THREE.Vector3())
        const maxDimension = Math.max(size.x, size.y, size.z)
        const safeDimension = maxDimension > 0 ? maxDimension : 10

        const halfFov = THREE.MathUtils.degToRad(this.camera.fov * 0.5)
        const distance = safeDimension / (2 * Math.tan(halfFov))
        const fitDistance = distance * 1.65

        // 更新裁剪面和控制器限制（与 fitToBox 一致）
        this.camera.near = Math.max(safeDimension / 500, 0.1)
        this.camera.far = Math.max(safeDimension * 50, 5000)
        this.camera.updateProjectionMatrix()
        this.controls.minDistance = Math.max(safeDimension / 200, 1)
        this.controls.maxDistance = Math.max(fitDistance * ZOOM_LIMITS.maxDistanceFactor, safeDimension)

        // 沿当前观察方向反推目标相机位置（保持视角连贯，避免突然转向）
        // 用相机相对当前 target 的偏移方向，比 getWorldDirection 更稳定
        const currentOffset = this.camera.position.clone().sub(this.controls.target)
        const currentDistance = currentOffset.length()
        const dir = currentDistance > 0.01
            ? currentOffset.normalize()
            : new THREE.Vector3(0.8, 0.6, 0.8).normalize() // 退化保护
        const targetPosition = center.clone().addScaledVector(dir, fitDistance)

        // 使用飞行动画
        this.hasSettledView = true
        const anim = this.flyAnimation
        anim.active = true
        anim.startTime = performance.now()
        anim.duration = duration
        anim.fromPosition.copy(this.camera.position)
        anim.toPosition.copy(targetPosition)
        anim.fromTarget.copy(this.controls.target)
        anim.toTarget.copy(center)

        return true
    }

    /**
     * 延迟触发相机自动聚焦（防抖 160ms）。
     * 用于 GLTF 加载等后续场景变更后自动重新聚焦。
     *
     * @param {Function} computeBox - 返回当前场景合并包围盒的回调（控制器提供地形 + GLB 合并逻辑）
     */
    scheduleFit(computeBox) {
        if (this.hasSettledView) return

        window.clearTimeout(this.fitTimerId)
        this.fitTimerId = window.setTimeout(() => {
            if (this.hasSettledView) return

            const box = computeBox()
            if (!box.isEmpty()) {
                this.fitToBox(box)
            }
        }, 160)
    }

    // ========== 飞行 ==========

    /**
     * 平滑飞行到指定位置和目标点（带动画）。
     *
     * @param {THREE.Vector3} position - 目标相机位置
     * @param {THREE.Vector3} target - 目标观察点
     * @param {number} [duration=1500] - 飞行动画时长（ms）
     */
    flyToPosition(position, target, duration = 1500) {
        this.hasSettledView = true
        const anim = this.flyAnimation
        anim.active = true
        anim.startTime = performance.now()
        anim.duration = duration
        anim.fromPosition.copy(this.camera.position)
        anim.toPosition.copy(position)
        anim.fromTarget.copy(this.controls.target)
        anim.toTarget.copy(target)
    }

    /**
     * 平滑飞行到目标点，保持当前观察角度。
     *
     * @param {THREE.Vector3} target - 目标世界坐标
     * @param {number} [markerScale=10] - 点位标记缩放因子（决定飞行距离偏移）
     * @param {number} [duration=900] - 飞行动画时长（ms）
     */
    flyTo(target, markerScale = 10, duration = 900) {
        this.hasSettledView = true

        const distance = Math.max(markerScale * 12, 120)
        const direction = new THREE.Vector3()
        this.camera.getWorldDirection(direction)

        const anim = this.flyAnimation
        anim.active = true
        anim.startTime = performance.now()
        anim.duration = duration
        anim.fromPosition.copy(this.camera.position)
        anim.toPosition.copy(target).addScaledVector(direction, -distance)
        anim.fromTarget.copy(this.controls.target)
        anim.toTarget.copy(target)
    }

    /**
     * 每帧推进飞行动画（easeInOutCubic）。
     * 在渲染循环中调用；未激活时直接返回。
     * @returns {boolean} true 表示飞行动画仍在进行中
     */
    tickFlyAnimation() {
        const anim = this.flyAnimation
        if (!anim.active) return false

        const elapsed = performance.now() - anim.startTime
        const t = Math.min(elapsed / anim.duration, 1)
        const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2

        // 同时更新相机位置和 OrbitControls target，保持控制器状态同步
        this.camera.position.lerpVectors(anim.fromPosition, anim.toPosition, eased)
        this.controls.target.lerpVectors(anim.fromTarget, anim.toTarget, eased)
        this.controls.update()

        if (t >= 1) {
            anim.active = false
        }

        return true
    }

    /** 飞行动画是否正在进行 */
    isFlying() {
        return this.flyAnimation.active
    }

    // ========== 状态查询 ==========

    /** 用户是否已手动操作过视角（手动操作后自动聚焦不再覆盖） */
    isViewSettled() {
        return this.hasSettledView
    }

    /** 重置 settled 状态（允许后续自动聚焦，如 GLTF 加载后） */
    markUnsettled() {
        this.hasSettledView = false
    }

    // ========== 生命周期 ==========

    /** 释放定时器与控制器资源 */
    dispose() {
        window.clearTimeout(this.fitTimerId)
        if (this._clampPanBound) {
            this.controls.removeEventListener('change', this._clampPanBound)
        }
        this.controls.dispose()
    }
}
