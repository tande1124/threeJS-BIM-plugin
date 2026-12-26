import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { disposeObject3D } from '../../../utils/three-dispose'
import { resolveLabelPosition } from '../../../utils/geo-coordinate'
import { resolveModel, resolveTexture, createNameTag } from '../../../utils/label-assets'
import { TextLabelRenderer } from './TextLabelRenderer'

// ========== 常量 ==========

const RING_SCALE = 0.8
const BOUNCE_AMPLITUDE = 0.15
const BOUNCE_SPEED = 2.5
const ROTATION_SPEED = 1.8
const RIPPLE_SPEED = 0.45

// ========== 自适应缩放 ==========

const ADAPTIVE_MIN_SCALE = 0.3   // 最小缩放倍率
const ADAPTIVE_MAX_SCALE = 2.0   // 最大缩放倍率
const ADAPTIVE_LERP = 0.08       // 平滑插值系数
const ADAPTIVE_EPSILON = 1e-3    // 收敛门限：倍率变化小于该值不写任何标签

// ========== 实例化 ==========

// 同组干净条目（无 item.opts / item.model）超过该数量走 InstancedMesh 桶，
// 否则走逐标签实体路径（小数量下实例化收益不明显）
const INSTANCE_THRESHOLD = 50

// ---------- 共享几何体（模块级单例） ----------
// 所有标签共用，标记 noDispose 避免随标签组释放时被销毁
//（disposeObject3D 依据该标记跳过，见 utils/three-dispose.js）

const RING_GEO = new THREE.RingGeometry(0.15 * RING_SCALE, 0.22 * RING_SCALE, 32)
const GLOW_GEO = new THREE.RingGeometry(0.22 * RING_SCALE, 0.28 * RING_SCALE, 32)
const DOT_GEO = new THREE.CircleGeometry(0.04 * RING_SCALE, 12)
const RIPPLE_GEO = new THREE.RingGeometry(0.88, 1.0, 48)
// 高亮圆环比普通圆环略大，同样模块级共享（此前每个标签各自 new 一个并标 noDispose，等于泄漏）
const HIGHLIGHT_GEO = new THREE.RingGeometry(0.25 * RING_SCALE, 0.32 * RING_SCALE, 32)
for (const geo of [RING_GEO, GLOW_GEO, DOT_GEO, RIPPLE_GEO, HIGHLIGHT_GEO]) {
    geo.userData.noDispose = true
}

/**
 * 底部圆环三件套的几何/高度/透明度描述。
 * 实体路径（createRing）与实例桶（createBucket）共用同一份参数，
 * 避免两条路径各写一套常量导致外观漂移。
 */
const RING_PARTS = [
    { geometry: RING_GEO, y: 0.005, opacity: 0.7 },
    { geometry: GLOW_GEO, y: 0.003, opacity: 0.2 },
    { geometry: DOT_GEO, y: 0.008, opacity: 0.5 },
]

// ---------- 动画循环复用的临时对象（避免每帧 new） ----------

const _euler = new THREE.Euler()
const _quat = new THREE.Quaternion()
const _vTmp = new THREE.Vector3()
const _oneVec = new THREE.Vector3(1, 1, 1)
const _whiteColor = new THREE.Color(1, 1, 1)
const _mIcon = new THREE.Matrix4()
const _mTmp = new THREE.Matrix4()
// billboard 朝向计算复用
const _parentQuat = new THREE.Quaternion()
const _faceQuat = new THREE.Quaternion()
const _rollQuat = new THREE.Quaternion()
const _zAxis = new THREE.Vector3(0, 0, 1)
const _yAxis = new THREE.Vector3(0, 1, 0)
const _tagPos = new THREE.Vector3()
const _camPos = new THREE.Vector3()

// ---------- 灰度转换（离线状态） ----------

const GRAY_LUMA = [0.299, 0.587, 0.114]

/** 把 THREE.Color 转成等亮度的灰色（线性空间亮度混合，与实例路径 shader 一致） */
function toGrayColor(color) {
    const lum = GRAY_LUMA[0] * color.r + GRAY_LUMA[1] * color.g + GRAY_LUMA[2] * color.b
    return new THREE.Color(lum, lum, lum)
}

/** 图标材质基础亮度缓存（悬停提亮后用于还原）：Material → THREE.Color */
const _iconBaseColors = new WeakMap()

/**
 * 把 GLB 模板的受光材质转为 unlit 的 MeshBasicMaterial。
 * 3D 标签是场景中的 UI，颜色/亮度必须与场景灯光、HDR 环境、曝光度隔离：
 * - Basic 材质不参与光照计算，也不采样 scene.environment；
 * - toneMapped=false 跳过 ACES 色调映射与曝光度。
 * @param {THREE.Material} mat - 原材质（转换后会被释放）
 * @returns {THREE.Material} unlit 材质
 */
function toUnlitMaterial(mat) {
    mat.toneMapped = false
    if (mat.isMeshBasicMaterial) {
        mat.needsUpdate = true
        return mat
    }

    const basic = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        map: mat.map || null,
        alphaMap: mat.alphaMap || null,
        transparent: !!mat.transparent,
        opacity: mat.opacity ?? 1,
        alphaTest: mat.alphaTest || 0,
        side: mat.side,
        depthTest: mat.depthTest !== false,
        depthWrite: mat.depthWrite !== false,
        vertexColors: !!mat.vertexColors,
        toneMapped: false,
    })
    basic.name = mat.name || ''
    mat.dispose()
    return basic
}

// ========== 默认 opts（组级配置的基底） ==========

const DEFAULT_OPTS = {
    // ---- 核心（必填/高频调整） ----
    model: '',                     // 图标模板 ID/key/路径，空则用默认 L06
    texture: '',                   // 模型表面贴图 ID/路径
    image: '',                     // texture 的别名（组级）。texture 为空时生效；
                                   // 条目级 list[].image 为逐标签贴图，同样仅在无 texture 时使用
    ringColor: '#fff',            // 圆环/涟漪/名称牌主题色
    scale: 200,                    // 整体缩放
    labelHeight: 0.2,              // 图标离地高度
    emissiveBoost: 1,              // unlit 亮度乘子（≤1=图标原色，>1 提亮）
    showName: true,                // 是否显示名称牌
    // ---- 交互控制 ----
    pointerEvents: false,          // 是否响应鼠标事件（true=拦截点击/悬停，false=允许穿透）
    highlightColor: '#adff2f',     // 标签边缘高亮颜色（默认黄绿色），悬停时显示
    highlightIcon: true,           // 悬停时是否高亮图标本身（通过增强自发光）
    highlightEmissiveBoost: 1.5,   // 悬停时图标的亮度增强倍数（unlit color 乘子）
    renderOrder: 0,                // 渲染顺序（值越大越后渲染，用于解决标签重叠问题）
    autoFlyOnClick: false,         // 点击标签时是否自动飞行到标签位置（默认 false，不改变相机位置）
    // ---- 名称牌 ----
    nameTagStyle: 'stacked',       // bubble | glow | plaque | stacked
    nameTagHeight: 1.5,            // 名称牌偏移距离
    nameTagScale: 1,               // 名称牌大小
    nameTagOrientation: 'vertical',// vertical | horizontal
    nameTagRot: 0,                 // 名称牌旋转角度（度）
    // ---- 名称牌样式（null=使用样式内置默认值） ----
    nameTagFontSize: null,         // 字号（px），默认 44
    nameTagPadding: null,          // [上下, 左右] 内边距（px），默认 [15, 26]
    nameTagBgColor: null,          // 背景色：纯色或 [顶色, 底色] 渐变，默认按样式内置
    nameTagBorderColor: null,      // 边框颜色，默认跟随 ringColor
    nameTagBorderWidth: null,      // 边框宽度，默认 glow 2.5 / plaque 3 / bubble 0；0=无边框
    nameTagTextColor: null,        // 文字颜色，默认 glow 取主题色、其余白色
    // ---- 动画与效果 ----
    animEnabled: false,             // 动画开关
    animationType: 'bounce',       // bounce | rotate | both | none
    rippleEnabled: true,           // 底部涟漪开关
    // ---- 低频（一般保持默认） ----
    rotation: 0,                   // Y 轴旋转（度）
}

// ========== 辅助：底部圆环 ==========

function createRing(color = '#88ddff') {
    const group = new THREE.Group()

    for (const part of RING_PARTS) {
        const material = new THREE.MeshBasicMaterial({
            color, transparent: true, opacity: part.opacity,
            side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
        })
        const mesh = new THREE.Mesh(part.geometry, material)
        mesh.rotation.x = -Math.PI / 2
        mesh.position.y = part.y
        mesh.userData.baseOpacity = part.opacity
        group.add(mesh)
    }

    group.userData.isRing = true
    return group
}

// ========== 辅助：涟漪 ==========

function createRipples(color = '#88ddff') {
    const group = new THREE.Group()

    for (let i = 0; i < 2; i++) {
        const mat = new THREE.MeshBasicMaterial({
            color, transparent: true, opacity: 0,
            side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
        })
        const ripple = new THREE.Mesh(RIPPLE_GEO, mat)
        ripple.rotation.x = -Math.PI / 2
        ripple.position.y = 0.002 + i * 0.0015
        ripple.userData.ripplePhase = i * 0.5
        ripple.userData.baseScale = RING_SCALE
        group.add(ripple)
    }

    group.userData.isRipple = true
    return group
}

// ========== 辅助：高亮边框 ==========

/**
 * 创建标签高亮边框（悬停时显示）。
 * @param {string} color - 高亮颜色
 * @returns {THREE.Mesh} 高亮圆环 mesh
 */
function createHighlightRing(color = '#adff2f') {
    // 使用稍大的圆环作为高亮边框，位于圆环上方（几何体模块级共享，见 HIGHLIGHT_GEO）
    const highlightGeo = HIGHLIGHT_GEO

    const highlightMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: false,
    })
    
    const highlight = new THREE.Mesh(highlightGeo, highlightMat)
    highlight.rotation.x = -Math.PI / 2
    highlight.position.y = 0.01  // 略高于普通圆环
    highlight.visible = false     // 默认隐藏
    highlight.userData.isHighlight = true
    
    return highlight
}

// ========== 归一化标签数据 ==========

/**
 * 把 list 条目归一化成两条渲染路径共用的记录。
 *
 * 只在这里做一次 opts 合并、贴图解析和位置解析（x/y/z 优先，缺失时经纬度 → 场景），
 * 实体路径（createLabel）与实例桶（createBucket）都只消费该记录，
 * 避免同一套规则在两条路径里各写一遍、日后逐渐漂移。
 *
 * @param {Object} item - list 中的一项
 * @param {THREE.Matrix4|null} ecefToScene - ECEF → 场景变换
 * @param {Object} baseOpts - 组级 opts 已合并 DEFAULT_OPTS 的结果（全体共享，勿修改）
 * @returns {Object|null} 归一化记录；经纬度条目缺少变换时返回 null
 */
function normalizeLabel(item, ecefToScene, baseOpts) {
    // 无逐条目覆盖时直接共享组级 opts，避免上万条标签各复制一份配置
    const opts = item.opts ? { ...baseOpts, ...item.opts } : baseOpts

    // 场景坐标 x/y/z 优先；缺失时经纬度 → ECEF → 场景
    const position = resolveLabelPosition(item, ecefToScene)
    if (!position) return null

    // 容器矩阵 = T(位置) · Ry(rotation) · S(scale)
    const containerMatrix = new THREE.Matrix4().compose(
        position,
        _quat.setFromEuler(_euler.set(0, THREE.MathUtils.degToRad(opts.rotation || 0), 0)),
        _vTmp.set(opts.scale, opts.scale, opts.scale),
    )

    return {
        id: item.id,
        name: item.name,
        longitude: item.longitude,
        latitude: item.latitude,
        altitude: item.altitude,
        status: item.status,
        /** 原始条目引用：实体路径的 userData.labelData 由它生成 */
        source: item,
        opts,
        modelUrl: resolveModel(item.model ?? opts.model),
        // 贴图解析顺序：texture（组级/条目级）→ image（组级别名）→ 条目级 image
        textureUrl: resolveTexture(opts.texture || opts.image || '')
            || resolveTexture(item.image || ''),
        position,
        containerMatrix,
    }
}

// ========== 标签后端（两条渲染路径的统一接口） ==========

/**
 * 单标签后端（实体路径）：一个标签 = 一个 Group。
 *
 * 后端接口（实体/实例桶各实现一次，调用方不再区分路径）：
 * - setStatus(status)
 * - setHighlight(visible, animate)
 * - center()  → THREE.Vector3 | null
 * - dispose()
 */
class EntityLabelBackend {
    constructor(owner, entry) {
        this.owner = owner
        this.entry = entry
        this.container = entry.container
    }

    setStatus(status) {
        const data = this.container.userData
        const anim = data._anim
        const offline = !!status && status !== 'online'

        this.entry.record.status = status
        data.labelData.status = status

        if (anim?.icon) {
            this.owner.applyIconMaterials(anim.icon, data.textureUrl, offline, data.emissiveBoost)
        }
        if (anim?.ringNodes) {
            const color = offline
                ? toGrayColor(new THREE.Color(data.ringColor))
                : new THREE.Color(data.ringColor)
            for (const node of anim.ringNodes) {
                node.traverse((c) => {
                    if (!c.isMesh || !c.material) return
                    const mats = Array.isArray(c.material) ? c.material : [c.material]
                    mats.forEach((m) => m.color.copy(color))
                })
            }
        }
    }

    setHighlight(visible, animate = false) {
        const label = this.container
        const anim = label.userData._anim
        if (!anim) return

        // 高亮时临时开启涟漪和弹跳动画，取消高亮时恢复原值
        if (animate) {
            if (visible) {
                anim._origRippleEnabled = anim.rippleEnabled
                anim._origAnimEnabled = anim.animEnabled
                anim.rippleEnabled = true
                anim.animEnabled = true
            } else {
                if (anim._origRippleEnabled !== undefined) {
                    anim.rippleEnabled = anim._origRippleEnabled
                    delete anim._origRippleEnabled
                }
                if (anim._origAnimEnabled !== undefined) {
                    anim.animEnabled = anim._origAnimEnabled
                    delete anim._origAnimEnabled
                }
            }
        }

        if (anim.highlightRing) anim.highlightRing.visible = visible

        // 同时高亮图标本身（unlit 亮度乘子）
        if (label.userData.highlightIcon !== false) {
            const boostFactor = label.userData.highlightEmissiveBoost || 1.5
            this.owner._setIconBrightnessBoost(label, visible, boostFactor)
        }
        // 悬停标签渲染在最上层
        this.owner._setHoverRenderOrder(label, visible)
    }

    center() {
        this.container.updateWorldMatrix(true, true)
        return new THREE.Box3().setFromObject(this.container).getCenter(new THREE.Vector3())
    }

    dispose() {
        // 实体标签随图层组统一释放（disposeObject3D），这里无需单独处理
    }
}

/**
 * 实例桶后端：多个标签共享一个桶，按 slot 操作。
 */
class InstancedLabelBackend {
    constructor(owner, entry) {
        this.owner = owner
        this.entry = entry
        this.bucket = entry.bucket
        this.slot = entry.slot
    }

    setStatus(status) {
        const bucket = this.bucket
        const slot = this.slot
        const offline = !!status && status !== 'online'

        // entry.record 与 bucket.records[slot] 是同一个对象
        this.entry.record.status = status
        bucket.grayArray[slot] = offline ? 1 : 0
        for (const attr of bucket.aGrayAttributes) attr.needsUpdate = true

        const color = offline ? bucket.ringGray : _whiteColor
        for (const im of bucket.ringMeshes) {
            im.setColorAt(slot, color)
            if (im.instanceColor) im.instanceColor.needsUpdate = true
        }
    }

    setHighlight(visible) {
        const mesh = this.bucket.highlightMesh
        if (!mesh) return
        const color = new THREE.Color(this.bucket.opts.highlightColor)
        mesh.setColorAt(this.slot, visible ? color : color.multiplyScalar(0))
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }

    center() {
        const bucket = this.bucket
        if (!bucket.templateBox) {
            bucket.templateBox = new THREE.Box3().setFromObject(bucket.template)
        }
        return bucket.templateBox.clone()
            .applyMatrix4(this.entry.record.containerMatrix)
            .getCenter(new THREE.Vector3())
    }

    dispose() {
        // 同一桶的多个标签共用资源，由 disposeBucket 整体释放
    }
}

// ========== LabelRenderer ==========

/**
 * 3D 标签渲染器。
 *
 * 加载 GLB 图标模板，根据配置在指定场景坐标 x/y/z 或经纬度/高程处放置标签，
 * 包含底部圆环 + 涟漪动画 + 弹跳/旋转 + 名称牌。
 *
 * 标签按图层组（type）组织，支持按组显隐。
 *
 * 两条渲染路径（方案见 docs/label-renderer-upgrade-plan.md）：
 * - 实例桶：同组、无逐条目配置的标签 ≥ INSTANCE_THRESHOLD 时，
 *   用 InstancedMesh 渲染（图标/圆环/涟漪各一组实例，draw call 与数量无关）；
 * - 实体路径：小批量或带 item.opts / item.model 逃生舱的条目，
 *   逐标签克隆渲染，保留全部逐条目配置能力。
 *
 * 配置格式：{ type, opts(组级共享), list(逐标签：位置/名称/状态) }。
 */
export class LabelRenderer {
    deps
    root = new THREE.Group()
    groups = new Map()

    /** GLB 图标模板缓存 Map<url, Object3D> */
    iconCache = new Map()
    /** 正在加载的 Promise 缓存，防止并发加载同一文件 */
    loadingPromises = new Map()
    /** 已加载的图标模板中的子节点 Map<nodeName, Object3D> */
    templates = new Map()
    /** 每个模型 URL 对应的模板名列表（按提取顺序），用于自动选取第一个模板 */
    modelTemplateMap = new Map()

    /** 实体路径的标签容器（每帧动画/射线拾取遍历用） */
    labels = []
    /**
     * id → 标签条目，实体路径与实例桶统一登记在这里。
     * 条目形如 { id, record, group, container?, bucket?, slot?, backend }
     * 所有按 id 的操作（状态/高亮/飞行/拾取/事件配置）都只查这一张表。
     */
    entriesById = new Map()
    loader = new GLTFLoader()
    prevTime = 0

    /** 实例桶 Map<type, bucket>：大批量同配置标签的 InstancedMesh 集合 */
    buckets = new Map()

    /** glow 名称牌材质集合（呼吸动画每帧更新透明度） */
    glowNameTagMaterials = new Set()

    /** 文本标签渲染器（CSS2D/DOM，独立职责，见 TextLabelRenderer） */
    textLabelRenderer = null

    /** 贴图缓存 Map<url, THREE.Texture>，同路径只加载一次 */
    textureCache = new Map()
    /** 灰度贴图缓存 Map<url, THREE.Texture>（离线状态用），同路径只生成一次 */
    grayTextureCache = new Map()
    textureLoader = new THREE.TextureLoader()

    /** 自适应缩放：参考距离（首次 update 时捕获） */
    referenceDistance = 0
    /** 自适应缩放：当前缩放倍率（平滑后） */
    scaleMultiplier = 1
    /** 自适应缩放：已写入标签的倍率（epsilon 门限用） */
    _appliedMultiplier = 1
    /** 场景中心点（复用，避免每帧 new） */
    _sceneCenter = new THREE.Vector3()
    /** 跳过帧数：等相机飞到位后再捕获参考距离 */
    _skipFrames = 0

    /** 射线拾取 */
    raycaster = new THREE.Raycaster()
    pickCamera = null
    pickDomElement = null
    pickPointerStart = new THREE.Vector2()
    /** 上一次点击命中的标签 ID（用于从 click.detail 识别 3D 标签双击） */
    _lastClickId = null
    /** 当前悬停的标签 ID（用于检测进出） */
    hoveredLabelId = null
    /** API 触发的高亮标签 ID（区别于鼠标悬停） */
    _highlightedLabelId = null

    constructor(deps) {
        this.deps = deps
        this.root.name = 'label-root'
        // 标签放在 Layer 2，主渲染不包含标签，最后独立渲染保证始终在最上层
        this.root.layers.set(2)
        // 射线拾取需要检测所有图层
        this.raycaster.layers.enableAll()
        deps.scene.add(this.root)

        // 文本标签（CSS2D/DOM）是独立职责，单独一个渲染器。
        // 两者只通过回调联系：点击文本标签前先清 3D 标签高亮，点击/双击信息交给上层。
        this.textLabelRenderer = new TextLabelRenderer({
            scene: deps.scene,
            getEcefToSceneTransform: () => deps.getEcefToSceneTransform?.(),
            onBeforeActivate: () => this.clearLabelHighlight(),
            onClick: (info) => deps.onLabelClick?.(info),
            onDblClick: (info) => deps.onLabelDblClick?.(info),
        })
    }

    // ========== 图标加载 ==========

    /**
     * 加载单个 GLB 图标文件，提取标签模板节点并缓存。
     * 同一 URL 只加载一次。
     * @param {string} url - GLB 文件路径
     */
    async loadIcon(url) {
        // 已缓存，直接返回
        if (this.iconCache.has(url)) {
            return
        }
        
        // 正在加载中，等待完成
        if (this.loadingPromises.has(url)) {
            await this.loadingPromises.get(url)
            return
        }
        
        // 创建加载 Promise 并缓存
        const loadPromise = (async () => {
            const gltf = await this.loader.loadAsync(url)
            const sceneRoot = gltf.scene
            this.iconCache.set(url, sceneRoot)

            // 标签是场景中的 UI：模板材质统一转 unlit 并关闭阴影，
            // 避免被场景灯光 / HDR 环境 / 曝光度改变颜色与亮度
            const converted = new Map()
            sceneRoot.traverse((node) => {
                if (!node.isMesh || !node.material) return
                node.castShadow = false
                node.receiveShadow = false
                const isArray = Array.isArray(node.material)
                const mats = isArray ? node.material : [node.material]
                const next = mats.map((mat) => {
                    let unlit = converted.get(mat)
                    if (!unlit) {
                        unlit = toUnlitMaterial(mat)
                        converted.set(mat, unlit)
                    }
                    return unlit
                })
                node.material = isArray ? next : next[0]
            })

            // 提取命名标签节点
            const templateNames = []
            sceneRoot.traverse((node) => {
                const name = node.name || ''
                const isLabel =
                    name.includes('标签_') || name.includes('Label_') || name.includes('label_')
                if (isLabel && !this.templates.has(name)) {
                    const cloned = node.clone(true)
                    this.templates.set(name, cloned)
                    templateNames.push(name)
                }
            })

            // 如果该文件没有命名节点，以 URL 最后一段为 key 存整个场景
            if (templateNames.length === 0) {
                const key = url.split('/').pop().replace('.glb', '')
                this.templates.set(key, sceneRoot)
                templateNames.push(key)
            }

            // 记录该模型 URL 对应的模板名列表
            this.modelTemplateMap.set(url, templateNames)
        })()
        
        this.loadingPromises.set(url, loadPromise)
        await loadPromise
        this.loadingPromises.delete(url)
    }

    /**
     * 获取第一个可用模板（兜底用）
     * @returns {string}
     */
    getFirstTemplateName() {
        return this.templates.keys().next().value
    }

    // ========== 配置加载与渲染 ==========

    /**
     * 根据配置对象渲染标签。
     * @param {Object} config - 配置对象（含 type、opts、list 字段）
     * @param {boolean} [shouldRemoveExisting=true] - 是否先删除同类型已有标签
     */
    async renderFromConfig(config, shouldRemoveExisting = true) {
        const type = config.type || 'label'
        const list = config.list || []
        const groupOpts = config.opts || null

        await this.renderLabels(type, list, groupOpts, shouldRemoveExisting)
    }

    /**
     * 根据标签列表渲染一组标签。
     *
     * 分流规则：
     * - 干净条目（无 item.opts / item.model）≥ INSTANCE_THRESHOLD → 实例桶；
     * - 其余（小批量 + 逃生舱条目）→ 实体路径，全配置可用。
     *
     * @param {string} type - 图层组 ID
     * @param {Array<Object>} list - 标签列表
     * @param {Object|null} [groupOpts] - 组级共享 opts（覆盖 DEFAULT_OPTS）
     * @param {boolean} [shouldRemoveExisting=true] - 是否先删除同类型已有标签（false 时可追加标签）
     */
    async renderLabels(type, list, groupOpts, shouldRemoveExisting = true) {
        if (!list || list.length === 0) return

        // 仅在 shouldRemoveExisting 为 true 时删除同类型标签
        if (shouldRemoveExisting) {
            this.removeGroup(type)
        }

        // 追加模式：复用已存在的 group；否则创建新 group
        let group = this.groups.get(type)
        if (!group) {
            group = new THREE.Group()
            group.name = type
            group.layers.set(2) // 图层不继承，必须显式设置
            this.root.add(group)
            this.groups.set(type, group)
        }

        // 预加载所有 model（去重，支持标识和路径两种格式；model 提升到组级）
        const iconUrls = [...new Set(list.map((item) => resolveModel(item.model ?? groupOpts?.model)))]
        for (const url of iconUrls) {
            await this.loadIcon(url)
        }

        // 等待地形就绪
        await this.deps.whenTerrainReady?.()
        // 场景坐标 x/y/z 条目不依赖该变换；经纬度条目在缺少变换时逐条跳过
        const ecefToScene = this.deps.getEcefToSceneTransform?.() ?? null

        // ---- 归一化 + 分流（两条路径从这里开始只消费 record） ----
        // - 带 opts/model 的条目走实体路径（逃生舱），不进实例桶；
        // - 干净条目按「有效贴图」分组：贴图不同不能共享材质，同贴图凑成一桶。
        const baseOpts = { ...DEFAULT_OPTS, ...groupOpts }
        const escape = []
        const byTexture = new Map()  // 贴图 URL -> 归一化记录列表
        for (const item of list) {
            const record = normalizeLabel(item, ecefToScene, baseOpts)
            if (!record) {
                console.warn(`[LabelRenderer] ECEF → 场景变换不可用，且条目 ${item.id} 未提供 x/y/z，已跳过。`)
                continue
            }
            if (item.opts || item.model) {
                escape.push(record)
                continue
            }
            const key = record.textureUrl
            if (!byTexture.has(key)) byTexture.set(key, [])
            byTexture.get(key).push(record)
        }

        const fallbackTemplate = this.getFirstTemplateName()

        for (const [textureUrl, records] of byTexture) {
            if (records.length >= INSTANCE_THRESHOLD) {
                this.createBucket(type, textureUrl, records, group, fallbackTemplate)
            } else {
                for (const record of records) {
                    this.createLabel(record, group, fallbackTemplate)
                }
            }
        }
        for (const record of escape) {
            this.createLabel(record, group, fallbackTemplate)
        }

        let total = this.labels.length
        for (const bucket of this.buckets.values()) {
            total += bucket.records.filter(Boolean).length
        }
        console.log(`[LabelRenderer] 图层组 "${type}" 已创建，共 ${total} 个标签（实例桶 ${this.buckets.size} 组）`)

        this._updateSceneCenter()
        // 重置参考距离，跳过若干帧后再捕获（等相机飞到位）
        this.referenceDistance = 0
        this.scaleMultiplier = 1
        this._appliedMultiplier = 1
        this._skipFrames = 120  // 约 2 秒（60fps）
    }

    /**
     * 用全部标签（实体 + 实例桶）的位置范围更新距离参考中心。
     * 不用 Box3.setFromObject：InstancedMesh 的包围盒不随实例分布扩展。
     */
    _updateSceneCenter() {
        const box = new THREE.Box3()
        for (const entry of this.entriesById.values()) {
            box.expandByPoint(entry.record.position)
        }
        if (!box.isEmpty()) box.getCenter(this._sceneCenter)
    }

    // ========== 单个标签创建 ==========

    /**
     * 解析模型 URL 对应的图标模板节点。
     * @param {string} modelUrl - resolveModel 的结果
     * @param {string} fallbackTemplate - 兜底模板名
     * @returns {THREE.Object3D|null}
     */
    resolveTemplate(modelUrl, fallbackTemplate) {
        // 优先使用命名节点（如 "标签_F"），确保一致性
        const modelTemplates = this.modelTemplateMap.get(modelUrl)
        if (modelTemplates && modelTemplates.length > 0) {
            const templateName = modelTemplates[0]
            const template = this.templates.get(templateName)
            if (template) {
                return template
            }
        }
        
        // 回退：尝试用文件名作为模板 key
        const fileKey = modelUrl.split('/').pop().replace('.glb', '')
        const fileTemplate = this.templates.get(fileKey)
        if (fileTemplate) {
            return fileTemplate
        }
        
        // 最后兜底：使用 fallbackTemplate
        if (fallbackTemplate) {
            const fallback = this.templates.get(fallbackTemplate)
            if (fallback) {
                return fallback
            }
        }
        
        return null
    }

    /**
     * 实体路径：创建单个标签（全配置可用）。
     * @param {Object} record - normalizeLabel 归一化后的记录
     * @param {THREE.Group} group
     * @param {string} fallbackTemplate - 兜底模板名
     */
    createLabel(record, group, fallbackTemplate) {
        const { opts } = record

        // ---- 确定图标模板（自动取该模型的第一个模板节点） ----
        const template = this.resolveTemplate(record.modelUrl, fallbackTemplate)
        if (!template) {
            console.warn(`[LabelRenderer] 模板解析失败（${record.modelUrl}），跳过标签 ${record.id}`)
            return
        }

        // ---- 离线状态：图标贴图置灰 + 圆环/涟漪同步灰 ----
        const offline = !!record.status && record.status !== 'online'
        const ringColor = offline
            ? toGrayColor(new THREE.Color(opts.ringColor))
            : new THREE.Color(opts.ringColor)

        const scale = opts.scale
        const labelHeight = opts.labelHeight
        const phase = Math.random() * Math.PI * 2

        // ---- 容器 ----
        const container = new THREE.Group()
        container.userData.labelId = record.id
        container.userData.labelData = { ...record.source }
        container.userData.baseScale = scale  // 基础缩放，用于自适应缩放计算
        container.userData.textureUrl = record.textureUrl
        container.userData.ringColor = opts.ringColor
        container.userData.emissiveBoost = opts.emissiveBoost
        container.userData.pointerEvents = opts.pointerEvents  // 保存鼠标事件响应配置
        container.userData.highlightIcon = opts.highlightIcon  // 是否启用图标高亮
        container.userData.highlightEmissiveBoost = opts.highlightEmissiveBoost  // 自发光增强倍数
        container.userData.autoFlyOnClick = opts.autoFlyOnClick  // 点击时是否自动飞行
        container.position.copy(record.position)
        container.scale.set(scale, scale, scale)
        if (opts.rotation) {
            container.rotation.y = THREE.MathUtils.degToRad(opts.rotation)
        }

        // ---- 克隆图标 ----
        const iconClone = template.clone(true)
        // 克隆材质实例，避免多标签共享同一模板时互相覆盖贴图/自发光等属性
        iconClone.traverse((c) => {
            if (c.isMesh && c.material) {
                c.material = Array.isArray(c.material)
                    ? c.material.map((m) => m.clone())
                    : c.material.clone()
            }
        })
        iconClone.rotation.x = -Math.PI / 2
        iconClone.position.y = labelHeight
        container.add(iconClone)

        // ---- 贴图 + 自发光（离线时用灰度贴图） ----
        this.applyIconMaterials(iconClone, record.textureUrl, offline, opts.emissiveBoost)

        // ---- 底部圆环 ----
        const ring = createRing(ringColor)
        container.add(ring)

        // ---- 涟漪（始终创建，通过 rippleEnabled 标志控制播放） ----
        const rippleGroup = createRipples(ringColor)
        container.add(rippleGroup)

        // ---- 高亮边框（悬停时显示） ----
        const highlightRing = createHighlightRing(opts.highlightColor)
        container.add(highlightRing)

        // ---- 名称牌 ----
        let billboardNameTag = null
        if (opts.showName && record.name) {
            const nameTag = createNameTag(record.name, opts)
            if (opts.nameTagOrientation === 'horizontal') {
                // 水平模式：名称牌平放，沿 nameTagRot 方向水平偏移
                nameTag.rotation.order = 'YXZ'
                nameTag.rotation.y = THREE.MathUtils.degToRad(opts.nameTagRot)
                nameTag.rotation.x = -Math.PI / 2
                nameTag.position.set(
                    Math.sin(nameTag.rotation.y) * opts.nameTagHeight,
                    0,
                    Math.cos(nameTag.rotation.y) * opts.nameTagHeight
                )
            } else {
                // 垂直模式（默认）：沿竖直方向抬高
                nameTag.position.set(0, labelHeight + opts.nameTagHeight, 0)
                if (opts.nameTagRot) {
                    // Sprite 用材质旋转；3D 名称牌（Group）绕 Z 轴在自身平面内旋转
                    if (nameTag.material) {
                        nameTag.material.rotation = THREE.MathUtils.degToRad(opts.nameTagRot)
                    } else {
                        nameTag.rotation.z = THREE.MathUtils.degToRad(opts.nameTagRot)
                    }
                }
            }
            nameTag.scale.multiplyScalar(opts.nameTagScale)
            if (nameTag.userData.nameTagMaterial) {
                this.glowNameTagMaterials.add(nameTag.userData.nameTagMaterial)
            }
            // plaque / stacked 是真 3D 网格，不会像 Sprite 自动朝向相机，需每帧 billboard；
            // 水平模式本身是平铺语义，保持原朝向
            if (!nameTag.isSprite && opts.nameTagOrientation !== 'horizontal') {
                billboardNameTag = nameTag
            }
            container.add(nameTag)
        }

        // ---- 缓存动画引用（避免每帧 children.find 遍历） ----
        const anim = {
            icon: iconClone,
            ripples: rippleGroup ? rippleGroup.children : [],
            ringNodes: rippleGroup ? [ring, rippleGroup] : [ring],
            highlightRing: highlightRing,  // 高亮边框引用
            rippleEnabled: !!opts.rippleEnabled,
            animEnabled: opts.animEnabled,
            animType: opts.animationType || 'bounce',
            labelHeight,
            phase,
            nameTag: billboardNameTag,
            nameTagRoll: THREE.MathUtils.degToRad(opts.nameTagRot || 0),
        }
        container.userData._anim = anim

        // 标签所有节点设为 Layer 2，独立渲染通道始终在最上层
        // Three.js 图层不继承，必须逐个设置
        container.layers.set(2)
        container.traverse((c) => c.layers.set(2))
        
        // 设置渲染顺序（值越大越后渲染，用于解决标签重叠问题）
        if (opts.renderOrder) {
            container.renderOrder = opts.renderOrder
            container.traverse((c) => {
                if (c.renderOrder !== undefined) {
                    c.renderOrder = opts.renderOrder
                }
            })
        }

        group.add(container)
        this.labels.push(container)

        // ---- 登记统一条目，后续按 id 的操作都走 backend，不再区分路径 ----
        const entry = {
            id: record.id,
            record,
            group,
            kind: 'entity',
            container,
        }
        entry.backend = new EntityLabelBackend(this, entry)
        this.entriesById.set(record.id, entry)
    }

    // ========== 贴图 ==========

    /**
     * 加载贴图（带缓存，同路径只加载一次）。
     * @param {string} url - 贴图文件路径
     * @returns {THREE.Texture}
     */
    loadTexture(url) {
        if (!this.textureCache.has(url)) {
            const tex = this.textureLoader.load(url)
            tex.colorSpace = THREE.SRGBColorSpace
            this.textureCache.set(url, tex)
        }
        return this.textureCache.get(url)
    }

    /**
     * 加载灰度贴图（带缓存，离线状态用）。
     * 图片解码后在 canvas 上做像素级亮度混合（Rec.601），兼容性优于 ctx.filter。
     * @param {string} url - 贴图文件路径
     * @returns {THREE.Texture}
     */
    loadGrayscaleTexture(url) {
        if (this.grayTextureCache.has(url)) return this.grayTextureCache.get(url)
        const tex = this.textureLoader.load(url, (t) => {
            const { image } = t
            if (!image || !image.width) return
            const canvas = document.createElement('canvas')
            canvas.width = image.width
            canvas.height = image.height
            const ctx = canvas.getContext('2d')
            ctx.drawImage(image, 0, 0)
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
            const px = data.data
            for (let i = 0; i < px.length; i += 4) {
                const lum = GRAY_LUMA[0] * px[i] + GRAY_LUMA[1] * px[i + 1] + GRAY_LUMA[2] * px[i + 2]
                px[i] = px[i + 1] = px[i + 2] = lum
            }
            ctx.putImageData(data, 0, 0)
            t.image = canvas
            t.needsUpdate = true
        })
        tex.colorSpace = THREE.SRGBColorSpace
        this.grayTextureCache.set(url, tex)
        return tex
    }

    /**
     * 给图标应用贴图 + unlit 亮度（实体路径）。
     * 图标材质在模板加载时已统一转为 MeshBasicMaterial 并关闭 toneMapped，
     * 不再受场景灯光、环境贴图、曝光度影响；此处只处理贴图与亮度乘子。
     * 离线时贴图换用灰度版本。
     * 注意：调用方需确保材质已克隆（不会共享），否则多标签会互相覆盖。
     * @param {THREE.Object3D} icon - 图标对象
     * @param {string} textureUrl - resolveTexture 的结果（空则不贴图）
     * @param {boolean} offline - 是否离线（置灰）
     * @param {number} brightness - 亮度乘子（≤1=图标原色，>1 提亮）
     */
    applyIconMaterials(icon, textureUrl, offline, brightness = 1) {
        const tex = textureUrl
            ? (offline ? this.loadGrayscaleTexture(textureUrl) : this.loadTexture(textureUrl))
            : null
        // 标签是 UI，原色为基准：低于 1 的值不压暗，仅允许提亮
        const boost = brightness > 1 ? brightness : 1

        icon.traverse((child) => {
            if (!child.isMesh || !child.material) return
            const mats = Array.isArray(child.material) ? child.material : [child.material]
            mats.forEach((mat) => {
                if (tex && 'map' in mat) {
                    mat.map = tex
                    mat.needsUpdate = true
                }
                if (mat.color) {
                    mat.color.setScalar(boost)
                    _iconBaseColors.set(mat, mat.color.clone())
                }
                mat.toneMapped = false
            })
        })
    }

    // ========== 实例桶（大批量同配置标签） ==========

    /**
     * 创建实例桶：图标/圆环/涟漪各一组 InstancedMesh，draw call 与标签数无关。
     *
     * 桶内共享：材质（克隆一份 + shader 补丁）、动画 uniform（uTime/uScale）；
     * 逐实例：实例矩阵（位置/缩放/旋转）、aGray（离线置灰）、aPhase（涟漪相位）、
     * 名称牌 Sprite（文字各异，Phase 3 图集方案未实施前保持逐个）。
     *
     * 同一 type 可能因贴图不同产生多个桶（组级 texture 为空、逐条目 image 分图时），
     * 桶键 = type 或 type~贴图URL，图层级操作按 bucket.type 匹配。
     *
     * @param {string} type - 图层组 ID
     * @param {string} textureUrl - 该桶共享的贴图（renderLabels 已按有效贴图分组）
     * @param {Array<Object>} records - 归一化后的干净记录（无 item.opts / item.model）
     * @param {THREE.Group} group - 图层组容器
     * @param {string} fallbackTemplate - 兜底模板名
     * @returns {Object|null} 桶对象，模板缺失时退回实体路径并返回 null
     */
    createBucket(type, textureUrl, records, group, fallbackTemplate) {
        // 干净条目的 opts 完全一致（无逐条目覆盖），取首条的归一化结果即可
        const opts = records[0].opts
        const count = records.length

        const template = this.resolveTemplate(records[0].modelUrl, fallbackTemplate)
        if (!template) {
            console.warn(`[LabelRenderer] 模板解析失败（${records[0].modelUrl}），标签组 "${type}" 退回实体路径`)
            for (const record of records) {
                this.createLabel(record, group, fallbackTemplate)
            }
            return null
        }

        const bucket = {
            type,
            key: textureUrl ? `${type}~${textureUrl}` : type,  // 桶在 buckets Map 中的键
            group,
            opts,
            template,                   // flyToLabel 计算模板包围盒用
            node: null,                 // 实例内容子组（手工释放，见 disposeBucket）
            iconMeshes: [],
            ringMeshes: [],
            rippleMesh: null,
            highlightMesh: null,        // 高亮边框 InstancedMesh
            sprites: [],                // 名称牌记录，见 applyBucketTagTransform
            records: new Array(count).fill(null),
            grayArray: new Float32Array(count),
            aGrayAttributes: [],        // 各图标几何体的 aGray（共享同一个 Float32Array）
            ripplePhases: null,
            aPhaseAttribute: null,
            animEnabled: !!opts.animEnabled,
            animType: opts.animationType || 'bounce',
            labelHeight: opts.labelHeight,
            // 全桶共享 uniform：uTime 驱动涟漪，uScale 为自适应缩放倍率
            uniforms: {
                uTime: { value: 0 },
                uScale: { value: this.scaleMultiplier },
            },
            ringGray: toGrayColor(new THREE.Color(opts.ringColor)),
            templateBox: null,          // flyToLabel 用，懒计算
        }
        this.buckets.set(bucket.key, bucket)

        // 实例内容统一挂子组：removeGroup 时先整体摘除、手工释放，
        // 避免 disposeObject3D 把共享几何体（RING_GEO 等）和缓存贴图一并销毁
        const node = new THREE.Group()
        node.name = `${type}:instanced`
        node.layers.set(2)
        group.add(node)
        bucket.node = node

        // ---- 图标：模板每个 Mesh 一组实例 ----
        template.updateMatrixWorld(true)
        const templateInverse = template.matrixWorld.clone().invert()
        // 图标根变换（与实体路径 iconClone 一致）：抬到 labelHeight 后绕 X 轴平放
        const iconBase = new THREE.Matrix4()
            .makeTranslation(0, opts.labelHeight, 0)
            .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2))

        const templateMeshes = []
        template.traverse((c) => { if (c.isMesh) templateMeshes.push(c) })

        for (const mesh of templateMeshes) {
            const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
                .map((m) => m.clone())
            if (textureUrl) {
                const tex = this.loadTexture(textureUrl)
                materials.forEach((mat) => {
                    if ('map' in mat) mat.map = tex
                })
            }
            // unlit 亮度：以贴图原色为基准，≤1 不压暗，仅 >1 提亮
            const brightness = opts.emissiveBoost > 1 ? opts.emissiveBoost : 1
            materials.forEach((mat) => {
                if (mat.color) mat.color.setScalar(brightness)
                mat.toneMapped = false
                this.patchIconMaterial(mat, bucket)
            })

            // 几何体必须克隆：逐实例 attribute（aGray）挂在几何体上，
            // 不同桶实例数不同，直接复用模板几何体会互相覆盖
            const geometry = mesh.geometry.clone()
            const aGray = new THREE.InstancedBufferAttribute(bucket.grayArray, 1)
            geometry.setAttribute('aGray', aGray)
            bucket.aGrayAttributes.push(aGray)

            const im = new THREE.InstancedMesh(
                geometry,
                materials.length === 1 ? materials[0] : materials,
                count,
            )
            im.name = `label-icon:${type}`
            im.layers.set(2)
            // 实例包围球不随 shader 侧 uScale 更新，关掉剔除避免误裁
            im.frustumCulled = false
            if (bucket.animEnabled) im.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
            im.userData.bucket = bucket
            im.userData.slotStride = 1
            im.userData.ownsGeometry = true
            // mesh 在模板内的本地矩阵（含层级变换）
            im.userData.baseMatrix = iconBase.clone()
                .multiply(templateInverse.clone().multiply(mesh.matrixWorld))
            bucket.iconMeshes.push(im)
            node.add(im)
        }

        // ---- 底部圆环：共享几何体 + instanceColor（离线置灰） ----
        for (const part of RING_PARTS) {
            const material = new THREE.MeshBasicMaterial({
                color: opts.ringColor, transparent: true, opacity: part.opacity,
                side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
            })
            const im = new THREE.InstancedMesh(part.geometry, material, count)
            im.name = `label-ring:${type}`
            im.layers.set(2)
            im.frustumCulled = false
            im.userData.bucket = bucket
            im.userData.slotStride = 1
            im.userData.ownsGeometry = false  // RING_GEO 等为模块级共享几何体
            im.userData.baseMatrix = new THREE.Matrix4()
                .makeTranslation(0, part.y, 0)
                .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
            bucket.ringMeshes.push(im)
            node.add(im)
        }

        // ---- 涟漪：每标签 2 个实例（相位差 0.5），动画完全在 GPU 播放 ----
        if (opts.rippleEnabled) {
            const material = new THREE.MeshBasicMaterial({
                color: opts.ringColor, transparent: true, opacity: 0,
                side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
            })
            this.patchRippleMaterial(material, bucket)
            // aPhase 为逐实例 attribute，涟漪几何体同样每桶独立
            const geometry = RIPPLE_GEO.clone()
            bucket.ripplePhases = new Float32Array(count * 2)
            bucket.aPhaseAttribute = new THREE.InstancedBufferAttribute(bucket.ripplePhases, 1)
            geometry.setAttribute('aPhase', bucket.aPhaseAttribute)

            const im = new THREE.InstancedMesh(geometry, material, count * 2)
            im.name = `label-ripple:${type}`
            im.layers.set(2)
            im.frustumCulled = false
            im.userData.bucket = bucket
            im.userData.slotStride = 2
            im.userData.ownsGeometry = true
            bucket.rippleMesh = im
            node.add(im)
        }

        // ---- 高亮边框：每标签一个实例，通过 instanceColor alpha 控制显隐 ----
        const highlightGeo = HIGHLIGHT_GEO
        const highlightMat = new THREE.MeshBasicMaterial({
            color: opts.highlightColor,
            transparent: true,
            opacity: 0.9,
            side: THREE.DoubleSide,
            depthWrite: false,
            toneMapped: false,
        })
        const highlightIm = new THREE.InstancedMesh(highlightGeo, highlightMat, count)
        highlightIm.name = `label-highlight:${type}`
        highlightIm.layers.set(2)
        highlightIm.frustumCulled = false
        highlightIm.userData.bucket = bucket
        highlightIm.userData.slotStride = 1
        highlightIm.userData.ownsGeometry = false  // HIGHLIGHT_GEO 为模块级共享几何体
        highlightIm.userData.baseMatrix = new THREE.Matrix4()
            .makeTranslation(0, 0.01, 0)  // 略高于普通圆环
            .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
        
        // 初始化所有实例为隐藏（alpha = 0）
        const highlightColor = new THREE.Color(opts.highlightColor)
        for (let i = 0; i < count; i++) {
            highlightIm.setColorAt(i, new THREE.Color(highlightColor.r, highlightColor.g, highlightColor.b).multiplyScalar(0))
        }
        highlightIm.instanceColor.needsUpdate = true
        
        bucket.highlightMesh = highlightIm
        node.add(highlightIm)

        // ---- 逐标签填充实例 ----
        for (let slot = 0; slot < count; slot++) {
            // 归一化记录直接作为桶记录：位置/矩阵/配置都已算好，两条路径共用同一份数据
            const record = records[slot]
            const offline = !!record.status && record.status !== 'online'
            record.slot = slot
            record.phase = Math.random() * Math.PI * 2

            bucket.records[slot] = record
            bucket.grayArray[slot] = offline ? 1 : 0

            for (const im of bucket.iconMeshes) {
                im.setMatrixAt(slot, _mTmp.copy(record.containerMatrix).multiply(im.userData.baseMatrix))
            }
            for (const im of bucket.ringMeshes) {
                im.setMatrixAt(slot, _mTmp.copy(record.containerMatrix).multiply(im.userData.baseMatrix))
                im.setColorAt(slot, offline ? bucket.ringGray : _whiteColor)
            }
            if (bucket.rippleMesh) {
                for (let parity = 0; parity < 2; parity++) {
                    const idx = slot * 2 + parity
                    // 与实体路径一致：y = 0.002 + parity·0.0015，绕 X 平放
                    const local = new THREE.Matrix4()
                        .makeTranslation(0, 0.002 + parity * 0.0015, 0)
                        .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
                    bucket.rippleMesh.setMatrixAt(idx, _mTmp.copy(record.containerMatrix).multiply(local))
                    bucket.ripplePhases[idx] = parity * 0.5
                }
            }

            // ---- 名称牌（文字各异，不实例化；挂 group 随组统一释放） ----
            if (opts.showName && record.name) {
                const sprite = createNameTag(record.name, opts)
                const isSprite = !!sprite.isSprite
                const vertical = opts.nameTagOrientation !== 'horizontal'
                if (!vertical) {
                    sprite.rotation.order = 'YXZ'
                    sprite.rotation.y = THREE.MathUtils.degToRad(opts.nameTagRot)
                    sprite.rotation.x = -Math.PI / 2
                } else if (opts.nameTagRot) {
                    // Sprite 用材质旋转；3D 名称牌（Group）绕 Z 轴在自身平面内旋转
                    if (sprite.material) {
                        sprite.material.rotation = THREE.MathUtils.degToRad(opts.nameTagRot)
                    } else {
                        sprite.rotation.z = THREE.MathUtils.degToRad(opts.nameTagRot)
                    }
                }
                const tag = {
                    sprite,
                    position: record.position,
                    baseScale: opts.scale,
                    vertical,
                    // 垂直：labelHeight + nameTagHeight 抬升；水平：沿组合角水平偏移
                    lift: vertical
                        ? opts.labelHeight + opts.nameTagHeight
                        : opts.nameTagHeight,
                    rotY: THREE.MathUtils.degToRad(opts.rotation + opts.nameTagRot),
                    // Sprite 的宽高取自画布比例；3D 名称牌（Group）按等比缩放
                    baseW: (isSprite ? sprite.scale.x : 1) * opts.nameTagScale,
                    baseH: (isSprite ? sprite.scale.y : 1) * opts.nameTagScale,
                    // 垂直模式下 3D 名称牌（plaque/stacked）需要每帧面向相机
                    billboard: !isSprite && vertical,
                    roll: THREE.MathUtils.degToRad(opts.nameTagRot || 0),
                }
                sprite.traverse((c) => c.layers.set(2))
                if (sprite.userData.nameTagMaterial) {
                    this.glowNameTagMaterials.add(sprite.userData.nameTagMaterial)
                }
                bucket.sprites.push(tag)
                group.add(sprite)
                this.applyBucketTagTransform(tag, this.scaleMultiplier)
            }

            // ---- 登记统一条目，后续按 id 的操作都走 backend ----
            const entry = {
                id: record.id,
                record,
                group,
                kind: 'instanced',
                bucket,
                slot,
            }
            entry.backend = new InstancedLabelBackend(this, entry)
            this.entriesById.set(record.id, entry)
        }

        // 提交实例缓冲
        const allMeshes = [...bucket.iconMeshes, ...bucket.ringMeshes]
        if (bucket.rippleMesh) allMeshes.push(bucket.rippleMesh)
        for (const im of allMeshes) im.instanceMatrix.needsUpdate = true
        for (const attr of bucket.aGrayAttributes) attr.needsUpdate = true
        if (bucket.aPhaseAttribute) bucket.aPhaseAttribute.needsUpdate = true
        for (const im of bucket.ringMeshes) {
            if (im.instanceColor) im.instanceColor.needsUpdate = true
        }

        return bucket
    }

    /**
     * 图标材质 shader 补丁：
     * - uScale：自适应缩放倍率（uniform，倍率变化零矩阵重写）；
     * - aGray：逐实例离线置灰（贴图采样后再灰度化，保证图标颜色真正变灰）。
     * 灰度权重与实体路径 loadGrayscaleTexture 一致（Rec.601）。
     */
    patchIconMaterial(material, bucket) {
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uScale = bucket.uniforms.uScale
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', '#include <common>\nattribute float aGray;\nvarying float vGray;\nuniform float uScale;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGray = aGray;\ntransformed *= uScale;')
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', '#include <common>\nvarying float vGray;')
                // MeshBasicMaterial 中 color_fragment 位于 map_fragment 之后，
                // 在此置灰可同时覆盖贴图颜色与顶点色
                .replace('#include <color_fragment>', `#include <color_fragment>
                    float lum = dot(diffuseColor.rgb, vec3(${GRAY_LUMA.join(', ')}));
                    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(lum), vGray);`)
        }
    }

    /**
     * 涟漪材质 shader 补丁：动画完全在 GPU 播放（扩散 + 淡出 + 自适应缩放），
     * update() 不再逐实例改透明度。aPhase = 实例奇偶 × 0.5，
     * 与实体路径（两条涟漪相位差 0.5、跨标签同步）一致。
     */
    patchRippleMaterial(material, bucket) {
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = bucket.uniforms.uTime
            shader.uniforms.uScale = bucket.uniforms.uScale
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', `#include <common>
                    attribute float aPhase;
                    varying float vAlpha;
                    uniform float uTime;
                    uniform float uScale;`)
                .replace('#include <begin_vertex>', `#include <begin_vertex>
                    float rippleT = fract(uTime * ${RIPPLE_SPEED} + aPhase);
                    transformed *= (0.25 + rippleT) * ${RING_SCALE} * uScale;
                    vAlpha = 0.55 * (1.0 - rippleT) * (1.0 - rippleT);`)
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', '#include <common>\nvarying float vAlpha;')
                .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a = vAlpha;')
        }
    }

    /**
     * 实例桶名称牌位姿（无容器层级，位置/缩放直接算到场景系）。
     * @param {Object} tag - bucket.sprites 中的一项
     * @param {number} multiplier - 自适应缩放倍率
     */
    applyBucketTagTransform(tag, multiplier) {
        const s = tag.baseScale * multiplier
        // z 轴同倍缩放：Sprite 无影响，3D 名称牌需要保持厚度比例
        tag.sprite.scale.set(tag.baseW * s, tag.baseH * s, tag.baseW * s)
        if (tag.vertical) {
            tag.sprite.position.set(tag.position.x, tag.position.y + tag.lift * s, tag.position.z)
        } else {
            tag.sprite.position.set(
                tag.position.x + Math.sin(tag.rotY) * tag.lift * s,
                tag.position.y,
                tag.position.z + Math.cos(tag.rotY) * tag.lift * s,
            )
        }
    }

    /** 实例桶每帧更新：uTime 推进涟漪 + 弹跳/旋转动画重写图标实例矩阵 */
    updateBuckets(elapsedTime) {
        if (this.buckets.size === 0) return
        for (const bucket of this.buckets.values()) {
            bucket.uniforms.uTime.value = elapsedTime

            if (!bucket.animEnabled) continue
            const type = bucket.animType
            const doBounce = type === 'bounce' || type === 'both'
            const doSpin = type === 'rotate' || type === 'both'
            if (!doBounce && !doSpin) continue

            for (const record of bucket.records) {
                if (!record) continue
                const y = bucket.labelHeight
                    + (doBounce ? BOUNCE_AMPLITUDE * Math.sin(BOUNCE_SPEED * elapsedTime + record.phase) : 0)
                // 与实体路径一致：Euler(-π/2, 0, spin, 'XYZ')
                _quat.setFromEuler(_euler.set(-Math.PI / 2, 0, doSpin ? ROTATION_SPEED * elapsedTime : 0))
                _mIcon.compose(_vTmp.set(0, y, 0), _quat, _oneVec)
                for (const im of bucket.iconMeshes) {
                    _mTmp.multiplyMatrices(record.containerMatrix, _mIcon).multiply(im.userData.baseMatrix)
                    im.setMatrixAt(record.slot, _mTmp)
                }
            }
            for (const im of bucket.iconMeshes) {
                im.instanceMatrix.needsUpdate = true
            }
        }
    }

    /**
     * 运行时切换标签状态（如设备上下线）。
     * 实体路径：贴图换灰度/原图 + 圆环/涟漪变色；
     * 实例桶：写 aGray / instanceColor，一次 attribute 上传即生效。
     * @param {number|string} id - 标签 ID
     * @param {string} status - 'online' | 'offline'（非 online 值均按离线置灰）
     * @returns {boolean} 是否找到并更新
     */
    setLabelStatus(id, status) {
        const entry = this.entriesById.get(id)
        if (!entry) {
            console.warn(`[LabelRenderer] 未找到 ID=${id} 的标签，状态未更新`)
            return false
        }
        entry.backend.setStatus(status)
        return true
    }

    /**
     * 释放实例桶：手工处置——桶私有几何体/材质可弃，
     * 共享几何体与缓存贴图保留（不走 disposeObject3D，它会连带销毁这两者）。
     * 名称牌 Sprite 留在 group 上，随组统一释放。
     */
    disposeBucket(bucket) {
        if (bucket.node?.parent) bucket.node.parent.remove(bucket.node)
        const meshes = [...bucket.iconMeshes, ...bucket.ringMeshes]
        if (bucket.rippleMesh) meshes.push(bucket.rippleMesh)
        // 高亮网格此前漏在释放清单外（几何体共享、材质私有），会随桶泄漏
        if (bucket.highlightMesh) meshes.push(bucket.highlightMesh)
        for (const im of meshes) {
            const mats = Array.isArray(im.material) ? im.material : [im.material]
            for (const mat of mats) mat.dispose()  // mat.dispose 不释放纹理，缓存贴图得以幸存
            if (im.userData.ownsGeometry) im.geometry.dispose()
            im.dispose()
        }
        // 桶内标签条目一并注销，避免 entriesById 残留悬空 backend
        for (const [id, entry] of this.entriesById) {
            if (entry.bucket === bucket) this.entriesById.delete(id)
        }
        bucket.sprites.length = 0
        this.buckets.delete(bucket.key)
    }

    // ========== 图层管理 ==========

    /**
     * 设置图层组可见性。
     * @param {string} type - 图层组 ID
     * @param {boolean} visible - 是否可见
     */
    setGroupVisible(type, visible) {
        // groups 以 type 为键，每个 type 只有一个组；可见性由 Three.js 自动向下继承，
        // 无需逐标签/逐 InstancedMesh 设置（此前逐个设置还在恢复显示时覆盖了子节点自身状态）
        const group = this.groups.get(type)
        if (!group) {
            console.warn(`[LabelRenderer] No groups found for type: ${type}`)
            return
        }
        group.visible = visible
    }

    /**
     * 移除图层组。
     * @param {string|string[]|null} type - 图层组 ID、ID 数组，null 则移除全部
     */
    removeGroup(type) {
        const removeOne = (t) => {
            // 实例桶先摘除并手工释放（同 type 可能因贴图不同存在多个桶）
            for (const bucket of [...this.buckets.values()]) {
                if (bucket.type === t) this.disposeBucket(bucket)
            }

            const group = this.groups.get(t)
            if (!group) return

            // 注销该组的实体标签条目，并从逐帧遍历列表移除
            for (const [id, entry] of this.entriesById) {
                if (entry.group !== group) continue
                this.entriesById.delete(id)
                if (entry.container) {
                    const i = this.labels.indexOf(entry.container)
                    if (i !== -1) this.labels.splice(i, 1)
                }
            }

            this.root.remove(group)
            // glow 名称牌材质随组释放前先解除动画引用
            group.traverse((c) => {
                const mat = c.userData?.nameTagMaterial
                if (mat) this.glowNameTagMaterials.delete(mat)
            })
            disposeObject3D(group)
            this.groups.delete(t)
        }

        if (type == null) {
            const keys = [...this.groups.keys()]
            for (const key of keys) removeOne(key)
            return
        }
        const types = Array.isArray(type) ? type : [type]
        for (const t of types) removeOne(t)
    }

    // ========== 动画更新 ==========

    /**
     * 让 3D 名称牌（plaque / stacked）在水平方向上正对相机（Y 轴 billboard）。
     * 只按相机在水平面（XZ）的方向绕 Y 轴偏航，不跟随相机俯仰/滚转，标签始终保持竖直；
     * 叠加平面内滚转（nameTagRot）后，再抵消父节点旋转换成局部四元数。
     */
    faceNameTagToCamera(nameTag, roll, camera) {
        if (!nameTag.parent) return
        nameTag.getWorldPosition(_tagPos)
        camera.getWorldPosition(_camPos)
        const dx = _camPos.x - _tagPos.x
        const dz = _camPos.z - _tagPos.z
        // 相机几乎位于标签正上/正下方时保持上一帧朝向，避免偏航角抖动
        if (dx * dx + dz * dz < 1e-8) return
        const yaw = Math.atan2(dx, dz)
        _faceQuat.setFromAxisAngle(_yAxis, yaw)
        if (roll) _faceQuat.multiply(_rollQuat.setFromAxisAngle(_zAxis, roll))
        nameTag.parent.getWorldQuaternion(_parentQuat)
        nameTag.quaternion.copy(_parentQuat.invert()).multiply(_faceQuat)
    }

    /** 每帧刷新所有需要 billboard 的名称牌朝向 */
    updateBillboards(camera) {
        for (const container of this.labels) {
            if (!container.visible) continue
            if (container.parent && !container.parent.visible) continue
            const anim = container.userData._anim
            if (anim?.nameTag) {
                this.faceNameTagToCamera(anim.nameTag, anim.nameTagRoll, camera)
            }
        }
        for (const bucket of this.buckets.values()) {
            if (bucket.group && !bucket.group.visible) continue
            for (const tag of bucket.sprites) {
                if (tag.billboard) this.faceNameTagToCamera(tag.sprite, tag.roll, camera)
            }
        }
    }

    update(elapsedTime) {
        const delta = elapsedTime - this.prevTime
        this.prevTime = elapsedTime

        // ---- glow 名称牌呼吸动画（与参考实现一致） ----
        if (this.glowNameTagMaterials.size > 0) {
            const opacity = 0.82 + 0.18 * Math.sin(elapsedTime * 2.2)
            for (const mat of this.glowNameTagMaterials) mat.opacity = opacity
        }

        // ---- 自适应缩放：根据相机距离动态调整标签大小 ----
        const camera = this.deps.getCamera?.()
        // 3D 名称牌 billboard 必须每帧执行，放在自适应缩放的提前 return 之前
        if (camera) this.updateBillboards(camera)
        const hasAnyLabel = this.labels.length > 0 || this.buckets.size > 0
        if (camera && hasAnyLabel) {
            // 计算相机到场景中心的距离
            const camPos = camera.position
            const currentDistance = camPos.distanceTo(this._sceneCenter)

            // 跳过前 N 帧，等相机飞到位后再捕获参考距离
            if (this._skipFrames > 0) {
                this._skipFrames--
            } else if (this.referenceDistance === 0) {
                // 首次捕获参考距离
                this.referenceDistance = currentDistance
            }

            // 除零保护：参考距离为 0 时不缩放
            if (this.referenceDistance <= 0) {
                return
            }

            // 计算目标缩放倍率并平滑插值
            const targetMultiplier = Math.max(
                ADAPTIVE_MIN_SCALE,
                Math.min(ADAPTIVE_MAX_SCALE, currentDistance / this.referenceDistance),
            )
            this.scaleMultiplier += (targetMultiplier - this.scaleMultiplier) * ADAPTIVE_LERP

            // epsilon 门限：倍率几乎不变时跳过全部写入，
            // 收敛后不再每帧全量 scale.set / uniform 上传 / 名称牌重算
            if (Math.abs(this.scaleMultiplier - this._appliedMultiplier) > ADAPTIVE_EPSILON) {
                this._appliedMultiplier = this.scaleMultiplier
                for (const c of this.labels) {
                    const baseScale = c.userData.baseScale
                    if (baseScale) {
                        const s = baseScale * this.scaleMultiplier
                        c.scale.set(s, s, s)
                    }
                }
                for (const bucket of this.buckets.values()) {
                    bucket.uniforms.uScale.value = this.scaleMultiplier
                    for (const tag of bucket.sprites) {
                        this.applyBucketTagTransform(tag, this.scaleMultiplier)
                    }
                }
            }
        }

        for (const container of this.labels) {
            // 可见性：容器自身 + 所属图层组（直接检查 parent.visible，O(1)）
            if (!container.visible) continue
            if (container.parent && !container.parent.visible) continue

            const anim = container.userData._anim
            if (!anim) continue

            // ---- 涟漪 ----
            if (anim.rippleEnabled) {
                const ripples = anim.ripples
                for (let i = 0, len = ripples.length; i < len; i++) {
                    const rip = ripples[i]
                    const t = (elapsedTime * RIPPLE_SPEED + rip.userData.ripplePhase) % 1
                    rip.scale.setScalar((0.25 + t) * rip.userData.baseScale)
                    rip.material.opacity = 0.55 * (1 - t) * (1 - t)
                }
            }

            // ---- 弹跳 / 旋转 ----
            if (!anim.animEnabled) continue

            const icon = anim.icon
            const type = anim.animType

            if (type === 'bounce' || type === 'both') {
                icon.position.y =
                    anim.labelHeight +
                    BOUNCE_AMPLITUDE * Math.sin(BOUNCE_SPEED * elapsedTime + anim.phase)
            }
            if (type === 'rotate' || type === 'both') {
                icon.rotation.z += ROTATION_SPEED * delta
            }
        }

        // 实例桶：uTime 推进涟漪，弹跳/旋转动画重写图标实例矩阵
        this.updateBuckets(elapsedTime)
    }

    // ========== 拾取 ==========

    /**
     * 用归一化设备坐标（NDC）对标签做射线拾取。
     * 实例桶命中通过 instanceId + slotStride 映射回槽位；
     * 两条路径最终都通过 entriesById 转换成同一种返回结构。
     * @param {THREE.Camera} camera
     * @param {THREE.Vector2} ndc
     * @returns {{ id, name, longitude, latitude, altitude, status, position: THREE.Vector3, container: THREE.Group|null, autoFlyOnClick: boolean, pointerEvents: boolean } | null}
     */
    pick(camera, ndc) {
        if (this.entriesById.size === 0) return null
        this.raycaster.setFromCamera(ndc, camera)
        // 收集实体标签下的 Mesh + 实例桶的 InstancedMesh
        const meshes = []
        for (const c of this.labels) {
            // 组级显隐不反映在子节点的 visible 上，这里要连同父组一起判断
            if (!c.visible || (c.parent && !c.parent.visible)) continue
            c.traverse((obj) => { if (obj.isMesh) meshes.push(obj) })
        }
        for (const bucket of this.buckets.values()) {
            if (!bucket.group.visible) continue
            for (const im of bucket.iconMeshes) meshes.push(im)
            for (const im of bucket.ringMeshes) meshes.push(im)
            if (bucket.rippleMesh) meshes.push(bucket.rippleMesh)
        }
        const hits = this.raycaster.intersectObjects(meshes, false)
        if (hits.length === 0) return null
        const hit = hits[0]

        // 实例命中：instanceId ÷ slotStride → 槽位 → 桶内记录
        if (hit.instanceId !== undefined && hit.object.userData?.bucket) {
            const bucket = hit.object.userData.bucket
            const slot = Math.floor(hit.instanceId / (hit.object.userData.slotStride || 1))
            const record = bucket.records[slot]
            if (!record) return null
            return this._buildPickPayload(record, record.position, null)
        }

        // 实体命中：沿命中链向上找到标签容器（带 labelId 的 Group）
        let node = hit.object
        while (node) {
            if (node.userData?.labelId !== undefined) {
                const entry = this.entriesById.get(node.userData.labelId)
                if (!entry) return null
                return this._buildPickPayload(entry.record, node.position.clone(), node)
            }
            node = node.parent
        }
        return null
    }

    /**
     * 构造统一的拾取结果（两条路径共用），
     * 事件相关配置直接取归一化记录的 opts，调用方不必再认识 userData/桶结构。
     * @private
     */
    _buildPickPayload(record, position, container) {
        return {
            ...record.source,
            id: record.id,
            name: record.name,
            longitude: record.longitude,
            latitude: record.latitude,
            altitude: record.altitude,
            status: record.status,
            position,
            container,
            autoFlyOnClick: record.opts.autoFlyOnClick === true,
            pointerEvents: record.opts.pointerEvents !== false,
        }
    }

    /**
     * 启用标签点击和悬停拾取。
     * 使用捕获阶段（capture: true）确保最先执行，可以阻止事件传播到其他监听器。
     * @param {THREE.Camera} camera
     * @param {HTMLElement} domElement
     */
    enablePicking(camera, domElement) {
        if (this.pickDomElement === domElement) return
        this.disablePicking()
        this.pickCamera = camera
        this.pickDomElement = domElement
        // 使用捕获阶段，确保在 GltfModelLoader 之前执行
        domElement.addEventListener('pointerdown', this._handlePointerDown, true)
        domElement.addEventListener('click', this._handleClick, true)
        domElement.addEventListener('pointermove', this._handlePointerMove, true)
        // 监听鼠标离开画布，确保光标能恢复
        domElement.addEventListener('mouseleave', this._handleMouseLeave, true)
    }

    /** 停止标签点击和悬停拾取 */
    disablePicking() {
        if (this.pickDomElement) {
            // 移除时也要指定 capture: true
            this.pickDomElement.removeEventListener('pointerdown', this._handlePointerDown, true)
            this.pickDomElement.removeEventListener('click', this._handleClick, true)
            this.pickDomElement.removeEventListener('pointermove', this._handlePointerMove, true)
            this.pickDomElement.removeEventListener('mouseleave', this._handleMouseLeave, true)
            // 恢复光标样式
            this._restoreCursor()
        }
        this.pickCamera = null
        this.pickDomElement = null
        this.hoveredLabelId = null
    }

    /** @private */
    _handlePointerDown = (event) => {
        this.pickPointerStart.set(event.clientX, event.clientY)
    }

    /** @private - 鼠标离开画布时恢复光标 */
    _handleMouseLeave = () => {
        // 隐藏之前悬停标签的高亮
        this._setLabelHighlight(this.hoveredLabelId, false)
        this.hoveredLabelId = null
        this._restoreCursor()
    }

    /**
     * 把鼠标事件换算成 NDC（点击与悬停共用）。
     * @private
     */
    _eventToNDC(event) {
        const rect = this.pickDomElement.getBoundingClientRect()
        return new THREE.Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1,
        )
    }

    /** @private */
    _handleClick = (event) => {
        if (!this.pickCamera || !this.pickDomElement) return
        // 拖拽不触发点击
        if (Math.hypot(event.clientX - this.pickPointerStart.x, event.clientY - this.pickPointerStart.y) > 5) return

        const info = this.pick(this.pickCamera, this._eventToNDC(event))
        if (!info) return

        // 命中标签且配置为响应事件时，阻止事件穿透：
        // 标签与 GLB 拾取监听挂在同一个 canvas 上，stopPropagation 无法阻止同元素监听，
        // 需用 stopImmediatePropagation 拦截后续的模型点击拾取
        if (info.pointerEvents) {
            event.stopImmediatePropagation()
            event.preventDefault()
        }
        // 双击识别：浏览器连击时 click.detail 递增，且需命中同一标签
        if (event.detail > 1 && this._lastClickId === info.id) {
            this._lastClickId = null
            this.deps.onLabelDblClick?.(info)
            return
        }
        this._lastClickId = info.id
        // 飞行/高亮由上层决定（见 InsBimViewer 的 label-click 处理），
        // 渲染器只负责拾取与回调，不再自己持有相机控制器
        this.deps.onLabelClick?.(info)
    }

    /** @private */
    _handlePointerMove = (event) => {
        if (!this.pickCamera || !this.pickDomElement) return

        const info = this.pick(this.pickCamera, this._eventToNDC(event))
        const currentId = info?.id ?? null

        // 悬停目标变化：离开旧标签 → 进入新标签（每次切换各触发一次）
        if (currentId !== this.hoveredLabelId) {
            const prevId = this.hoveredLabelId
            if (prevId !== null) {
                this._setLabelHighlight(prevId, false)
                this.deps.onLabelHover?.({ id: prevId, type: 'leave' })
            }
            if (info) {
                this.deps.onLabelHover?.({ ...info, type: 'enter' })
                // 仅在 pointerEvents 为 true 时显示高亮
                if (info.pointerEvents) {
                    this._setLabelHighlight(currentId, true)
                }
            }
            this.hoveredLabelId = currentId
        }

        this._updateCursor(currentId !== null, info)
    }

    /**
     * 更新鼠标光标样式。
     * @param {boolean} isOverLabel - 是否在标签上
     * @param {Object|null} labelInfo - 标签信息
     * @private
     */
    _updateCursor(isOverLabel, labelInfo) {
        if (!this.pickDomElement) return

        // 如果没有标签信息，直接恢复光标
        if (!isOverLabel || !labelInfo) {
            this._restoreCursor()
            return
        }

        // 检查标签是否响应鼠标事件（pick() 已归一化好）
        if (labelInfo.pointerEvents) {
            this.pickDomElement.style.cursor = 'pointer'
        } else {
            this._restoreCursor()
        }
    }

    /**
     * 恢复原始光标样式。
     * @private
     */
    _restoreCursor() {
        if (!this.pickDomElement) return
        // 强制恢复为默认光标（空字符串）
        this.pickDomElement.style.cursor = ''
    }

    // ========== 查询 ==========

    /**
     * 根据标签 ID 查找并飞行定位到对应 3D 标签。
     * 视角方向从 window._cameraConfig 推导，距离固定 500。
     * @param {number|string} id - 标签 ID
     * @returns {{ center: THREE.Vector3, cameraPosition: THREE.Vector3 } | null}
     */
    flyToLabel(id) {
        const FLY_DISTANCE = 500

        const calcCameraPos = (center) => {
            const cfg = window._cameraConfig
            if (cfg?.position && cfg?.target) {
                const dir = new THREE.Vector3(
                    cfg.position.x - cfg.target.x,
                    cfg.position.y - cfg.target.y,
                    cfg.position.z - cfg.target.z,
                ).normalize()
                return center.clone().addScaledVector(dir, FLY_DISTANCE)
            }
            // 无配置时回退：方位角 225°（西南），俯仰角 45°
            const az = THREE.MathUtils.degToRad(225)
            const el = THREE.MathUtils.degToRad(45)
            const h = FLY_DISTANCE * Math.cos(el)
            return new THREE.Vector3(
                center.x + h * Math.sin(az),
                center.y + FLY_DISTANCE * Math.sin(el),
                center.z + h * Math.cos(az),
            )
        }

        const entry = this.entriesById.get(id)
        if (!entry) return null
        const center = entry.backend.center()
        if (!center) return null
        return { center, cameraPosition: calcCameraPos(center) }
    }

    /**
     * 设置标签高亮边框的显隐状态。
     * @param {number|string|null} id - 标签 ID
     * @param {boolean} visible - 是否显示高亮
     * @param {boolean} [highlightAnim=false] - 高亮时是否临时开启涟漪和弹跳动画
     * @private
     */
    _setLabelHighlight(id, visible, highlightAnim = false) {
        if (id === null || id === undefined) return

        // 追踪 API 触发的高亮状态
        if (highlightAnim) {
            this._highlightedLabelId = visible ? id : null
        }

        // 两条路径的高亮细节封装在各自 backend 内
        this.entriesById.get(id)?.backend.setHighlight(visible, highlightAnim)
    }

    /**
     * 清除当前悬停的标签高亮，恢复高亮前的动画状态和光标。
     */
    clearLabelHighlight() {
        // 清除 API 高亮
        if (this._highlightedLabelId !== null) {
            this._setLabelHighlight(this._highlightedLabelId, false, true)
            this._highlightedLabelId = null
        }
        // 清除鼠标悬停高亮
        if (this.hoveredLabelId !== null) {
            this._setLabelHighlight(this.hoveredLabelId, false)
            this.hoveredLabelId = null
        }
        // 清除文本标签选中高亮
        this.setTextLabelActive(null)
        this._restoreCursor()
    }

    /**
     * 动态设置悬停标签的 renderOrder 为最大值，确保在最上层渲染。
     * @param {THREE.Group} labelGroup - 标签容器对象
     * @param {boolean} isHovered - 是否处于悬停状态
     * @private
     */
    _setHoverRenderOrder(labelGroup, isHovered) {
        if (!labelGroup) return
        
        const HOVER_RENDER_ORDER = 999999  // 悬停时的超高 renderOrder
        
        if (isHovered) {
            // 保存原始 renderOrder
            if (labelGroup.userData._originalRenderOrder === undefined) {
                labelGroup.userData._originalRenderOrder = labelGroup.renderOrder
            }
            
            // 设置为最大值
            labelGroup.renderOrder = HOVER_RENDER_ORDER
            
            // 同时更新所有子节点的 renderOrder
            labelGroup.traverse((child) => {
                if (child.renderOrder !== undefined) {
                    child.renderOrder = HOVER_RENDER_ORDER
                }
            })
        } else {
            // 恢复原始 renderOrder
            const originalOrder = labelGroup.userData._originalRenderOrder
            if (originalOrder !== undefined) {
                labelGroup.renderOrder = originalOrder
                
                labelGroup.traverse((child) => {
                    if (child.renderOrder !== undefined) {
                        child.renderOrder = originalOrder
                    }
                })
                
                // 清除缓存
                delete labelGroup.userData._originalRenderOrder
            }
        }
    }

    /**
     * 调整图标 unlit 亮度（用于悬停高亮）。
     * Basic 材质没有 emissive，通过 color 乘子提亮，只改变亮度不改变色相。
     * @param {THREE.Group} labelGroup - 标签容器对象
     * @param {boolean} enabled - 是否启用增强
     * @param {number} boostFactor - 亮度增强倍数
     * @private
     */
    _setIconBrightnessBoost(labelGroup, enabled, boostFactor = 1.5) {
        if (!labelGroup) return

        labelGroup.traverse((child) => {
            if (!child.isMesh || !child.material) return
            const materials = Array.isArray(child.material) ? child.material : [child.material]

            for (const material of materials) {
                const base = _iconBaseColors.get(material)
                if (!base || !material.color) continue
                if (enabled) {
                    material.color.copy(base).multiplyScalar(boostFactor)
                } else {
                    material.color.copy(base)
                }
            }
        })
    }

    // ========== 文本标签（转发） ==========
    // 文本标签（CSS2D/DOM）是独立职责，实现在 TextLabelRenderer。
    // 这层转发保持 getLabelRenderer() 的对外契约不变。

    /** 批量渲染文本标签 */
    renderTextLabels(config) {
        this.textLabelRenderer.render(config)
    }

    /** 移除指定文本标签 */
    removeTextLabels(ids) {
        this.textLabelRenderer.remove(ids)
    }

    /** 移除所有文本标签 */
    clearTextLabels() {
        this.textLabelRenderer.clear()
    }

    /**
     * 控制文本标签显隐。
     * @returns {boolean} 是否找到
     */
    setTextLabelVisible(id, visible) {
        return this.textLabelRenderer.setVisible(id, visible)
    }

    /** 飞行定位到文本标签 */
    flyToTextLabel(id) {
        return this.textLabelRenderer.flyTo(id)
    }

    /** 设置文本标签激活态（与 :hover 同效果） */
    setTextLabelActive(id) {
        this.textLabelRenderer.setActive(id)
    }

    /** 根据相机位置更新文本标签可见性（labelMaxDistance 控制） */
    updateTextLabelVisibility(cameraPosition) {
        this.textLabelRenderer.updateVisibility(cameraPosition)
    }

    // ========== 生命周期 ==========

    dispose() {
        this.disablePicking()
        // 清理文本标签（独立渲染器）
        this.textLabelRenderer.dispose()
        // 实例桶先手工释放（共享几何体/缓存贴图不能走 disposeObject3D）
        for (const bucket of [...this.buckets.values()]) this.disposeBucket(bucket)
        for (const [, group] of this.groups) disposeObject3D(group)
        this.groups.clear()
        this.labels = []
        this.entriesById.clear()
        this.glowNameTagMaterials.clear()

        // 释放图标模板缓存（GLB 场景 / 克隆节点）。clone 与 sceneRoot 共享 geometry/material，
        // 归并去重后统一释放，避免纯 clear 导致的 GPU 资源泄漏。
        const cachedRoots = new Set()
        for (const root of this.iconCache.values()) cachedRoots.add(root)
        for (const tpl of this.templates.values()) cachedRoots.add(tpl)
        for (const root of cachedRoots) disposeObject3D(root)
        this.templates.clear()
        this.iconCache.clear()

        // 释放贴图缓存（TextureLoader 纹理不随材质 dispose 释放，需单独释放）
        for (const tex of this.textureCache.values()) tex.dispose()
        this.textureCache.clear()
        for (const tex of this.grayTextureCache.values()) tex.dispose()
        this.grayTextureCache.clear()

        if (this.root.parent) this.root.parent.remove(this.root)
        disposeObject3D(this.root)
    }
}
