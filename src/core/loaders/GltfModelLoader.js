import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { disposeObject3D } from '../../utils/three-dispose'
import { getRenderPreset } from '../../utils/render-level'
import {
    createGeoReferenceMatrix,
    createEcefToSceneFromGeoInfo,
    gaussKrugerForward,
    scenePositionToLonLat,
} from '../../utils/geo-coordinate'
import { normalizeGeoConfig, resolveModelGeo, normalizeGeo } from '../../utils/geo-calibration'

// TODO--禁用 GLTFLoader 对节点名称的清洗（空格→下划线、移除 [ ] . : /）。
// GLB 模型中常用方括号标注编号，如 "第 0001 单元 [32845CDAB621]"，
// 默认会被 sanitizeNodeName 清洗为 "第_0001_单元_32845CDAB621"。
// 注意：若模型包含动画数据（AnimationMixer），禁用清洗可能导致 parseTrackName 解析异常。
THREE.PropertyBinding.sanitizeNodeName = (name) => name

/**
 * GLTF/GLB 模型加载器。
 *
 * 负责把外部 GLB/GLTF 模型直接加载进场景：
 * 创建 GLTFLoader、可选居中到原点，
 * 所有模型统一挂到 root 容器组下（root 已在构造函数中加入 scene）。
 * 同时提供点击拾取能力：enablePicking 后点击 GLB 部件会通过 deps.onPick
 * 回调该部件的位置/名称等详情，未命中模型时回调 null。
 * 选中部件通过背面放大法绘制白色轮廓线（无需后处理）。
 */
export class GltfModelLoader {
    /** 所有已加载模型的父级容器组（已加入 scene） */
    root

    deps
    loader
    raycaster = new THREE.Raycaster()

    // ---- 点击拾取状态 ----
    pickCamera = null
    pickDomElement = null
    pickPointerStart = new THREE.Vector2()
    /**
     * 点击是否触发「选中部件」（高亮 + 飞行聚焦）。
     * 关闭后点击不高亮、不飞行，是否回调 onPick 由 suppressPickEvent 决定。
     */
    clickPickEnabled = true
    /**
     * 是否抑制 onPick 回调（不影响射线拾取本身）。
     * 关闭选中（clickPickEnabled=false）时若不抑制，仍会回调 onPick，
     * 用于配准拖拽等需要命中信息但不想触发部件选中的场景。
     */
    suppressPickEvent = false

    // ---- 部件选中状态 ----
    /** 当前选中的部件对象（null 表示无选中） */
    highlightedObject = null
    /** 当前 GLB 网格所在图层（双透模式=1，单层模式=0） */
    currentLayer = 1

    /**
     * @param {Object} deps - 依赖注入
     * @param {THREE.Scene} deps.scene - 模型挂载的目标场景
     * @param {THREE.WebGLRenderer} [deps.renderer] - WebGL 渲染器
     * @param {Function} [deps.getEcefToSceneTransform] - 获取 ECEF → 场景坐标的变换矩阵
     * @param {Function} [deps.whenTerrainReady] - 等待地形瓦片集就绪
     * @param {Function} [deps.onPick] - 点击 GLB 部件时回调
     * @param {Function} [deps.onRequestFitCamera] - 模型加载完成后请求控制器触发相机自动聚焦
     * @param {Function} [deps.onFlyTo] - 飞行到目标点 (target: Vector3, distance: number, duration?: number)
     */
    constructor(deps) {
        this.deps = deps

        this.root = new THREE.Group()
        this.root.name = 'gltf-root'
        this.deps.scene.add(this.root)

        this.loader = new GLTFLoader()

        // Draco 解码器（支持 Draco 压缩的 GLB/GLTF）
        // 仅当模型包含 Draco 压缩时才会按需加载解码器
        const dracoLoader = new DRACOLoader()
        dracoLoader.setDecoderPath('./cdn/libs/threeJs/draco/gltf/')
        this.loader.setDRACOLoader(dracoLoader)

        // 射线拾取启用所有图层，确保 Layer 1（GLB 内部层）的网格也能被点击命中
        this.raycaster.layers.enableAll()
    }

    /** 加载并渲染一个 GLTF/GLB 模型，返回模型根节点
     * @param {string} url
     * @param {Object} [options={}]
     * @returns {Promise<THREE.Group>}
     */
    async load(url, options = {}) {
        const { center = true, layer, geo } = options

        let model = (await this.loader.loadAsync(url)).scene
        model.name = model.name || 'gltf-model'
        this.enhanceTextures(model)

        // 保存 GLB 原始材质（供 setPartMaterial 重置时恢复）
        model.traverse((obj) => {
            if (obj.isMesh) obj.userData._gltfOriginalMaterial = obj.material
        })

        if (center) {
            const box = new THREE.Box3().setFromObject(model)
            if (!box.isEmpty()) {
                const centerOffset = box.getCenter(new THREE.Vector3())
                // 用一层包装容器承载居中位移，而不是逐顶点平移：
                // 1) glTF 中多个网格可能共享同一 BufferGeometry，逐网格平移会把共享几何
                //    平移多次（N 个网格就偏 N 倍），模型会整体偏出去很远；
                // 2) 节点自带的旋转/缩放会让「几何空间里的位移」不等于世界空间位移。
                // 包装容器的原点 = 模型包围盒中心：geoOrigin 锚点、拾取到的 localPosition
                // 都在这个坐标系里，applyGeoReference 的 ENU 线性近似也只需要小坐标。
                const wrapper = new THREE.Group()
                wrapper.name = model.name
                // 名字交给包装容器：场景节点若保留名字，拾取时会被当成「部件」
                // （resolvePartObject 取最近的有名祖先），未命名网格会误选整个模型
                model.name = ''
                // 标记为居中包装内的原始 scene 节点，模型树构建时跳过该层
                model.userData._centerScene = true
                model.position.sub(centerOffset)
                wrapper.add(model)
                model = wrapper
            }
        }

        // 分配到指定图层（双相机模式：Layer 1 = GLB 内部层）
        if (layer !== undefined) {
            model.traverse((obj) => {
                if (obj.isMesh) obj.layers.set(layer)
            })
        }

        // 地理配准：用 CGCS2000 坐标把模型定位到场景中。
        // center 在所有路径上保持一致（见 loadGltf）：包装容器原点 == 包围盒中心，
        // geoOrigin 的锚点就是这个中心。
        if (geo) {
            await this.applyGeoReference(model, geo)
        } else {
            console.warn('[GltfModelLoader] 未提供 geo 参数，跳过地理配准。model:', model.name)
        }

        // 设置阴影投射/接收（对齐参考项目 enableShadows）
        model.traverse((obj) => {
            if (obj.isMesh) {
                obj.castShadow = true
                obj.receiveShadow = true
            }
        })

        this.root.add(model)
        return model
    }

    /**
     * 加载 GLTF/GLB 模型的高层封装
     *
     * @param {string} url - 模型资源地址
     * @param {Object} [options={}]
     * @param {boolean} [options.fitCamera=true] - 加载后是否触发相机聚焦
     * @returns {Promise<THREE.Group>}
     */
    async loadGltf(url, options = {}) {
        // 带不带 geo 都必须预居中，否则两条路径的锚点语义不一致：
        // - 配准面板拾取到的 localPosition、拖拽旋转的枢轴都基于「包围盒中心」；
        // - 带 geo 时若 center:false，锚点变成 GLB 原始局部原点，
        //   GLB 顶点若是数十万级的绝对投影坐标，模型会整体偏出去很远。
        // 同时预居中也是 ENU 线性近似成立的前提（见 load 中的包装居中）。
        const model = await this.load(url, { layer: 1, ...options })

        // 存储来源 ID，便于后续通过 ID 查找模型
        if (options.id) model.userData.sourceId = options.id
        // 存储显示名称，用于模型树和路径显示
        if (options.name) model.userData.displayName = options.name

        if (options.fitCamera !== false) {
            this.deps.onRequestFitCamera?.()
        }

        return model
    }

    /**
     * 启用点击拾取：在 domElement 上监听点击，命中 GLB 部件时通过
     * deps.onPick 回调部件信息，点击空白（未命中模型）时回调 null。
     * @param {THREE.Camera} camera
     * @param {HTMLElement} domElement
     */
    enablePicking(camera, domElement) {
        if (this.pickDomElement === domElement) return
        this.disablePicking()
        this.pickCamera = camera
        this.pickDomElement = domElement
        domElement.addEventListener('pointerdown', this.handlePickPointerDown)
        domElement.addEventListener('click', this.handlePickClick)
    }

    /**
     * 开启/关闭「点击选中部件」。
     * - enabled=true：正常拾取（高亮 + 飞行聚焦 + onPick 回调）。
     * - enabled=false：不高亮、不飞行；suppressPickEvent 为 false 时仍回调 onPick
     *   （配准拖拽需要命中信息）。
     * - enabled=false 且 suppressPickEvent=true：点击完全不响应。
     * @param {boolean} enabled
     * @param {boolean} [suppressPickEvent=false] - 是否抑制 onPick 回调
     */
    setClickPickEnabled(enabled, suppressPickEvent = false) {
        this.clickPickEnabled = enabled !== false
        this.suppressPickEvent = !!suppressPickEvent
        if (!this.clickPickEnabled) this.highlight(null)
    }

    /** 停止点击拾取并释放监听 */
    disablePicking() {
        if (this.pickDomElement) {
            this.pickDomElement.removeEventListener('pointerdown', this.handlePickPointerDown)
            this.pickDomElement.removeEventListener('click', this.handlePickClick)
        }
        this.pickCamera = null
        this.pickDomElement = null
    }

    /**
     * 切换 GLB 网格所在图层，用于双相机/单相机模式切换。
     * @param {number} layer - 目标图层（0=单层模式，1=双透模式）
     */
    setLayer(layer) {
        this.currentLayer = layer
        this.root.traverse((obj) => {
            // 线框边线（LineSegments）等渲染对象随所属网格一起切换图层，
            // 否则双透视模式下会残留在 Layer 0 与 GLB 渲染层不一致
            if (obj.isMesh || obj.isLine || obj.isLineSegments || obj.isPoints) {
                obj.layers.set(layer)
            }
        })
    }

    /**
     * 根据来源 ID 设置 GLB 模型的显隐。
     * @param {string} sourceId - 模型来源 ID
     * @param {boolean} visible - 是否可见
     * @returns {boolean} 是否找到并设置成功
     */
    setVisibleById(sourceId, visible) {
        for (const model of this.root.children) {
            if (model.userData?.sourceId === sourceId) {
                model.visible = visible
                return true
            }
        }
        return false
    }

    /**
     * 按来源 ID 设置 GLB 模型的爆炸视图（拆解）距离。
     *
     * 以模型内第一个「含多个子节点」的层级作为部件层，每个部件沿
     * 模型中心指向自身包围盒中心的方向外移；factor=0 时恢复原始位置。
     * 首次调用时缓存部件基准位置与单位位移，后续拖动滑块只做平移。
     *
     * @param {string} sourceId - 模型来源 ID
     * @param {number} factor - 拆解系数（0~1），0 为合拢状态
     * @returns {boolean} 是否找到模型并应用
     */
    setDecomposeById(sourceId, factor) {
        const model = this.root.children.find(
            (child) => child.userData?.sourceId === sourceId,
        )
        if (!model) return false

        let plan = model.userData._decomposePlan
        if (!plan) {
            plan = this._buildDecomposePlan(model)
            if (!plan) return false
            model.userData._decomposePlan = plan
        }

        const t = THREE.MathUtils.clamp(Number(factor) || 0, 0, 1)
        const offset = plan.unitTravel * t
        for (const item of plan.items) {
            item.object.position.copy(item.base).addScaledVector(item.dir, offset)
        }
        return true
    }

    /**
     * 生成拆解计划：确定部件层、整体中心与单位位移。
     * @param {THREE.Object3D} model - 模型根节点（居中包装容器）
     * @returns {{items: Array<{object: THREE.Object3D, base: THREE.Vector3, dir: THREE.Vector3}>, unitTravel: number}|null}
     */
    _buildDecomposePlan(model) {
        // 包装层/glTF 场景根通常只有一个子节点，沿单子节点链下钻到第一个多子节点层级
        let level = model
        while (level.children.length === 1 && level.children[0].children.length > 0) {
            level = level.children[0]
        }
        const parts = level.children
        if (parts.length < 2) return null

        // 统一换算到部件父节点坐标系，避免父节点旋转/缩放导致方向偏移
        level.updateWorldMatrix(true, true)
        const invLevel = level.matrixWorld.clone().invert()

        const overall = new THREE.Box3()
        const boxes = []
        for (const part of parts) {
            const box = new THREE.Box3().setFromObject(part)
            if (box.isEmpty()) continue
            box.applyMatrix4(invLevel)
            boxes.push({ part, box })
            overall.union(box)
        }
        if (boxes.length < 2) return null

        const center = overall.getCenter(new THREE.Vector3())
        const radius = overall.getBoundingSphere(new THREE.Sphere()).radius
        const items = boxes.map(({ part, box }) => {
            const dir = box.getCenter(new THREE.Vector3()).sub(center)
            // 与整体中心重合的部件没有可用方向，改为竖直外移
            if (dir.lengthSq() < 1e-12) dir.set(0, 1, 0)
            return {
                object: part,
                base: part.position.clone(),
                dir: dir.normalize(),
            }
        })

        return { items, unitTravel: radius * 0.5 }
    }

    /**
     * 用归一化设备坐标（NDC，x/y ∈ -1 ~ 1，原点在画布中心）对已加载的 GLB
     * 模型做射线拾取，未命中任何部件时返回 null。
     * @param {THREE.Camera} camera
     * @param {THREE.Vector2} ndc
     * @returns {Object|null}
     */
    pick(camera, ndc) {
        if (this.root.children.length === 0) return null

        camera.updateMatrixWorld()
        this.root.updateMatrixWorld(true)
        this.raycaster.setFromCamera(ndc, camera)
        const hits = this.raycaster.intersectObjects(this.root.children, true)

        const hit = hits.find((item) => this.isVisibleInTree(item.object))
        if (!hit) return null

        const object = hit.object
        const model = this.findModelRoot(object)
        if (!model) return null

        // 选中整个「部件」：取命名的最近祖先
        const part = this.resolvePartObject(object, model)

        // 将 3D 世界坐标投影为屏幕坐标（像素，左上角原点）
        let screenX = 0, screenY = 0
        if (this.pickDomElement) {
            const vector = hit.point.clone().project(camera)
            const rect = this.pickDomElement.getBoundingClientRect()
            screenX = (vector.x * 0.5 + 0.5) * rect.width
            screenY = (-vector.y * 0.5 + 0.5) * rect.height
        }

        return {
            /** 选中的部件 Object3D（命名的最近祖先） */
            object: part,
            /** 部件名称 */
            name: this.resolveObjectName(part),
            /** 部件在模型树中的完整路径（如 "model/xxx/围堰工程"） */
            path: this.buildObjectPath(part, model),
            /** 射线命中点的 3D 世界坐标 */
            worldPosition: hit.point.clone(),
            /** 射线命中点在模型局部坐标系中的位置 */
            localPosition: model.worldToLocal(hit.point.clone()),
            /** 射线命中点投影到画布的屏幕像素坐标（左上角原点） */
            screenPosition: { x: screenX, y: screenY },
            /** 射线起点到命中点的距离 */
            distance: hit.distance,
            /** 所属 GLB 模型根节点 */
            model,
        }
    }

    /**
     * 选中指定 GLB 部件：仅记录选中对象，描边由 OutlinePass 后处理实现。
     * 传 null 清除当前选中。
     * @param {THREE.Object3D|null} object
     */
    highlight(object) {
        this.highlightedObject = object
    }

    /**
     * 飞行聚焦到指定部件：根据包围盒计算观察距离，平滑拉近相机。
     * @param {THREE.Object3D} object - 要高亮并飞行的部件
     * @param {number} [duration=900] - 飞行动画时长（ms）
     */
    flyToObject(object, duration = 900) {
        if (!object || !this.deps.onFlyTo) return

        object.updateMatrixWorld(true)
        const box = new THREE.Box3().setFromObject(object)
        if (box.isEmpty()) return

        const center = box.getCenter(new THREE.Vector3())
        const size = box.getSize(new THREE.Vector3())
        const maxDim = Math.max(size.x, size.y, size.z, 1)

        // 根据 FOV 计算合适的观察距离（与 fitToBox 逻辑一致，系数 2.0 留余量）
        const halfFov = THREE.MathUtils.degToRad(45 * 0.5)
        const distance = (maxDim / (2 * Math.tan(halfFov))) * 2.0

        this.deps.onFlyTo(center, distance, duration)
    }

    /**
     * 仅在相机距离较远时飞行聚焦，近距离只高亮不动相机。
     * @param {THREE.Object3D} object - 部件对象
     * @param {THREE.Camera} camera - 当前场景相机
     * @param {number} [threshold=3] - 当前距离超过理想距离的倍数时触发飞行
     * @param {number} [duration=900] - 飞行动画时长（ms）
     */
    flyToObjectIfNeeded(object, camera, threshold = 3, duration = 900) {
        if (!object || !this.deps.onFlyTo || !camera) return

        object.updateMatrixWorld(true)
        const box = new THREE.Box3().setFromObject(object)
        if (box.isEmpty()) return

        const center = box.getCenter(new THREE.Vector3())
        const size = box.getSize(new THREE.Vector3())
        const maxDim = Math.max(size.x, size.y, size.z, 1)

        const halfFov = THREE.MathUtils.degToRad(45 * 0.5)
        const idealDistance = (maxDim / (2 * Math.tan(halfFov))) * 2.0
        const currentDistance = camera.position.distanceTo(center)

        // 相机已经足够近，不移动
        if (currentDistance <= idealDistance * threshold) return

        this.deps.onFlyTo(center, idealDistance, duration)
    }

    /**
     * 根据来源 ID 飞行定位到指定 GLB 模型。
     * @param {string} sourceId - 模型来源 ID
     * @param {number} [duration=900] - 飞行动画时长（毫秒）
     * @returns {boolean} 是否找到并飞行
     */
    flyToById(sourceId, duration = 900) {
        for (const model of this.root.children) {
            if (model.userData?.sourceId === sourceId) {
                this.flyToObject(model, duration)
                return true
            }
        }
        return false
    }

    /** 清除当前选中 */
    clearHighlight() {
        this.highlightedObject = null
    }

    /**
     * 获取当前选中部件下的所有网格（供 OutlinePass 使用）。
     * @returns {THREE.Mesh[]}
     */
    getSelectedObjects() {
        if (!this.highlightedObject) return []
        const meshes = []
        this.highlightedObject.traverse((child) => {
            if (child.isMesh) meshes.push(child)
        })
        return meshes
    }

    /** 清除并释放所有已加载的 GLTF 模型 */
    clear() {
        this.clearHighlight()
        disposeObject3D(this.root)
        this.root.clear()
    }

    /**
     * 根据来源 ID 移除指定的 GLB 模型。
     * @param {string} sourceId - 模型来源 ID（加载时传入的 id）
     * @returns {boolean} 是否成功移除
     */
    removeById(sourceId) {
        const idx = this.root.children.findIndex(
            (child) => child.userData?.sourceId === sourceId,
        )
        if (idx === -1) return false
        const model = this.root.children[idx]
        // 如果当前高亮对象在被移除的模型内部，先清除高亮
        if (this.highlightedObject) {
            let node = this.highlightedObject
            while (node) {
                if (node === model) {
                    this.clearHighlight()
                    break
                }
                node = node.parent
            }
        }
        this.root.remove(model)
        disposeObject3D(model)
        return true
    }

    // ========== 地理配准 ==========

    /**
     * 把绝对配准矩阵应用到单个模型。
     *
     * 先显式复位位姿——applyMatrix4 会按 position/quaternion/scale 重建 matrix，
     * 拖拽/居中残留的位姿（可能偏离数公里或带旋转）都必须先清掉，
     * 否则绝对配准矩阵会叠加在旧位姿上，同一组参数算出不同结果。
     *
     * @param {THREE.Object3D} model
     * @param {Object} params - 地理配准参数
     * @param {THREE.Matrix4} ecefToScene - ECEF → 场景变换矩阵
     * @param {boolean} [usedFallback=false] - 是否使用了无地形时的回退矩阵
     */
    _applyGeoMatrix(model, params, ecefToScene, usedFallback = false) {
        const matrix = createGeoReferenceMatrix(params, ecefToScene)
        model.position.set(0, 0, 0)
        model.quaternion.identity()
        model.scale.set(1, 1, 1)
        model.applyMatrix4(matrix)
        model.matrix.decompose(model.position, model.quaternion, model.scale)

        model.userData.geoOrigin = { ...params }
        model.userData._usedFallbackEcef = usedFallback

        console.info(
            `[GltfModelLoader] 地理配准${usedFallback ? '（无地形，回退变换）' : '（地形变换）'}:`,
            model.name,
            'scenePos =',
            model.position.toArray().map((v) => +v.toFixed(2)),
            'sceneScale =',
            model.scale.toArray().map((v) => +v.toFixed(3)),
            'headingDeg =',
            Number(params.headingDeg) || 0,
        )

        this._verifyGeoPlacement(model, params, ecefToScene, usedFallback)
    }

    /**
     * 配准自检：把模型当前的世界位姿反算成经纬度 / 方向角，与请求的参数对比。
     *
     * 这是排查「参数回填后位置不对」最快的手段：
     * - ΔE/ΔN/ΔH 都接近 0 → 矩阵应用正确，位置错在**参数本身不是这块地形的坐标**；
     * - ΔE/ΔN 很大 → 矩阵链路（地形变换 / 回退）有问题；
     * - 方向角对不上 → 局部基的左手系符号被改过（见 geo-coordinate.js 的 createHeadingMatrix）。
     *
     * @param {THREE.Object3D} model
     * @param {Object} params
     * @param {THREE.Matrix4} ecefToScene
     * @param {boolean} usedFallback
     */
    _verifyGeoPlacement(model, params, ecefToScene, usedFallback) {
        try {
            model.updateMatrixWorld(true)
            const scenePos = new THREE.Vector3().setFromMatrixPosition(model.matrixWorld)

            // 场景原点（= 地形 recenter 后的中心）对应的经纬度，用于判断两者是否同一片区域
            const originLLH = scenePositionToLonLat(new THREE.Vector3(0, 0, 0), ecefToScene)

            const llh = scenePositionToLonLat(scenePos, ecefToScene)
            if (!llh) return

            const gk = gaussKrugerForward(llh.longitude, llh.latitude, params.centralMeridianDeg)
            const dE = gk.easting - Number(params.offsetX)
            const dN = gk.northing - Number(params.offsetY)
            const dH = llh.height - Number(params.offsetZ)
            const posErr = Math.hypot(dE, dN, dH)

            // 方向角反算（与 CalibrationPanel._headingFromModel 同一套约定）
            const zero = createGeoReferenceMatrix({ ...params, headingDeg: 0 }, ecefToScene)
            const frameQ = new THREE.Quaternion()
            const modelQ = new THREE.Quaternion()
            zero.decompose(new THREE.Vector3(), frameQ, new THREE.Vector3())
            model.matrixWorld.decompose(new THREE.Vector3(), modelQ, new THREE.Vector3())
            const localQ = frameQ.clone().invert().multiply(modelQ)
            const rawDeg = THREE.MathUtils.radToDeg(
                new THREE.Euler().setFromQuaternion(localQ, 'YXZ').y,
            )
            const derivedHeading = ((rawDeg + 540) % 360) - 180
            const reqHeading = Number(params.headingDeg) || 0
            const dHeading = ((derivedHeading - reqHeading + 540) % 360) - 180

            // 落点离地形中心（场景原点）多远：参数若属于别的区域，这里会先暴露出来
            let distToOrigin = null
            if (originLLH) {
                const latRad = THREE.MathUtils.degToRad((llh.latitude + originLLH.latitude) / 2)
                const dx = (llh.longitude - originLLH.longitude) * 111320 * Math.cos(latRad)
                const dy = (llh.latitude - originLLH.latitude) * 110574
                distToOrigin = Math.hypot(dx, dy)
            }

            const detail = {
                落点: [
                    +llh.longitude.toFixed(8),
                    +llh.latitude.toFixed(8),
                    +llh.height.toFixed(3),
                ],
                场景原点: originLLH
                    ? [+originLLH.longitude.toFixed(8), +originLLH.latitude.toFixed(8)]
                    : null,
                '离地形中心_km': distToOrigin == null ? null : +(distToOrigin / 1000).toFixed(3),
                'ΔE/ΔN/ΔH_m': [+dE.toFixed(3), +dN.toFixed(3), +dH.toFixed(3)],
                '方向角_请求/实测': [+reqHeading.toFixed(4), +derivedHeading.toFixed(4)],
            }

            if (usedFallback) {
                console.warn(
                    '[GltfModelLoader] 配准自检：当前用的是**回退变换**（地形 ECEF→场景矩阵不可用）。' +
                    '模型被临时放到场景原点（≈地形中心），与请求参数不一致是预期的，' +
                    '地形真正的瓦片集就绪后会由 reapplyPendingGeoReference 纠正。',
                    detail,
                )
                return
            }

            if (distToOrigin != null && distToOrigin > 20000) {
                console.warn(
                    `[GltfModelLoader] 配准参数落点距地形中心 ${(distToOrigin / 1000).toFixed(1)} km。` +
                    '如果模型明显偏离地形，说明这组 offsetX/offsetY/centralMeridianDeg 不是这块地形的坐标。',
                    detail,
                )
            }

            if (posErr > 1 || Math.abs(dHeading) > 0.2) {
                console.error(
                    '[GltfModelLoader] 配准自检失败：模型落点与请求参数不一致。' +
                    '位置误差大 → 参数不是这块地形的坐标（中央经线/东坐标/北坐标）；' +
                    '只有方向角差 → 局部基符号被改过。',
                    detail,
                )
            } else {
                console.info('[GltfModelLoader] 配准自检通过', detail)
            }
        } catch (err) {
            console.warn('[GltfModelLoader] 配准自检异常', err)
        }
    }

    /**
     * 从模型当前世界位姿反算配准参数（供外部核对「保存值」与「实际落点」）。
     * @param {THREE.Object3D} [model] - 缺省取第一个模型
     * @returns {Object|null}
     */
    readGeoOrigin(model = this.root.children[0]) {
        if (!model) return null
        const ecefToScene = this.deps.getEcefToSceneTransform?.() ?? null
        if (!ecefToScene) return null

        const cached = model.userData?.geoOrigin
        const centralMeridianDeg = Number.isFinite(Number(cached?.centralMeridianDeg))
            ? Number(cached.centralMeridianDeg)
            : null

        model.updateMatrixWorld(true)
        const scenePos = new THREE.Vector3().setFromMatrixPosition(model.matrixWorld)
        const llh = scenePositionToLonLat(scenePos, ecefToScene)
        if (!llh) return null

        const cm = centralMeridianDeg ?? Math.round(llh.longitude / 3) * 3
        const { easting, northing } = gaussKrugerForward(llh.longitude, llh.latitude, cm)

        const zero = createGeoReferenceMatrix(
            { centralMeridianDeg: cm, offsetX: easting, offsetY: northing, offsetZ: llh.height, headingDeg: 0 },
            ecefToScene,
        )
        const frameQ = new THREE.Quaternion()
        zero.decompose(new THREE.Vector3(), frameQ, new THREE.Vector3())
        const mq = new THREE.Quaternion()
        model.matrixWorld.decompose(new THREE.Vector3(), mq, new THREE.Vector3())
        const rawDeg = THREE.MathUtils.radToDeg(
            new THREE.Euler().setFromQuaternion(frameQ.invert().multiply(mq), 'YXZ').y,
        )

        return {
            centralMeridianDeg: cm,
            offsetX: easting,
            offsetY: northing,
            offsetZ: llh.height,
            headingDeg: ((rawDeg + 540) % 360) - 180,
            longitude: llh.longitude,
            latitude: llh.latitude,
            scenePosition: scenePos.toArray(),
        }
    }

    /** 按地理配准参数把 GLB 定位到场景（等待地形就绪后应用矩阵） */
    async applyGeoReference(model, params) {
        await this.deps.whenTerrainReady?.()

        const ecefToScene = this.deps.getEcefToSceneTransform?.() ?? null
        if (ecefToScene) {
            this._applyGeoMatrix(model, params, ecefToScene, false)
            return
        }

        // 地形变换不可用（没有地形 / 加载失败 / 等待超时）：
        // 用回退矩阵给一个临时位置，并标记 _usedFallbackEcef，
        // 地形就绪后由 reapplyPendingGeoReference 自动纠正，不会永久错位。
        // 注意：回退矩阵把 geoInfo 锚点放在场景原点（= 地形 recenter 后的中心），
        // 有地形时它只是临时值。
        const fallback = createEcefToSceneFromGeoInfo(params)
        this._applyGeoMatrix(model, params, fallback, true)
    }

    /**
     * 地形 ECEF→场景变换就绪后，把之前用回退矩阵临时定位的模型重新配准。
     * 由 BimViewerController 在 tileset 加载完成时调用。
     */
    reapplyPendingGeoReference() {
        const ecefToScene = this.deps.getEcefToSceneTransform?.() ?? null
        if (!ecefToScene) return

        // 不只纠正回退定位的模型：瓦片集每次加载完成都把**所有**带 geoOrigin 的模型
        // 按当前地形变换重算一遍。配准矩阵是绝对定位且幂等，重算不会漂移，
        // 却能自动修掉「模型比地形先就绪 / 地形变换迟到」造成的整体错位。
        let count = 0
        for (const model of this.root.children) {
            const geo = model.userData?.geoOrigin
            if (!geo) continue
            this._applyGeoMatrix(model, geo, ecefToScene, false)
            count++
        }
        if (count > 0) {
            console.info(`[GltfModelLoader] 地形变换已就绪，重新配准 ${count} 个模型`)
        }
    }

    /**
     * 动态更新所有 GLB 模型的地理配准参数（无需重新加载）。
     *
     * 支持两种入参：
     * - 多模型配置（base + 每模型增量/独立条目）：按 sourceId 解析出每个模型自己的
     *   绝对参数后分别应用；
     * - 扁平绝对参数（centralMeridianDeg + offsetX/Y/Z + headingDeg）：
     *   整体视为 base，所有模型共用同一套参数。
     *
     * 配准参数是完整的绝对定位参数：newMatrix = ecefToScene · T(原点) · B(东,上,南) · Ry(方向角)，
     * 直接应用到每个模型，不依赖模型当前状态。
     * 仅影响 GLB 模型，3D Tiles 不受影响。
     *
     * @param {Object} newGeoInfo - 新的配准配置（多模型配置或扁平参数）
     * @returns {Promise<boolean>} 是否成功更新
     */
    async setGltfGeoOrigin(newGeoInfo) {
        const models = this.root.children
        if (models.length === 0) {
            console.warn('[GltfModelLoader] 无已加载的模型。')
            return false
        }

        const config = normalizeGeoConfig(newGeoInfo)
        if (!config) {
            console.warn('[GltfModelLoader] setGltfGeoOrigin：配准参数无效，已跳过。')
            return false
        }

        // 等待 3D Tiles 就绪（与 applyGeoReference 一致）
        await this.deps.whenTerrainReady?.()

        const terrainTransform = this.deps.getEcefToSceneTransform?.() ?? null
        const usedFallback = !terrainTransform
        if (usedFallback) {
            // 地形变换不可用（没有地形 / 加载失败 / 等待超时）：先用回退矩阵临时定位，
            // 标记 _usedFallbackEcef，地形就绪后由 reapplyPendingGeoReference 自动纠正
            console.warn(
                '[GltfModelLoader] setGltfGeoOrigin：地形 ECEF→场景矩阵不可用，本次使用回退变换。' +
                '模型会被放到场景原点（≈地形 recenter 后的中心），位置与传入参数不一致；' +
                '瓦片集加载完成后会自动重新配准。若地形明明已加载，请检查 getEcefToSceneTransform()。',
            )
        }

        // 绝对定位：新矩阵完全决定模型的位姿，与它当前在哪、被拖到哪无关
        let applied = 0
        for (const model of models) {
            const sourceId = model.userData?.sourceId
            const geo = resolveModelGeo(config, sourceId)
            if (!geo) continue
            const ecefToScene = terrainTransform || createEcefToSceneFromGeoInfo(geo)
            this._applyGeoMatrix(model, geo, ecefToScene, usedFallback)
            applied++
        }
        return applied > 0
    }

    /**
     * 只更新指定模型的地理配准参数（不影响其他模型）。
     * 模型尚未加载或参数无效时返回 false。
     *
     * @param {string} sourceId - 模型来源 ID（userData.sourceId）
     * @param {Object} geoInfo - 绝对配准参数（扁平结构）
     * @returns {Promise<boolean>}
     */
    async setModelGeoOrigin(sourceId, geoInfo) {
        const model = this.root.children.find((child) => child.userData?.sourceId === sourceId)
        if (!model) {
            console.warn(`[GltfModelLoader] setModelGeoOrigin：未找到模型 ${sourceId}。`)
            return false
        }
        const geo = normalizeGeo(geoInfo)
        if (!geo) {
            console.warn('[GltfModelLoader] setModelGeoOrigin：配准参数无效。')
            return false
        }

        await this.deps.whenTerrainReady?.()

        const terrainTransform = this.deps.getEcefToSceneTransform?.() ?? null
        const usedFallback = !terrainTransform
        const ecefToScene = terrainTransform || createEcefToSceneFromGeoInfo(geo)
        this._applyGeoMatrix(model, geo, ecefToScene, usedFallback)
        return true
    }

    /**
     * 按 sourceId 反算指定模型当前的配准参数（从世界位姿反算）。
     * @param {string} sourceId
     * @returns {Object|null}
     */
    readGeoOriginById(sourceId) {
        const model = this.root.children.find((child) => child.userData?.sourceId === sourceId)
        if (!model) return null
        return this.readGeoOrigin(model)
    }

    // ========== 纹理质量增强 ==========

    /** 提升模型纹理采样质量（各向异性 + 三线性过滤） */
    enhanceTextures(scene) {
        const maxAnisotropy = Math.min(
            this.deps.renderer?.capabilities.getMaxAnisotropy?.() ?? 16,
            getRenderPreset().anisotropy,
        )

        // 标准 PBR 材质中可能包含纹理的属性列表
        const TEXTURE_KEYS = [
            'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap',
            'emissiveMap', 'bumpMap', 'displacementMap', 'alphaMap',
            'envMap', 'lightMap', 'specularMap',
        ]

        scene.traverse((obj) => {
            if (!obj.isMesh) return

            const material = obj.material
            if (!material) return

            const materials = Array.isArray(material) ? material : [material]
            for (const mat of materials) {
                if (!mat) continue

                for (const key of TEXTURE_KEYS) {
                    const texture = mat[key]
                    if (!texture || !texture.isTexture) continue

                    texture.anisotropy = maxAnisotropy

                    const mipCount = Array.isArray(texture.mipmaps) ? texture.mipmaps.length : 0
                    if (mipCount > 1) {
                        texture.minFilter = THREE.LinearMipmapLinearFilter
                    } else if (!(texture instanceof THREE.CompressedTexture)) {
                        // 压缩纹理无法 GPU 生成 mipmap，保持 LinearFilter
                        texture.minFilter = THREE.LinearMipmapLinearFilter
                        texture.generateMipmaps = true
                    }

                    texture.needsUpdate = true
                }
            }
        })
    }

    // ========== 点击拾取实现 ==========

    handlePickPointerDown = (event) => {
        this.pickPointerStart.set(event.clientX, event.clientY)
    }

    handlePickClick = (event) => {
        if (!this.pickCamera || !this.pickDomElement) return

        // 拖动旋转/平移后松开也会触发 click，位移超过阈值视为拖拽，不拾取
        if (
            Math.hypot(
                event.clientX - this.pickPointerStart.x,
                event.clientY - this.pickPointerStart.y,
            ) > 5
        ) {
            return
        }

        // 关闭选中且抑制事件时点击完全不响应：不拾取、不高亮、不飞行、不回调 onPick
        if (!this.clickPickEnabled && this.suppressPickEvent) return

        const info = this.pick(this.pickCamera, this.clientToNdc(event, this.pickDomElement))
        // 命中则高亮该部件并飞行聚焦，点击空白清除高亮并回调 null。
        if (this.clickPickEnabled) {
            this.highlight(info?.object ?? null)
            if (info?.object) {
                this.flyToObject(info.object)
            }
        }
        // 关闭选中但未抑制时仍回调 onPick（配准拖拽按命中点定位）
        if (!this.suppressPickEvent) {
            this.deps.onPick?.(info, info ? { x: event.clientX, y: event.clientY } : null)
        }
    }

    clientToNdc(event, domElement) {
        const rect = domElement.getBoundingClientRect()
        return new THREE.Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1,
        )
    }

    /** 命中对象及其所有祖先是否可见 */
    isVisibleInTree(object) {
        let node = object
        while (node) {
            if (node.visible === false) return false
            node = node.parent
        }
        return true
    }

    /**
     * 按名称查找部件，返回结构化信息（与 pick 返回格式一致）。
     * 先按原始名称精确匹配；未命中时忽略空格/方括号/下划线等符号做宽松匹配，
     * 因为 GLB 原始节点名多为 "XXX [2291495]_1" 形式，而外部传入的名常写成
     * "XXX_2291495_1"。未找到返回 null。
     * @param {string} name - 部件名称
     * @returns {Object|null}
     */
    findPartByName(name) {
        if (this.root.children.length === 0) return null

        const search = (node, key) => {
            if (node.name === key) return node
            for (const child of node.children) {
                const found = search(child, key)
                if (found) return found
            }
            return null
        }

        const normalize = (s) =>
            String(s || '').toLowerCase().replace(/[^a-z0-9一-龥]+/g, '')

        let object = search(this.root, name)
        if (!object) {
            const target = normalize(name)
            const searchLoose = (node) => {
                if (target && normalize(node.name) === target) return node
                for (const child of node.children) {
                    const found = searchLoose(child)
                    if (found) return found
                }
                return null
            }
            object = searchLoose(this.root)
        }
        if (!object) return null

        const model = this.findModelRoot(object)
        if (!model) return null

        // 用包围盒中心作为部件的世界坐标
        object.updateMatrixWorld(true)
        const box = new THREE.Box3().setFromObject(object)
        const worldPos = box.getCenter(new THREE.Vector3())

        // 投影到屏幕坐标（需要已启用拾取的相机和画布）
        let screenX = 0, screenY = 0
        if (this.pickCamera && this.pickDomElement) {
            const vector = worldPos.clone().project(this.pickCamera)
            const rect = this.pickDomElement.getBoundingClientRect()
            screenX = (vector.x * 0.5 + 0.5) * rect.width
            screenY = (-vector.y * 0.5 + 0.5) * rect.height
        }

        return {
            /** 选中的部件 Object3D */
            object,
            /** 部件名称 */
            name: this.resolveObjectName(object),
            /** 部件在模型树中的完整路径 */
            path: this.buildObjectPath(object, model),
            /** 部件包围盒中心的 3D 世界坐标 */
            worldPosition: worldPos,
            /** 部件包围盒中心在模型局部坐标系中的位置 */
            localPosition: model.worldToLocal(worldPos.clone()),
            /** 部件包围盒中心投影到画布的屏幕像素坐标（左上角原点） */
            screenPosition: { x: screenX, y: screenY },
            /** 所属 GLB 模型根节点 */
            model,
        }
    }

    /** 找到命中对象所属的模型根节点 */
    findModelRoot(object) {
        let node = object
        while (node && node.parent && node.parent !== this.root) {
            node = node.parent
        }
        return node && node.parent === this.root ? node : null
    }

    /** 取部件名称：对象本身无名字时向上取最近的有名字的祖先 */
    resolveObjectName(object) {
        let node = object
        while (node && node !== this.root) {
            if (node.name) return node.name
            node = node.parent
        }
        return '(未命名部件)'
    }

    /** 取「部件」对象：命中网格向上取最近的有名字的祖先 */
    resolvePartObject(object, model) {
        let node = object
        while (node && node !== model) {
            if (node.name) return node
            node = node.parent
        }
        return object
    }

    /** 生成「模型根 → 命中对象」的节点路径 */
    buildObjectPath(object, model) {
        const names = []
        let node = object
        while (node && node !== model) {
            // 跳过无名节点（如居中包装里的场景节点），避免路径出现空段
            if (node.name) names.unshift(node.name)
            node = node.parent
        }
        names.unshift(model.userData?.displayName || model.name || 'gltf-model')
        return names.join(' / ')
    }

    // ========== 模型结构树 ==========

    /**
     * 通过来源 ID 获取模型结构树。
     * @param {string} id - 模型来源 ID（对应 gltfSources[].id）
     * @returns {Object|null} 树结构数据
     */
    getModelTreeById(id) {
        for (const model of this.root.children) {
            if (model.userData?.sourceId === id) {
                return buildTreeNode(model)
            }
        }
        return null


        // 递归构建模型树节点
        function buildTreeNode(obj) {
            const node = {
                id: obj.id,
                name: obj.userData?.displayName || obj.name || '(未命名)',
                type: obj.type,
                children: []
            }
            for (const child of obj.children) {
                if (child.userData?._centerScene) {
                    // 跳过居中包装内的原始 scene 节点，把其子节点提升到当前层
                    node.children.push(...child.children.map((c) => buildTreeNode(c)))
                } else {
                    node.children.push(buildTreeNode(child))
                }
            }
            return node
        }
    }
}
