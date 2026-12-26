import * as THREE from 'three'
import { TilesRenderer } from '3d-tiles-renderer'
import { GLTFExtensionsPlugin, ReorientationPlugin } from '3d-tiles-renderer/three/plugins'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { getRenderPreset } from '../../utils/render-level'

// ========== KTX2 压缩贴图支持 ==========

/**
 * Basis Universal（KTX2）转码器资源路径。
 *
 * 使用 CDN 加载 basis_transcoder.{js,wasm}，避免本地 libs 目录增大包体积。
 * 运行时 KTX2Loader 按 URL 加载 Worker，无需打包器处理。
 */
const KTX2_TRANSCODER_PATH = './cdn/libs/basis/'

// 瓦片材质透明度应用前的原始状态缓存（WeakMap 弱引用，材质释放后自动回收）
const _tileMaterialOriginals = new WeakMap()

/**
 * GLTF loader 插件：补齐 cesiumlab（osgb2tiles 等工具）3D Tiles 的贴图解码。
 *
 * 这类 b3dm 内嵌的 glTF 把压缩贴图写成 image/ktx2 图片并被 texture.source 直接引用，
 * 却不带 KHR_texture_basisu 扩展；three 的 GLTFLoader 默认把这类图片当作普通图片解码，
 * 解码失败后贴图为 null，模型就会退化成无贴图的"白膜"。
 *
 * 该插件在 GLTFLoader 解析 texture 依赖时被优先调用，凡是图片为 image/ktx2 的贴图
 * 一律交给 KTX2Loader 解码（与 KHR_texture_basisu 官方路径走同一入口 loadTextureImage），
 * 其余普通贴图返回 null 走 three 默认逻辑，不影响 JPEG/PNG 数据源。
 */
class RawKtx2TexturePlugin {
    constructor(parser, ktx2Loader) {
        this.parser = parser
        this.ktx2Loader = ktx2Loader
        this.name = 'RawKtx2TexturePlugin'
    }

    loadTexture(textureIndex) {
        const json = this.parser.json
        const textureDef = json.textures?.[textureIndex]
        const sourceIndex = textureDef?.source
        if (sourceIndex === undefined || sourceIndex === null) return null

        const imageDef = json.images?.[sourceIndex]
        if (!imageDef) return null

        const isKtx2 =
            imageDef.mimeType === 'image/ktx2' ||
            (typeof imageDef.uri === 'string' && /\.ktx2($|\?)/i.test(imageDef.uri))
        if (!isKtx2) return null

        return this.parser.loadTextureImage(textureIndex, sourceIndex, this.ktx2Loader)
    }
}

// ========== 3D Tiles 加载管理器 ==========

/**
 * 3D Tiles 瓦片集加载管理器。
 *
 * 负责 TilesRenderer 的创建、插件注册（坐标 recenter、KTX2 贴图解码）、
 * 事件监听、图层管理与生命周期。
 *
 * 与 GltfModelLoader 对称：BimViewerController 统一管理两个加载器。
 */
export class TileModelLoader {
    /** 瓦片根容器（加入 scene） */
    root = new THREE.Group()
    /** 当前活跃的 TilesRenderer 实例列表 */
    tilesRenderers = []
    /** 首个瓦片数据源 */
    tilesetSource = null
    /** 是否有瓦片集加载完成 */
    ready = false
    /** whenReady 等待中的结束回调集合，地形清空/移除时立即结算避免调用方空等到超时 */
    _readyWaiters = new Set()

    /** 当前地形透明度 (1 = 不透明) */
    _tileOpacity = 1

    /**
     * 已被改成半透明的材质集合：按瓦片集（TilesRenderer）归组，移除数据源时可整组丢弃。
     * WeakMap 不可遍历，恢复不透明时必须靠它全量还原，
     * 否则被 LOD 隐藏（已从 group 摘除）的瓦片会永久残留半透明状态。
     */
    _tileOpacityTargets = new Map()

    /**
     * 瓦片缓存内存预算（字节，所有 TilesRenderer 共享的总量）。
     * null 表示沿用 3d-tiles-renderer 的 LRUCache 默认值（0.3GB / 0.4GB）。
     */
    _memoryBudgetBytes = null

    /** KTX2 纹理解码器 */
    ktx2Loader = null

    deps

    /**
     * @param {Object} deps
     * @param {THREE.Scene} deps.scene - 场景（root 会加入其中）
     * @param {THREE.WebGLRenderer} deps.renderer - 渲染器
     * @param {Function} deps.getCamera - 获取主相机
     * @param {Function} [deps.onTilesetLoaded] - 瓦片集加载完成回调 (radius: number, isFirst: boolean)
     * @param {Function} [deps.onTileError] - 瓦片加载错误回调 (error: Event)
     */
    constructor(deps) {
        this.deps = deps
        this.root.name = 'tileset-root'
        deps.scene.add(this.root)

        // KTX2（Basis Universal）纹理解码器：cesiumlab 等产出的 3D Tiles
        // b3dm 贴图为 image/ktx2，无解码器时贴图加载失败、模型呈白膜。
        this.ktx2Loader = new KTX2Loader()
            .setTranscoderPath(KTX2_TRANSCODER_PATH)
            .setWorkerLimit(2)
            .detectSupport(deps.renderer)
    }

    // ========== 加载 ==========

    /**
     * 设置瓦片缓存内存上限（总预算，按当前数据源数量均分）。
     *
     * 3d-tiles-renderer 的 LRUCache 默认 maxBytesSize = 0.4GB；
     * 低内存设备上不收敛容易吃满内存并触发 WebGL 上下文丢失，
     * 因此按设备内存给出预算，超过预算后由库自动卸载远处瓦片。
     *
     * @param {number} bytes - 总预算（字节）；传 null/非法值恢复库默认
     */
    setMemoryBudget(bytes) {
        this._memoryBudgetBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : null
        this._applyMemoryBudgetToAll()
    }

    /**
     * 把总预算均分到当前所有 TilesRenderer 上。
     * minBytesSize 是卸载水位（降到这里以下即停止卸载），取预算的 60%，
     * 避免贴近上限反复卸载-重载造成抖动。
     */
    _applyMemoryBudgetToAll() {
        const total = this._memoryBudgetBytes
        if (!total) return
        const count = this.tilesRenderers.length
        if (!count) return
        const perRenderer = Math.floor(total / count)
        for (const tr of this.tilesRenderers) {
            if (!tr?.lruCache) continue
            tr.lruCache.maxBytesSize = perRenderer
            tr.lruCache.minBytesSize = Math.floor(perRenderer * 0.6)
        }
    }

    /**
     * 加载 3D Tiles 场景（支持多个数据源）。
     * @param {Array<{id: string, url: string}>} sources - 数据源列表
     */
    async loadScene(sources) {
        this.clear()

        const validSources = sources.filter((item) => item.url)
        if (validSources.length === 0) {
            throw new Error('未提供可加载的 3DTiles 数据源。')
        }

        this.tilesetSource = validSources[0]
        let isFirst = true
        const boundingSphere = new THREE.Sphere()
        const camera = this.deps.getCamera()

        for (const source of validSources) {
            const tr = new TilesRenderer(source.url)
            tr.setCamera(camera)
            tr.setResolutionFromRenderer(camera, this.deps.renderer)
            // 瓦片精度由渲染档位控制：low 档放大误差、减少首屏瓦片数量
            tr.errorTarget = getRenderPreset().tileErrorTarget

            // 坐标 recenter
            tr.registerPlugin(new ReorientationPlugin({ up: '+z', recenter: true }))

            // KTX2 压缩贴图解码
            tr.registerPlugin(
                new GLTFExtensionsPlugin({
                    metadata: false,
                    rtc: false,
                    ktxLoader: this.ktx2Loader,
                    autoDispose: false,
                    plugins: [(parser) => new RawKtx2TexturePlugin(parser, this.ktx2Loader)],
                }),
            )

            // 瓦片网格分配到 Layer 0（外壳层）并启用双面渲染 + 阴影
            tr.addEventListener('load-model', ({ scene }) => {
                scene.traverse((obj) => {
                    if (obj.isMesh) {
                        obj.layers.set(0)
                        if (obj.material) {
                            obj.material.side = THREE.DoubleSide
                        }
                        obj.castShadow = true
                        obj.receiveShadow = true
                    }
                })
                // 首次加载即同步透明度
                if (this._tileOpacity < 1) {
                    this._applyTileOpacity(scene, tr)
                }
            })

            // LOD 切换时瓦片显隐变化：重新应用透明度
            tr.addEventListener('tile-visibility-change', ({ scene, visible }) => {
                if (visible && this._tileOpacity < 1 && scene) {
                    this._applyTileOpacity(scene, tr)
                }
            })

            // 根瓦片集加载完成：更新场景范围、相机裁剪面。
            // 用 load-root-tileset（而不是 load-tileset）：ReorientationPlugin 监听同一事件、
            // 且插件在 registerPlugin 时先注册，所以这里执行时 group 的 ECEF→场景变换已就绪，
            // 回调里可以直接取变换给 GLB 补做配准，不需要再延后一帧。
            tr.addEventListener('load-root-tileset', () => {
                let radius = 0
                if (tr.getBoundingSphere(boundingSphere)) {
                    radius = boundingSphere.radius
                }

                this.ready = true
                const wasFirst = isFirst
                isFirst = false

                this.deps.onTilesetLoaded?.(radius, wasFirst)
            })

            tr.addEventListener('load-tile-error', (e) => {
                this.deps.onTileError?.(e)
            })

            this.root.add(tr.group)
            tr.group.userData.sourceId = source.id
            tr.group.userData.displayName = source.name || source.id
            this.tilesRenderers.push(tr)
        }

        // 按数据源数量均分内存预算（多数据源时每个 TilesRenderer 各占一份）
        this._applyMemoryBudgetToAll()

        // 强制首个瓦片集加载 root tileset JSON，确保 ReorientationPlugin 计算出
        // ECEF→场景变换矩阵，即使 group.visible=false 也能让 GLB 地理配准使用真实变换
        const first = this.tilesRenderers[0]
        if (first && !first.root) {
            await new Promise((resolve) => {
                let settled = false
                const done = () => {
                    if (settled) return
                    settled = true
                    first.removeEventListener('load-root-tileset', done)
                    resolve()
                }
                first.addEventListener('load-root-tileset', done)
                first.update()
                setTimeout(done, 10000) // 安全超时
            })
        }
    }

    // ========== 渲染循环 / 视口 ==========

    /**
     * 每帧更新所有可见的瓦片渲染器（在渲染循环中调用）。
     */
    update() {
        for (const tr of this.tilesRenderers) {
            if (tr.group.visible) tr.update()
        }
    }

    /**
     * 视口变化时同步瓦片 SSE 分辨率。
     * @param {THREE.Camera} camera
     * @param {THREE.WebGLRenderer} renderer
     */
    resize(camera, renderer) {
        for (const tr of this.tilesRenderers) {
            tr.setResolutionFromRenderer(camera, renderer)
        }
    }

    // ========== 图层管理 ==========

    /**
     * 设置指定瓦片图层的显隐。
     * @param {string} sourceId - 数据源 ID
     * @param {boolean} visible - 是否可见
     */
    setLayerVisible(sourceId, visible) {
        for (const tr of this.tilesRenderers) {
            if (tr.group.userData.sourceId === sourceId) {
                tr.group.visible = visible
                break
            }
        }
    }

    /**
     * 根据来源 ID 飞行定位到指定瓦片集。
     * @param {string} sourceId - 数据源 ID
     * @param {Function} flyToFn - 飞行函数 (box: THREE.Box3, duration: number)
     * @param {number} [duration=3000] - 飞行动画时长（毫秒）
     * @returns {boolean} 是否找到并飞行
     */
    flyToById(sourceId, flyToFn, duration = 5000) {
        const box = new THREE.Box3()
        for (const tr of this.tilesRenderers) {
            if (tr.group.userData.sourceId === sourceId) {
                if (tr.getBoundingBox(box)) {
                    // getBoundingBox 返回的是 group 局部空间的包围盒，
                    // 需要通过 group 的世界矩阵转换到场景坐标系
                    tr.group.updateMatrixWorld(true)
                    box.applyMatrix4(tr.group.matrixWorld)
                    flyToFn(box, duration)
                    return true
                }
                break
            }
        }
        return false
    }

    // ========== 状态查询 ==========

    /**
     * 获取首个瓦片渲染器的 group.matrixWorld（ECEF → 场景坐标变换矩阵）。
     * 用于 GLB 地理配准。
     *
     * 仅当 root tileset 已加载（ReorientationPlugin 已计算变换）时返回有效矩阵；
     * 否则返回 null，调用方应回退到基于 geoInfo 的变换（createEcefToSceneFromGeoInfo）。
     * @returns {THREE.Matrix4|null}
     */
    getFirstTransform() {
        const first = this.tilesRenderers[0]
        if (!first || !first.root) return null
        const group = first.group
        group.updateMatrixWorld(true)
        return group.matrixWorld.clone()
    }

    /**
     * 等待地形瓦片集根节点就绪。
     * 每 100ms 轮询检测，默认 30s 超时。
     * @param {number} [timeout=30000]
     * @returns {Promise<void>}
     */
    whenReady(timeout = 30000) {
        if (this.tilesRenderers.length === 0) {
            console.warn('[TileModelLoader] 未加载地形瓦片集，无法进行地理配准。')
            return Promise.resolve()
        }

        const isReady = () =>
            this.ready || this.tilesRenderers.some((tr) => Boolean(tr.root))
        if (isReady()) return Promise.resolve()

        return new Promise((resolve) => {
            let timerId = null
            let timeoutId = null
            const finish = () => {
                if (!this._readyWaiters.delete(finish)) return
                if (timerId !== null) window.clearInterval(timerId)
                if (timeoutId !== null) window.clearTimeout(timeoutId)
                resolve()
            }
            this._readyWaiters.add(finish)
            timerId = window.setInterval(() => {
                if (isReady()) finish()
            }, 100)
            timeoutId = window.setTimeout(finish, timeout)
        })
    }

    /** 立即结算所有 whenReady 等待者（地形被清空或移除时调用） */
    _resolveReadyWaiters() {
        for (const finish of [...this._readyWaiters]) finish()
    }

    // ========== 透明度控制 ==========

    /**
     * 将当前透明度应用到指定场景的所有 mesh（仅在透明度 < 1 时调用）。
     * @param {THREE.Object3D} root
     * @param {TilesRenderer} renderer - 所属瓦片集，用于按数据源归组，移除时可整组清理
     */
    _applyTileOpacity(root, renderer) {
        const opacity = this._tileOpacity
        let targets = this._tileOpacityTargets.get(renderer)
        if (!targets) {
            targets = new Set()
            this._tileOpacityTargets.set(renderer, targets)
        }
        root.traverse((obj) => {
            if (obj.isMesh && obj.material) {
                const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
                for (const m of mats) {
                    // 首次记录原始透明状态，恢复不透明时据此还原，避免把玻璃等原本透明的材质强制改回不透明
                    if (!_tileMaterialOriginals.has(m)) {
                        _tileMaterialOriginals.set(m, {
                            transparent: m.transparent,
                            opacity: m.opacity,
                            depthWrite: m.depthWrite,
                        })
                    }
                    targets.add(m)
                    m.transparent = true
                    m.opacity = opacity
                    // 保留深度写入：地形自身前后坡、瓦片裙边在屏幕空间重叠时，
                    // 若关闭深度写入会逐层叠加 alpha，导致深浅随地貌/瓦片变化
                    m.depthWrite = true
                    m.needsUpdate = true
                }
            }
        })
    }

    /**
     * 全量还原所有被改过透明度的材质（内部方法）。
     * 不依赖场景遍历，被 LOD 隐藏、暂时不在 group 里的瓦片也能正确恢复。
     */
    _restoreTileOpacity() {
        for (const targets of this._tileOpacityTargets.values()) {
            for (const m of targets) {
                const o = _tileMaterialOriginals.get(m)
                if (!o) continue
                m.transparent = o.transparent
                m.opacity = o.opacity
                m.depthWrite = o.depthWrite
                m.needsUpdate = true
                // 还原后删除快照，下次改透明度时重新捕获当前（已还原）的值
                _tileMaterialOriginals.delete(m)
            }
        }
        this._tileOpacityTargets.clear()
    }

    /**
     * 获取当前地形瓦片透明度（1 = 不透明）。
     * @returns {number}
     */
    getTilesOpacity() {
        return this._tileOpacity
    }

    /**
     * 设置所有地形瓦片的透明度。
     * 透明度 < 1 时对当前可见瓦片生效，LOD 新显示的瓦片通过 tile-visibility-change 事件同步；
     * 恢复 1 时按材质集合全量还原，不依赖场景遍历。
     * @param {number} opacity - 0~1，1 为完全不透明，0 为完全透明
     */
    setTilesOpacity(opacity) {
        this._tileOpacity = opacity
        // 恢复不透明必须走材质集合全量还原：
        // 被 LOD 隐藏的瓦片已从 group 摘除，遍历 group 碰不到它们，
        // 那些材质会永久残留上次的半透明值，重新显示时出现深浅不一的残影
        if (opacity >= 1) {
            this._restoreTileOpacity()
            return
        }
        for (const tr of this.tilesRenderers) {
            this._applyTileOpacity(tr.group, tr)
        }
    }

    // ========== 生命周期 ==========

    /** 释放并移除所有瓦片渲染器 */
    clear() {
        const camera = this.deps.getCamera()
        for (const tr of this.tilesRenderers) {
            tr.deleteCamera(camera)
            this.root.remove(tr.group)
            tr.dispose()
        }
        this.tilesRenderers = []
        this.tilesetSource = null
        this.ready = false
        // 材质已随渲染器释放，清掉强引用集合避免泄漏
        this._tileOpacityTargets.clear()
        // 地形已清空，立即结束等待中的 whenReady，避免剩余轮询/超时定时器与调用方空等
        this._resolveReadyWaiters()
    }

    /**
     * 根据来源 ID 移除指定的瓦片集。
     * @param {string} sourceId - 数据源 ID（加载时传入的 id）
     * @returns {boolean} 是否成功移除
     */
    removeById(sourceId) {
        const camera = this.deps.getCamera()
        const idx = this.tilesRenderers.findIndex(
            (tr) => tr.group.userData.sourceId === sourceId,
        )
        if (idx === -1) return false
        const tr = this.tilesRenderers[idx]
        tr.deleteCamera(camera)
        this.root.remove(tr.group)
        tr.dispose()
        this.tilesRenderers.splice(idx, 1)
        // 材质已随 dispose 释放，丢弃该数据源的透明度目标，避免集合长期持有已释放材质
        this._dropOpacityTargets(tr)
        // 删掉最后一个数据源后地形已不存在，复位就绪标记与首个数据源记录
        if (this.tilesRenderers.length === 0) {
            this.ready = false
            this.tilesetSource = null
            this._resolveReadyWaiters()
        }
        // 预算按剩余数据源重新均分，否则剩余渲染器仍沿用删除前的份额
        this._applyMemoryBudgetToAll()
        return true
    }

    /** 丢弃某个瓦片集的透明度目标集合（材质已释放，无需再还原） */
    _dropOpacityTargets(renderer) {
        const targets = this._tileOpacityTargets.get(renderer)
        if (!targets) return
        for (const m of targets) _tileMaterialOriginals.delete(m)
        this._tileOpacityTargets.delete(renderer)
    }

    /** 释放全部资源（含 KTX2 解码器） */
    dispose() {
        this.clear()
        this.ktx2Loader?.dispose()
        this.ktx2Loader = null
    }
}
