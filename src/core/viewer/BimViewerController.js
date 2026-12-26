import * as THREE from "three";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { disposeObject3D } from "../../utils/three-dispose";
import { getRenderPreset, resolveTileBudgetBytes, getDeviceMemoryGB } from "../../utils/render-level.js";
import { EnvironmentManager } from "./EnvironmentManager";
import { CameraManager } from "./CameraManager";
import { GltfModelLoader } from "../loaders/GltfModelLoader";
import { TileModelLoader } from "../loaders/TileModelLoader";
import { DomLabelRenderer } from "../loaders/label/DomLabelRenderer";
import { LabelRenderer } from "../loaders/label/LabelRenderer";
import { GeoJsonRenderer } from "../loaders/GeoJsonRenderer";
import sceneConfig from "../../config/scene-config";
const reg = /_\d+$/ // 去掉_1这样的后缀
/**
 * 全局描边专用图层。
 *
 * 独立于模型层（0=3D Tiles 外壳，1=GLB）和标签层（2），
 * 使 OutlinePass 的选中描边相机可以明确排除它：
 * 否则与模型表面共面的全局描边线条会写入 OutlinePass 的深度缓冲，
 * 在选中部件的掩码上打出孔洞，表现为整个模型被一层白色描边覆盖。
 */
const GLOBAL_OUTLINE_LAYER = 3;

/**
 * BIM 查看器控制器。
 *
 * 统一管理场景环境（天空/光照）、3D Tiles 瓦片集加载、相机/飞行/聚焦、
 * 双相机渲染循环、视口自适应和生命周期。
 */
export class BimViewerController {
    // ---- Three.js 核心对象 ----
    scene = new THREE.Scene();
    /** 渲染档位预设（依据 URL 参数 renderLevel，缺省 medium） */
    renderPreset = getRenderPreset();
    renderer = new THREE.WebGLRenderer({
        // 抗锯齿由渲染档位控制（low 档关闭以降低带宽与显存开销）
        antialias: this.renderPreset.antialias,
        alpha: true,
        // 不指定 powerPreference：默认让浏览器自行选择适配器。
        // 此前固定 "low-power" 会让双显卡笔记本可能落到核显，反而拖慢纹理上传。
        stencil: false,      // 禁用模板缓冲
        depth: true,         // 保留深度缓冲(必需)
        preserveDrawingBuffer: false,  // 不保留绘制缓冲(降低内存)
    });
    gltfModelLoader;
    resizeObserver = new ResizeObserver(() => this.handleResize());

    // ---- CSS2D 标注渲染器 ----
    css2dRenderer = new CSS2DRenderer();
    /** DOM 标注管理器 */
    domLabelRenderer = new DomLabelRenderer(this.scene)

    // ---- 相机管理 ----
    cameraManager;

    // ---- 环境管理 ----
    environment;

    // ---- 3D Tiles 加载管理器 ----
    tileModelLoader;

    // ---- 3D 标签渲染器 ----
    labelRenderer;

    // ---- GeoJSON 渲染器 ----
    geoJsonRenderer;

    // ---- 动画时钟（标签涟漪/弹跳用） ----
    labelClock = new THREE.Clock(false);

    // ---- 双相机透视：Layer 0 外壳（3D Tiles）/ Layer 1 内部（GLB） ----
    camInner = new THREE.PerspectiveCamera(45, 1, 1, 1e7);
    rtInner = new THREE.WebGLRenderTarget(1, 1);
    /**
     * 双透 + 泛光：三步合成后的离屏目标。
     * 用 HalfFloat 保留 HDR 亮度，供 Bloom 的亮度阈值使用；
     * 仅在「双透 + 泛光」同时开启时使用。
     */
    rtDualMain = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    sceneOverlay = new THREE.Scene();
    camOrtho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);

    // ---- 其他状态 ----
    container = null;
    /** 场景范围（root 加载后由包围球得出），供相机聚焦与点位贴地回退 */
    sceneBounds = new THREE.Box3();
    animationFrameId = 0;
    /** 是否暂停渲染循环 */
    _isLoopPaused = false
    /** 是否启用双相机透视渲染（默认开启：GLB 透明叠加在 3D Tiles 外壳上） */
    dualPass = false;

    // ---- 全局描边（EdgesGeometry 边线覆盖层，仅对 GLB 模型生效） ----
    _globalOutlineGroup = null;
    _globalOutlineEnabled = false;
    _globalOutlineConfig = {
        color: "#ffffff",
        threshold: 35,
        opacity: 0.5,
    };

    // ---- 遮挡白边（地图配准专用：地形遮挡的 BIM 部分绘制白色轮廓） ----
    _occludedSilhouetteEnabled = false;
    _occludedMeshCache = null;

    /**
     * @param {Object} [callbacks={}]
     * @param {Function} [callbacks.onGltfPick] - 点击 GLB 模型部件时的回调
     * @param {Function} [callbacks.onLabelClick] - 点击 3D 标签时的回调
     * @param {Function} [callbacks.onLabelDblClick] - 双击标签（3D 标签或文本标签）时的回调
     */
    constructor(callbacks = {}) {
        // 环境管理器
        this.environment = new EnvironmentManager(this.scene, this.renderer);

        // 相机管理器：统一管理相机、轨道控制、飞行、聚焦
        this.cameraManager = new CameraManager(this.renderer.domElement);

        // 将相机/控制器传给环境管理器（灯光拖拽辅助线 + 后处理需要）
        this.environment.camera = this.cameraManager.camera;
        this.environment.controls = this.cameraManager.controls;

        // 3D Tiles 加载管理器
        this.tileModelLoader = new TileModelLoader({
            scene: this.scene,
            renderer: this.renderer,
            getCamera: () => this.cameraManager.camera,
            onTilesetLoaded: (radius, isFirst) => {
                // 地形 ECEF→场景变换已就绪（TileModelLoader 监听 load-root-tileset，
                // 晚于 ReorientationPlugin 写入 group.matrix）：
                // 把之前因变换不可用而用回退矩阵临时定位的 GLB 重新配准。
                this.gltfModelLoader?.reapplyPendingGeoReference?.()

                // 更新场景范围
                if (radius > 0) {
                    this.sceneBounds.setFromCenterAndSize(
                        new THREE.Vector3(0, 0, 0),
                        new THREE.Vector3(radius * 2, radius * 2, radius * 2),
                    );
                    const cam = this.cameraManager.camera;
                    cam.near = Math.max(radius * 0.0001, 0.01);
                    cam.far = radius * 10;
                    cam.updateProjectionMatrix();
                    this.cameraManager.controls.minDistance = radius * 0.01;
                    this.cameraManager.controls.maxDistance = radius * 3;
                    this.cameraManager.controls.update();
                }
                // 只在首次 tileset 加载完成时自动定位相机
                if (!isFirst) return;
                const cameraCfg = sceneConfig?.cameraConfig;
                if (cameraCfg) {
                    this.applyCameraConfig(cameraCfg);
                } else if (
                    !this.cameraManager.isViewSettled() &&
                    !this.sceneBounds.isEmpty()
                ) {
                    const box = new THREE.Box3().copy(this.sceneBounds);
                    const gltfBox = new THREE.Box3().setFromObject(
                        this.gltfModelLoader.root,
                    );
                    if (!gltfBox.isEmpty()) box.union(gltfBox);
                    this.cameraManager.fitToBox(box);
                }
            },
            onTileError: (e) => {
                console.warn("[BimViewerController] 瓦片加载错误:", e);
            },
        });

        // 按渲染档位 + 设备内存确定瓦片缓存上限
        const tileBudget = resolveTileBudgetBytes(this.renderPreset);
        this.tileModelLoader.setMemoryBudget(tileBudget);
        const memoryText = getDeviceMemoryGB();
        console.info(
            `[BimViewer] 渲染档位 ${this.renderPreset.level}` +
            `（瓦片缓存 ${(tileBudget / 1024 / 1024).toFixed(0)}MB，` +
            `设备内存 ${memoryText != null ? `${memoryText}GB` : '未上报（HTTP 或浏览器不支持）'}，` +
            `目标分辨率 ${this.renderPreset.pixelRatio}x，` +
            `抗锯齿 ${this.renderPreset.antialias ? '开' : '关'}，` +
            `阴影 ${this.renderPreset.shadows ? '开' : '关'}）`,
        );

        // GLTF/GLB 模型加载器：维护独立的 gltf-root 容器组
        this.gltfModelLoader = new GltfModelLoader({
            scene: this.scene,
            renderer: this.renderer,
            getEcefToSceneTransform: () => this.getEcefToSceneTransform(),
            whenTerrainReady: () => this.tileModelLoader.whenReady(),
            onPick: (info, position) => {
                // 只去除末尾的 _数字 后缀（如 _1、_2、_100），保留其他下划线,
                // 引水工程_1或引水工程_2模型被点击后都响应为引水工程这个pbs节点被点击
                callbacks.onGltfPick?.({ ...info, structureName: info?.name?.replace(reg, '') ?? info?.name }, position);
            },
            onRequestFitCamera: () => {
                // 无 3D Tiles 时，GLB 加载完自动聚焦到模型上
                if (this.tileModelLoader.ready) return;
                const box = new THREE.Box3().setFromObject(this.gltfModelLoader.root);
                if (!box.isEmpty()) {
                    this.cameraManager.fitToBox(box);
                }
            },
            onFlyTo: (target, distance, duration) => {
                // 将计算好的观察距离转换为 flyTo 的 markerScale 参数
                this.cameraManager.flyTo(target, distance / 12, duration);
            },
        });

        // 3D 标签渲染器
        this.labelRenderer = new LabelRenderer({
            scene: this.scene,
            getCamera: () => this.cameraManager.camera,
            getEcefToSceneTransform: () => this.getEcefToSceneTransform(),
            whenTerrainReady: () => this.tileModelLoader.whenReady(),
            onLabelClick: (info) => {
                callbacks.onLabelClick?.(info);
            },
            onLabelDblClick: (info) => {
                callbacks.onLabelDblClick?.(info);
            },
            onLabelHover: (info) => {
                callbacks.onLabelHover?.(info);
            },
        });

        // GeoJSON 渲染器
        this.geoJsonRenderer = new GeoJsonRenderer({
            scene: this.scene,
            renderer: this.renderer,
            getEcefToSceneTransform: () => this.getEcefToSceneTransform(),
            getTilesRoot: () => this.tileModelLoader.root,
            getCameraManager: () => this.cameraManager,
        });

        // ---- 双相机透视基础设施 ----
        if (this.dualPass) {
            // 双透模式：主相机只看 Layer 0（外壳），GLB 在 Layer 1（内部）
            this.cameraManager.camera.layers.set(0);
        } else {
            // 单层模式：主相机看全部 Layer，GLB 也放在 Layer 0
            this.cameraManager.camera.layers.enable(1);
            // 全局描边在独立图层，单层模式下由主相机直接渲染
            this.cameraManager.camera.layers.enable(GLOBAL_OUTLINE_LAYER);
            this.gltfModelLoader.currentLayer = 0;
        }
        // 内相机渲染 GLB（Layer 1）+ 全局描边（Layer 3），
        // 双透模式下描边随 GLB 一起渲染并叠加到外壳上
        this.camInner.layers.set(1);
        this.camInner.layers.enable(GLOBAL_OUTLINE_LAYER);
        this.rtInner.texture.colorSpace = THREE.SRGBColorSpace;

        // 全屏面片 + 正交场景：把内部渲染纹理叠加到屏幕顶层
        const quadMat = new THREE.MeshBasicMaterial({
            map: this.rtInner.texture,
            transparent: true,
            depthTest: false,
            depthWrite: false,
        });
        const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), quadMat);
        this.sceneOverlay.add(quad);

        // 启用 3D 标签点击拾取（必须先于 GLB 部件拾取，以便拦截事件）
        this.labelRenderer.enablePicking(
            this.cameraManager.camera,
            this.renderer.domElement,
        );
        // 启用 GLB 部件点击拾取
        this.gltfModelLoader.enablePicking(
            this.cameraManager.camera,
            this.renderer.domElement,
        );

        // pixelRatio 由渲染档位决定：high 1.5 倍超采样提升清晰度，low 0.6 倍降分辨率提速；
        // 同时按显卡绘图缓冲上限收敛，避免高分屏 + 大容器导致缓冲超限。
        this.renderer.setPixelRatio(this._getSafePixelRatio());
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping; // 色调映射
        this.renderer.toneMappingExposure = 1;
        this.renderer.autoClear = false; // 双透模式手动控制清屏

        // 画布初始透明，等环境配置就绪后淡入，避免黑屏
        this.renderer.domElement.style.opacity = "0";
        this.renderer.domElement.style.transition = "opacity 0.6s ease";

        // ---- CSS2DRenderer：在 WebGL 画布上方叠加 HTML 标注层 ----
        Object.assign(this.css2dRenderer.domElement.style, {
            position: "absolute",
            top: "0",
            left: "0",
            pointerEvents: "none",
        });
    }

    // ========== 公共方法 ==========

    /** 挂载 canvas 到容器，启动渲染循环。 */
    async mount(container) {
        this.container = container;
        this.container.innerHTML = "";
        // 画布 CSS 尺寸固定铺满容器：low 档 pixelRatio<1 时绘图缓冲小于容器，
        // 必须由 CSS 放大铺满，否则 canvas 会按绘图缓冲尺寸显示成一块缩略图。
        Object.assign(this.renderer.domElement.style, {
            width: "100%",
            height: "100%",
            display: "block",
        });
        this.container.appendChild(this.renderer.domElement);
        this.container.appendChild(this.css2dRenderer.domElement);

        if (container.style.position === "") {
            container.style.position = "relative";
        }

        this.resizeObserver.observe(container);
        this.handleResize();

        // 初始化后处理管道（renderer 已挂载且有正确尺寸）
        this.environment.initPostProcessing();

        // 画布淡入
        this.renderer.domElement.style.opacity = "1";

        this.startLoop();
    }

    /** 加载 3D Tiles 场景（支持多个数据源） */
    async loadScene(sources) {
        if (!this.container) {
            throw new Error("Three.js 容器尚未挂载。");
        }
        this.sceneBounds.makeEmpty();
        await this.tileModelLoader.loadScene(sources);
    }

    /** 获取 GLTF 模型加载器实例 */
    getGltfModelLoader() {
        return this.gltfModelLoader;
    }

    /**
     * 根据来源 ID 设置模型显隐。
     * @param {string} id - 数据源 ID
     * @param {boolean} visible - 是否可见
     * @param {'3dtiles'|'glb'|'gltf'} [type] - 模型类型；省略时同时在两端查找
     * @returns {boolean} 是否成功设置
     */
    setModelVisible(id, visible, type) {
        if (type === "3dtiles") {
            this.tileModelLoader.setLayerVisible(id, visible);
            return true;
        }
        if (type === "glb" || type === "gltf") {
            return this.gltfModelLoader.setVisibleById(id, visible);
        }
        // 未指定类型：两端都尝试
        this.tileModelLoader.setLayerVisible(id, visible);
        this.gltfModelLoader.setVisibleById(id, visible);
        return true;
    }

    /**
     * 设置所有地形瓦片的透明度。
     * @param {number} opacity - 0~1
     */
    setTilesOpacity(opacity) {
        this.tileModelLoader.setTilesOpacity(opacity);
    }

    /**
     * 根据来源 ID 移除模型。
     * @param {string} id - 数据源 ID
     * @param {'3dtiles'|'glb'|'gltf'} [type] - 模型类型；省略时同时尝试移除 3DTiles 和 GLB
     * @returns {boolean} 是否成功移除
     */
    removeModel(id, type) {
        let removed = false;
        if (type === "3dtiles") {
            removed = this.tileModelLoader.removeById(id);
        } else if (type === "glb" || type === "gltf") {
            removed = this.gltfModelLoader.removeById(id);
        } else {
            // 未指定类型：两端都尝试
            const a = this.tileModelLoader.removeById(id);
            const b = this.gltfModelLoader.removeById(id);
            removed = a || b;
        }
        if (removed && type !== "3dtiles") {
            // 模型移除后清空遮挡白边网格缓存，避免继续引用已释放的网格
            this._occludedMeshCache = null;
            // 全局描边依赖当前模型网格，需同步重建，避免残留悬空边线
            if (this._globalOutlineEnabled) this._refreshGlobalOutline();
        }
        return removed;
    }

    /**
     * 根据来源 ID 飞行定位到指定模型。
     * @param {string} id - 数据源 ID
     * @param {number} [duration=3000] - 飞行动画时长（毫秒）
     * @param {'3dtiles'|'glb'|'gltf'} [type] - 模型类型；省略时同时在两端查找
     * @returns {boolean} 是否成功飞行
     */
    flyToModel(id, duration = 3000, type) {
        // 3DTiles 飞行回调：直接传 Box3 给 flyToBox（带动画）
        const flyToTileset = (box, dur) => {
            this.cameraManager.flyToBox(box, dur);
        };
        if (type === "3dtiles") {
            return this.tileModelLoader.flyToById(id, flyToTileset, duration);
        }
        if (type === "glb" || type === "gltf") {
            return this.gltfModelLoader.flyToById(id, duration);
        }
        // 未指定类型：先尝试 GLB，再尝试 3DTiles
        if (this.gltfModelLoader.flyToById(id, duration)) return true;
        return this.tileModelLoader.flyToById(id, flyToTileset, duration);
    }

    /**
     * 动态更新所有 GLB 模型的场景偏移配置（无需重新加载模型）。
     * 首次设置（无 geoOrigin）时直接应用绝对配准矩阵；
     * 已有 geoOrigin 时计算增量矩阵统一更新。仅影响 GLB，3D Tiles 不受影响。
     * @param {Object} newGeoInfo - 新的地理配准参数
     * @returns {Promise<boolean>} 是否成功更新
     */
    async setGltfGeoOrigin(newGeoInfo) {
        return this.gltfModelLoader.setGltfGeoOrigin(newGeoInfo);
    }

    /**
     * 只更新指定模型的配准参数。
     * @param {string} sourceId - 模型来源 ID
     * @param {Object} geoInfo - 绝对配准参数
     * @returns {Promise<boolean>}
     */
    async setModelGeoOrigin(sourceId, geoInfo) {
        return this.gltfModelLoader.setModelGeoOrigin(sourceId, geoInfo);
    }

    /**
     * 反查模型当前的配准参数（从世界位姿反算），用于核对保存值与实际落点。
     * @param {string} [sourceId] - 指定模型；省略时取第一个模型
     * @returns {Object|null}
     */
    getGltfGeoOrigin(sourceId) {
        if (sourceId) return this.gltfModelLoader.readGeoOriginById(sourceId);
        return this.gltfModelLoader.readGeoOrigin();
    }

    /** 清除 GLB 部件高亮 */
    clearGltfHighlight() {
        this.gltfModelLoader.clearHighlight();
    }

    /** 获取当前双相机透视模式状态 */
    getDualPass() {
        return this.dualPass;
    }

    /**
     * 开启/关闭遮挡白边（地图配准专用）。
     * 开启后 BIM 被地形遮挡的部分以外廓白色细线叠加显示，BIM 自身内部遮挡不产生白线；
     * 双透视模式下 BIM 本就叠加在地形之上，功能自动不生效。
     * @param {boolean} enabled
     */
    setOccludedSilhouette(enabled) {
        this._occludedSilhouetteEnabled = !!enabled;
        if (!enabled) {
            this._occludedMeshCache = null;
            this.environment?.updateOccludedOutline?.([]);
            // 关闭时释放遮挡白边专用 OutlinePass 的显存，下次开启按需重建
            this.environment?.disposeOccludedOutlinePass?.();
        }
    }

    /** 获取遮挡白边当前是否生效 */
    getOccludedSilhouette() {
        return this._occludedSilhouetteEnabled && !this.dualPass;
    }

    /**
     * 切换双相机透视模式。
     * - ON: GLB 在 Layer 1 由内相机渲染，透明叠加在 3D Tiles 外壳上（全局描边同在 Layer 3）
     * - OFF: GLB 回到 Layer 0，主相机单次渲染（全局描边仍由 Layer 3 渲染）
     * @param {boolean} enabled
     */
    setDualPass(enabled) {
        if (this.dualPass === enabled) return;
        this.dualPass = enabled;

        if (enabled) {
            // 切回双透模式
            this.cameraManager.camera.layers.set(0);
            this.renderer.autoClear = false;
            this.gltfModelLoader.setLayer(1);
            // 同步 rtInner / rtDualMain 尺寸（从单层切回时可能仍是 1x1）
            if (this.container) {
                const w = Math.max(this.container.clientWidth, 1);
                const h = Math.max(this.container.clientHeight, 1);
                this.camInner.aspect = w / h;
                this.camInner.updateProjectionMatrix();
                // 跟随绘图缓冲尺寸，保证档位的分辨率缩放同样作用于离屏目标
                const pr = this.renderer.getPixelRatio();
                const bufferW = Math.max(Math.floor(w * pr), 1);
                const bufferH = Math.max(Math.floor(h * pr), 1);
                this.rtInner.setSize(bufferW, bufferH);
                this.rtDualMain.setSize(bufferW, bufferH);
            }
        } else {
            // 切到单层模式
            this.cameraManager.camera.layers.enable(1);
            this.cameraManager.camera.layers.enable(GLOBAL_OUTLINE_LAYER);
            this.renderer.autoClear = true;
            this.gltfModelLoader.setLayer(0);
        }
        // 全局描边固定放在 GLOBAL_OUTLINE_LAYER：
        // 双透模式由内相机随 GLB 一起渲染，单层模式由主相机渲染，
        // 因此无需随模式切换图层；OutlinePass 相机始终排除该图层。
    }

    // ========== 环境配置 ==========

    /**
     * 加载环境配置。
     * @param {Object} config - 配置对象
     */
    async applyEnvConfig(config) {
        try {
            await this.environment.applyConfig(config);
        } catch (e) {
            console.warn("[BimViewerController] 环境配置加载失败，使用默认参数。", e);
        }
    }

    // ========== 全局描边 ==========

    /**
     * 开启或关闭全局描边（EdgesGeometry 边线覆盖层）。
     * 仅对 GLB/GLTF 模型生效，不影响 3D Tiles 地形。
     * @param {boolean} enabled - 是否开启
     */
    setGlobalOutline(enabled) {
        this._globalOutlineEnabled = enabled;
        this._refreshGlobalOutline();
    }

    /**
     * 修改全局描边参数并立即重新生成（仅在已开启时生效）。
     * @param {Object} options - 描边参数（只传需要修改的字段）
     * @param {string} [options.color] - 描边颜色，如 '#ffff'
     * @param {number} [options.threshold] - 边线角度阈值（度），越小边线越多
     * @param {number} [options.opacity] - 透明度 0~1
     */
    refreshOutline(options = {}) {
        Object.assign(this._globalOutlineConfig, options);
        if (this._globalOutlineEnabled) {
            this._refreshGlobalOutline();
        }
    }

    /**
     * 重建全局描边（内部方法）。
     */
    _refreshGlobalOutline() {
        // 移除旧的描边组
        if (this._globalOutlineGroup) {
            this.scene.remove(this._globalOutlineGroup);
            this._globalOutlineGroup.traverse((child) => {
                if (child.isLineSegments) {
                    child.geometry?.dispose();
                    child.material?.dispose();
                }
            });
            this._globalOutlineGroup = null;
        }

        // 未启用则直接返回
        if (!this._globalOutlineEnabled) return;

        // 从 GLB 模型加载器收集所有 mesh
        const meshes = [];
        const root = this.gltfModelLoader?.root;
        if (!root) return;

        root.traverse((child) => {
            if (child.isMesh && !child.userData._isGlobalOutline) {
                meshes.push(child);
            }
        });
        if (meshes.length === 0) return;

        // 从配置读取参数
        const { threshold, color, opacity } = this._globalOutlineConfig;

        // 材质单例缓存
        const lineMat = new THREE.LineBasicMaterial({
            color,
            transparent: true,
            opacity,
            depthTest: true,
        });

        const group = new THREE.Group();
        group.userData._isGlobalOutline = true;

        meshes.forEach((mesh) => {
            try {
                const geo = mesh.geometry.clone();
                geo.applyMatrix4(mesh.matrixWorld);
                const edges = new THREE.EdgesGeometry(geo, threshold);
                geo.dispose(); // geo 仅用于生成边线，用后立即释放，避免中间几何体泄漏
                const lineSegments = new THREE.LineSegments(edges, lineMat);
                // 固定使用独立图层，选中描边（OutlinePass）相机不渲染该图层，
                // 保证开启全局描边不影响点击选中部件的描边样式
                lineSegments.layers.set(GLOBAL_OUTLINE_LAYER);
                lineSegments.raycast = () => { }; // 不参与拾取
                group.add(lineSegments);
            } catch (e) {
                // 忽略几何异常
            }
        });

        this.scene.add(group);
        this._globalOutlineGroup = group;
    }

    /**
     * 清理全局描边资源（内部方法）。
     */
    _disposeGlobalOutline() {
        this._globalOutlineEnabled = false;
        this._refreshGlobalOutline();
    }

    // ========== 渲染控制 ==========

    /** 暂停渲染循环（页面切换到后台时调用，释放 GPU） */
    pauseLoop() {
        if (this._isLoopPaused) return;
        this._isLoopPaused = true;
        cancelAnimationFrame(this.animationFrameId);
        this.animationFrameId = 0;
        this.labelClock.stop();
    }

    /** 恢复渲染循环（页面重新可见时调用） */
    resumeLoop() {
        if (!this._isLoopPaused) return;
        this._isLoopPaused = false;
        this.startLoop();
    }

    // ========== 销毁 ==========

    /** 销毁控制器，释放所有 GPU 资源与 DOM 监听 */
    destroy() {
        cancelAnimationFrame(this.animationFrameId);
        this.resizeObserver.disconnect();
        this.gltfModelLoader.disablePicking();
        this._disposeGlobalOutline();
        this.labelRenderer.dispose();
        this.domLabelRenderer.dispose();
        this.geoJsonRenderer.dispose();
        this.tileModelLoader.dispose();
        this.cameraManager.dispose();
        this.environment.dispose();
        this.rtInner.dispose();
        this.rtDualMain.dispose();

        disposeObject3D(this.scene);
        this.scene.clear();
        // 双透全屏叠加面片在独立场景中，需单独释放，disposeObject3D(this.scene) 覆盖不到
        disposeObject3D(this.sceneOverlay);
        this.sceneOverlay.clear();
        this.renderer.dispose();
        this.renderer.forceContextLoss();
        this.container?.replaceChildren();
        this.container = null;
    }

    // ========== 渲染循环 ==========

    startLoop() {
        this.labelClock.start();

        const renderFrame = () => {
            if (this._isLoopPaused) return
            this.animationFrameId = window.requestAnimationFrame(renderFrame);

            try {
                // 飞行动画进行中时由动画自己驱动相机，跳过 controls.update()
                if (!this.cameraManager.tickFlyAnimation()) {
                    this.cameraManager.controls.update();
                }

                const cam = this.cameraManager.camera;
                cam.updateMatrixWorld();

                // 瓦片调度、标签动画与可见性判定每帧执行：
                // 这些 update 是瓦片渐进加载的驱动源，降频会直接拖慢模型出现速度
                this.tileModelLoader.update();
                this.labelRenderer.update(this.labelClock.getElapsedTime());
                this.geoJsonRenderer.updateLabelVisibility(cam.position);
                this.labelRenderer.updateTextLabelVisibility(cam.position);

                if (this.dualPass) {
                    // ---- 双相机透视：三步合成 + 描边叠加 ----
                    // 未开泛光：直接合成上屏（零额外开销）；
                    // 开泛光：先合成到离屏 RT，再交给 composer 做 Bloom
                    const bloomEnabled = this._isBloomEnabled()
                    this._renderDualPassComposite(cam, bloomEnabled ? this.rtDualMain : null)
                    if (bloomEnabled) {
                        this.environment.renderDualPassComposer(this.rtDualMain.texture)
                    }
                    // 选中部件描边叠加（独立 RT，不进入双透合成/泛光）
                    this._renderSelectionOutline(cam)
                } else if (this._isBloomEnabled() && !this._globalOutlineEnabled) {
                    // ---- 单层 + Bloom：全图走 composer，选中描边单独叠加 ----
                    // 选中描边不进入 composer 管线，避免 OutlinePass 改变全局描边
                    // 的色调映射结果（开关选中时全局描边样式保持一致）
                    // 全局描边开启时不走 composer：描边线是大量高亮线段，进入 Bloom
                    // 会被当成高光反复放大，表现为整个模型被白色泛光糊住
                    this.environment.renderComposer();
                    this._renderSelectionOutline(cam);
                } else {
                    // ---- 单层模式：直接渲染场景（含全局描边） ----
                    this.renderer.autoClear = true;
                    this.renderer.render(this.scene, cam);
                    // 选中描边单独叠加，不改变全局描边样式
                    this._renderSelectionOutline(cam);
                }

                // 遮挡白边：单层模式下叠加在地形/模型之上（双透视无遮挡关系，跳过）
                if (!this.dualPass) {
                    this._renderOccludedSilhouette(cam);
                }

                // ---- 标签层始终在最上层（Layer 2，清深度后叠加） ----
                // try-finally 保证相机 layer mask 和场景状态始终恢复，
                // 避免 WebGL 异常导致 mask 永久损坏（其他部件消失）
                const savedBg = this.scene.background;
                const savedMask = cam.layers.mask;
                const savedLabelCC = this.renderer.getClearColor(new THREE.Color());
                const savedLabelCA = this.renderer.getClearAlpha();
                this.scene.background = null;
                this.renderer.autoClear = false;
                this.renderer.clearDepth();
                cam.layers.set(2);
                try {
                    this.renderer.render(this.scene, cam);
                } finally {
                    cam.layers.mask = savedMask;
                    this.scene.background = savedBg;
                    this.renderer.setClearColor(savedLabelCC, savedLabelCA);
                    this.renderer.autoClear = true;
                }

                // CSS2D 标注层始终在主渲染之后绘制
                this.css2dRenderer.render(this.scene, cam);
            } catch (err) {
                console.error("[BimViewerController] 渲染循环异常:", err);
            }
        };

        renderFrame();
    }

    /** 后处理泛光是否可用且已开启 */
    _isBloomEnabled() {
        return !!this.environment?.hasComposer() && !!this.environment.bloomPass?.enabled
    }

    /**
     * 双相机透视三步合成。
     * - target 为 null：直接合成到屏幕（未开泛光，保持原行为）；
     * - target 为离屏 RT：合成结果供 composer 做 Bloom。
     *
     * @param {THREE.Camera} cam - 主相机
     * @param {THREE.WebGLRenderTarget|null} [target=null] - 合成目标
     * @private
     */
    _renderDualPassComposite(cam, target = null) {
        // 每帧合成前校验离屏目标尺寸，避免初始 1×1 或容器瞬时尺寸异常导致模型几乎不可见
        this._ensureDualTargetSize();
        this.renderer.autoClear = false;
        this.camInner.copy(cam);
        this.camInner.layers.set(1);
        this.camInner.layers.enable(GLOBAL_OUTLINE_LAYER);

        // 保存 clearColor，避免步骤 1 的透明 clearColor 泄漏到后续步骤
        const savedCC = this.renderer.getClearColor(new THREE.Color());
        const savedCA = this.renderer.getClearAlpha();
        const savedBackground = this.scene.background;
        this.scene.background = null;
        try {
            // 1. 渲染 GLB 到 rtInner（透明背景）
            this.renderer.setRenderTarget(this.rtInner);
            this.renderer.setClearColor(0x000000, 0);
            this.renderer.clear(true, true, false);
            this.renderer.render(this.scene, this.camInner);
        } finally {
            // 恢复 clearColor 和背景，确保步骤 2 使用正确的清除色
            this.renderer.setClearColor(savedCC, savedCA);
            this.scene.background = savedBackground;
        }

        // 2. 渲染外壳（Layer 0 的 3D Tiles + 天空）到目标
        this.renderer.setRenderTarget(target);
        this.renderer.clear(true, true, false);
        this.renderer.render(this.scene, cam);

        // 3. 叠加 GLB：只清深度、保留外壳颜色
        this.renderer.clearDepth();
        this.renderer.render(this.sceneOverlay, this.camOrtho);

        // composer 会自行管理渲染目标，这里先恢复到屏幕，避免遗留状态
        this.renderer.setRenderTarget(null);
    }

    /**
     * 叠加选中部件的 OutlinePass 描边（单层 / 双透模式共用）。
     *
     * 描边先独立渲染到临时 RT，再以透明方式叠加到屏幕，不进入 composer 管线：
     * - 不改变全局描边（Layer 3）的颜色/亮度，开关选中时全局描边样式一致；
     * - OutlinePass 相机不包含全局描边图层，描边计算不受其干扰。
     *
     * @param {THREE.Camera} cam - 主相机
     */
    _renderSelectionOutline(cam) {
        if (!this.environment?.hasComposer()) return;
        const selectedMeshes = this.gltfModelLoader.getSelectedObjects();
        if (selectedMeshes.length === 0) return;
        try {
            this.environment.syncOutlineCamera(cam);
            this.environment.updateOutline(selectedMeshes);
            this.environment.renderOutlineOverlay();
        } catch (err) {
            // 描边异常不能中断整帧渲染，否则标签/双透合成都会被跳过
            console.warn("[BimViewerController] 选中描边渲染失败，已跳过本帧描边:", err);
        }
    }

    /**
     * 叠加遮挡白边（仅单层模式）。
     * 收集整个 GLB 模型的网格作为 OutlinePass 选中对象：
     * 全部选中后 BIM 内部互相遮挡不视为隐藏边，只有地形遮挡的部分显示白色轮廓。
     *
     * @param {THREE.Camera} cam - 主相机
     */
    _renderOccludedSilhouette(cam) {
        if (!this._occludedSilhouetteEnabled) return;
        if (!this.environment?.hasComposer()) return;
        const meshes = this._getGltfMeshesForSilhouette();
        if (meshes.length === 0) return;
        try {
            // 懒创建：首次开启时才分配 OutlinePass 及内部 RT
            const pass = this.environment.ensureOccludedOutlinePass?.();
            if (!pass) return;
            this.environment.syncOutlineCamera(cam);
            this.environment.updateOccludedOutline(meshes);
            this.environment.renderOutlineOverlay(pass);
        } catch (err) {
            // 描边异常不能中断整帧渲染
            console.warn("[BimViewerController] 遮挡白边渲染失败，已跳过本帧:", err);
        }
    }

    /**
     * 获取用于遮挡白边的 GLB 网格列表（按模型根节点子项数量缓存）。
     * @returns {THREE.Mesh[]}
     * @private
     */
    _getGltfMeshesForSilhouette() {
        const root = this.gltfModelLoader?.root;
        if (!root) return [];
        const children = root.children;
        const cache = this._occludedMeshCache;
        if (
            cache &&
            cache.root === root &&
            cache.children.length === children.length &&
            cache.children.every((child, index) => child === children[index])
        ) {
            return cache.meshes;
        }
        const meshes = [];
        root.traverse((child) => {
            if (child.isMesh) meshes.push(child);
        });
        this._occludedMeshCache = { root, children: children.slice(), meshes };
        return meshes;
    }

    /**
     * 校验双透内部渲染目标尺寸，避免容器尺寸异常时 GLB 被渲染进 1x1 纹理。
     * @private
     */
    _ensureDualTargetSize() {
        if (!this.container) return;

        const dbs = this._dualSize || (this._dualSize = new THREE.Vector2());
        this.renderer.getDrawingBufferSize(dbs);
        const w = Math.max(Math.floor(dbs.x), 1);
        const h = Math.max(Math.floor(dbs.y), 1);
        // 容器不可见/尺寸未就绪时不要更新，保留上一次的有效尺寸
        if (w <= 1 || h <= 1) return;

        if (this.rtInner.width !== w || this.rtInner.height !== h) {
            this.rtInner.setSize(w, h);
        }
        if (this.rtDualMain.width !== w || this.rtDualMain.height !== h) {
            this.rtDualMain.setSize(w, h);
        }

        const aspect = this.container.clientWidth / Math.max(this.container.clientHeight, 1);
        if (Number.isFinite(aspect) && Math.abs(this.camInner.aspect - aspect) > 1e-4) {
            this.camInner.aspect = aspect;
            this.camInner.updateProjectionMatrix();
        }
    }

    // ========== 视口自适应 ==========

    /**
     * 按显卡绘图缓冲上限收敛 pixelRatio。
     * 高分屏 + 大容器时 high 档的 1.5 倍缓冲可能超出 MAX_TEXTURE_SIZE，直接 clamp 到安全范围。
     */
    _getSafePixelRatio() {
        const ratio = this.renderPreset.pixelRatio;
        const gl = this.renderer?.getContext?.();
        if (!gl) return ratio;
        const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
        const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
        const maxDim = Math.min(maxTexture, dims ? Math.min(dims[0], dims[1]) : maxTexture);
        const w = Math.max(this.container?.clientWidth || 1, 1);
        const h = Math.max(this.container?.clientHeight || 1, 1);
        const limit = (maxDim * 0.85) / Math.max(w, h);
        return Math.max(0.5, Math.min(ratio, limit));
    }

    handleResize() {
        if (!this.container) return;

        const width = Math.max(this.container.clientWidth, 1);
        const height = Math.max(this.container.clientHeight, 1);

        this.cameraManager.resize(width, height);

        // high 超采样更清晰，low 降分辨率提速；CSS2D 标签按 CSS 尺寸定位，不受影响。
        this.renderer.setPixelRatio(this._getSafePixelRatio());
        this.renderer.setSize(width, height, false);
        this.css2dRenderer.setSize(width, height);

        // 窗口变化时重新同步瓦片 SSE 分辨率
        this.tileModelLoader.resize(this.cameraManager.camera, this.renderer);
        // GeoJSON Line2 线宽依赖视口分辨率，跟随窗口同步
        this.geoJsonRenderer?.resize?.();

        // 双透模式下同步内相机与渲染目标尺寸（始终更新，避免切换后尺寸不同步）
        this.camInner.aspect = width / height;
        this.camInner.updateProjectionMatrix();
        // 离屏目标跟随实际绘图缓冲尺寸（含档位的分辨率缩放）
        const dbs = this.renderer.getDrawingBufferSize(this._dualSize || (this._dualSize = new THREE.Vector2()));
        const bufferW = Math.max(Math.floor(dbs.x), 1);
        const bufferH = Math.max(Math.floor(dbs.y), 1);
        this.rtInner.setSize(bufferW, bufferH);
        // 双透 + 泛光的离屏合成目标
        this.rtDualMain.setSize(bufferW, bufferH);

        // 同步 Bloom composer 尺寸
        this.environment?.resizeBloom(width, height);
    }

    /** 获取标签渲染器实例 */
    getLabelRenderer() {
        return this.labelRenderer;
    }

    /** 获取 DOM 标注渲染器实例 */
    getDomLabelRenderer() {
        return this.domLabelRenderer;
    }

    /** 获取 GeoJSON 渲染器实例 */
    getGeoJsonRenderer() {
        return this.geoJsonRenderer;
    }

    /** 获取相机管理器实例 */
    getCameraManager() {
        return this.cameraManager;
    }

    /**
     * 开启/关闭环绕视角约束（默认关闭）。
     * 开启后限制俯仰角、方位角与缩放距离，防止相机转到地形下方、绕到模型背侧或拉远看空场景。
     * @param {boolean} enabled
     * @param {object} [options] - 详见 CameraManager.setOrbitConstraint 的 JSDoc
     */
    setOrbitConstraint(enabled, options) {
        this.cameraManager.setOrbitConstraint(enabled, options)
    }

    /**
     * 开启/关闭「点击选中部件」。
     * 关闭时不高亮、不飞行聚焦；是否回调 onGltfPick 由 suppressPickEvent 决定。
     * @param {boolean} enabled
     * @param {boolean} [suppressPickEvent=false] - 是否抑制 onGltfPick 回调
     */
    setClickPickEnabled(enabled, suppressPickEvent) {
        this.gltfModelLoader.setClickPickEnabled(enabled, suppressPickEvent)
    }

    /**
     * 获取 ECEF → 场景变换矩阵。
     * 从 3D Tiles 获取 ECEF → 场景变换矩阵。
     * @returns {THREE.Matrix4|null}
     */
    getEcefToSceneTransform() {
        return this.tileModelLoader.getFirstTransform() ?? null;
    }

    /**
     * 按配置设置相机位置和观察目标。
     * position 和 target 均为可选，缺省项保持当前值。
     * @param {Object} cfg
     * @param {{ x?: number, y?: number, z?: number }} [cfg.position]
     * @param {{ x?: number, y?: number, z?: number }} [cfg.target]
     */
    applyCameraConfig(cfg) {
        const cam = this.cameraManager.camera;
        const controls = this.cameraManager.controls;

        if (cfg.position) {
            cam.position.set(
                cfg.position.x ?? cam.position.x,
                cfg.position.y ?? cam.position.y,
                cfg.position.z ?? cam.position.z,
            );
        }
        if (cfg.target) {
            controls.target.set(
                cfg.target.x ?? controls.target.x,
                cfg.target.y ?? controls.target.y,
                cfg.target.z ?? controls.target.z,
            );
        }

        controls.update();
        this.cameraManager.hasSettledView = true;
    }

    /**
     * 回归视角。
     * 传入 cameraConfig 时平滑飞行到指定位置，否则优先读取 biz-config.js 配置，
     * 均无配置时自动聚焦到已加载场景的包围盒中心。
     * @param {Object} [cameraConfig] - 相机配置（可选）
     * @param {{ x?: number, y?: number, z?: number }} [cameraConfig.position] - 相机位置
     * @param {{ x?: number, y?: number, z?: number }} [cameraConfig.target] - 观察目标点
     * @param {number} [duration=3000] - 飞行动画时长（毫秒）
     */
    resetCamera(cameraConfig, duration = 3000) {
        const cameraCfg = cameraConfig || window._cameraConfig || sceneConfig?.cameraConfig
        let didFly = false;
        if (cameraCfg) {
            // 有配置：平滑飞行到目标位置
            const cam = this.cameraManager.camera;
            const controls = this.cameraManager.controls;
            const toPosition = cameraCfg.position
                ? new THREE.Vector3(
                    cameraCfg.position.x ?? cam.position.x,
                    cameraCfg.position.y ?? cam.position.y,
                    cameraCfg.position.z ?? cam.position.z,
                )
                : cam.position.clone();
            const toTarget = cameraCfg.target
                ? new THREE.Vector3(
                    cameraCfg.target.x ?? controls.target.x,
                    cameraCfg.target.y ?? controls.target.y,
                    cameraCfg.target.z ?? controls.target.z,
                )
                : controls.target.clone();

            // 目标与当前位置不同时才飞行动画；
            // 相同时（如初始位置恰好等于配置）跳过，回退到 flyToBox 聚焦模型
            if (
                cam.position.distanceToSquared(toPosition) > 0.01 ||
                controls.target.distanceToSquared(toTarget) > 0.01
            ) {
                this.cameraManager.flyToPosition(toPosition, toTarget, duration);
                didFly = true;
            }
        }
        // 无配置，或配置位置与当前位置相同：飞行到场景包围盒中心
        if (!didFly) {
            const box = new THREE.Box3();
            if (!this.sceneBounds.isEmpty()) box.copy(this.sceneBounds);
            const gltfBox = new THREE.Box3().setFromObject(this.gltfModelLoader.root);
            if (!gltfBox.isEmpty()) box.union(gltfBox);
            if (!box.isEmpty()) {
                this.cameraManager.flyToBox(box, duration);
            }
        }
    }
}
