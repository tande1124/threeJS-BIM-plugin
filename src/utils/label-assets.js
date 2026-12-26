/**
 * 标签资源注册表
 *
 * 通过 ID 标识引用模型和贴图，避免在配置中书写完整路径。
 * ID 体系与 labels.json 对齐（模型 L01~L05，贴图 T0101~T0541）。
 * LabelRenderer 内部自动调用 resolveModel / resolveTexture 解析为实际路径。
 *
 * 使用方式：
 *   { model: 'L05', opts: { texture: 'T0538' } }
 *
 * 也兼容完整路径（包含 / 或 . 的值不经过注册表解析）：
 *   { model: './cdn/assets/model/label_e.glb' }
 */

import * as THREE from 'three'
import * as opentype from 'opentype.js'

const MODEL_BASE = './cdn/assets/model/'
const IMAGE_BASE = './cdn/assets/model/image/'

// ==================== 模型定义 ====================

/**
 * 模型资源列表（与 labels.json 对齐）。
 * id     — 唯一标识，用于配置中引用
 * key    — 模型代号
 * name   — 显示名称
 * model  — GLB 文件路径
 * textures — 该模型可用的贴图列表
 */
export const LABEL_ASSETS = [
  {
    key: 'label_a',
    id: 'L01',
    name: '标签 A',
    model: MODEL_BASE + 'label_a.glb',
    textures: [
      { file: IMAGE_BASE + 'label_a.jpg', name: '默认贴图', id: 'T0101' },
    ],
  },
  {
    key: 'label_b',
    id: 'L02',
    name: '标签 B',
    model: MODEL_BASE + 'label_b.glb',
    textures: [
      { file: IMAGE_BASE + 'label_b.jpg', name: '默认贴图', id: 'T0201' },
    ],
  },
  {
    key: 'label_c',
    id: 'L03',
    name: '标签 C',
    model: MODEL_BASE + 'label_c.glb',
    textures: [
      { file: IMAGE_BASE + 'label_c.jpg', name: '默认贴图', id: 'T0301' },
    ],
  },
  {
    key: 'label_d',
    id: 'L04',
    name: '标签 D',
    model: MODEL_BASE + 'label_d.glb',
    textures: [
      { file: IMAGE_BASE + 'label_d.jpg', name: '默认贴图', id: 'T0401' },
    ],
  },
  {
    key: 'label_e',
    id: 'L05',
    name: '标签 E',
    model: MODEL_BASE + 'label_e.glb',
    textures: [
      { file: IMAGE_BASE + 'security_computer.jpg', name: '安防计算机', id: 'T0501' },
      { file: IMAGE_BASE + 'helmet_tag.jpg', name: '安全帽型定位标签', id: 'T0502' },
      { file: IMAGE_BASE + 'veh_speed.jpg', name: '车辆测速一体机', id: 'T0503' },
      { file: IMAGE_BASE + 'gate_fence.jpg', name: '车辆道闸（栅栏型）', id: 'T0504' },
      { file: IMAGE_BASE + 'gate_straight.jpg', name: '车辆道闸（直杆型）', id: 'T0505' },
      { file: IMAGE_BASE + 'veh_mon.jpg', name: '车辆监控主体', id: 'T0506' },
      { file: IMAGE_BASE + 'veh_pos.jpg', name: '车载定位终端', id: 'T0507' },
      { file: IMAGE_BASE + 'settle_ring.jpg', name: '沉降环', id: 'T0508' },
      { file: IMAGE_BASE + 'road_warn.jpg', name: '道路预警机', id: 'T0509' },
      { file: IMAGE_BASE + 'hang_tag.jpg', name: '吊牌型定位标签', id: 'T0510' },
      { file: IMAGE_BASE + 'loc_base.jpg', name: '定位基站', id: 'T0511' },
      { file: IMAGE_BASE + 'ind_veh.jpg', name: '工业车辆', id: 'T0512' },
      { file: IMAGE_BASE + 'cam_bullet.jpg', name: '固定枪机', id: 'T0513' },
      { file: IMAGE_BASE + 'cam_expl_dome.jpg', name: '固定球型摄像头（防爆）', id: 'T0514' },
      { file: IMAGE_BASE + 'cam_smart_dome.jpg', name: '固定智能球型摄像头', id: 'T0515' },
      { file: IMAGE_BASE + 'mgmt_staff.jpg', name: '管理人员', id: 'T0516' },
      { file: IMAGE_BASE + 'led_screen.jpg', name: '户外LED大屏', id: 'T0517' },
      { file: IMAGE_BASE + 'env_mon.jpg', name: '环境监控', id: 'T0518' },
      { file: IMAGE_BASE + 'concrete_veh.jpg', name: '混凝土车辆', id: 'T0519' },
      { file: IMAGE_BASE + 'mon_point.jpg', name: '监测点', id: 'T0520' },
      { file: IMAGE_BASE + 'control_host.jpg', name: '控制主机', id: 'T0521' },
      { file: IMAGE_BASE + 'flow_meter.jpg', name: '流量计', id: 'T0522' },
      { file: IMAGE_BASE + 'ord_veh.jpg', name: '普通车辆', id: 'T0523' },
      { file: IMAGE_BASE + 'crane.jpg', name: '起重机', id: 'T0524' },
      { file: IMAGE_BASE + 'weather_mon.jpg', name: '气象监测', id: 'T0525' },
      { file: IMAGE_BASE + 'tri_gate.jpg', name: '三辊闸', id: 'T0526' },
      { file: IMAGE_BASE + 'video_storage.jpg', name: '视频监控存储设备', id: 'T0527' },
      { file: IMAGE_BASE + 'video_server.jpg', name: '视频平台管理服务器', id: 'T0528' },
      { file: IMAGE_BASE + 'comm_terminal.jpg', name: '收扩机（通讯终端）', id: 'T0529' },
      { file: IMAGE_BASE + 't_crane.jpg', name: '塔吊', id: 'T0530' },
      { file: IMAGE_BASE + 'gen_veh.jpg', name: '通用车辆', id: 'T0531' },
      { file: IMAGE_BASE + 'soil_gauge.jpg', name: '土体位移计', id: 'T0532' },
      { file: IMAGE_BASE + 'haz_chem.jpg', name: '危化品', id: 'T0533' },
      { file: IMAGE_BASE + 'wireless_bridge.jpg', name: '无线网桥', id: 'T0534' },
      { file: IMAGE_BASE + 'pressure_vessel.jpg', name: '压力容器', id: 'T0535' },
      { file: IMAGE_BASE + 'dust_mon.jpg', name: '扬尘监测', id: 'T0536' },
      { file: IMAGE_BASE + 'flap_gate.jpg', name: '翼闸（左中右）', id: 'T0537' },
      { file: IMAGE_BASE + 'cam_dome.jpg', name: '智能轻便型便携球机', id: 'T0538' },
      { file: IMAGE_BASE + 'ai_server.jpg', name: '智能巡检AI服务器', id: 'T0539' },
      { file: IMAGE_BASE + 'sewage.jpg', name: '污水', id: 'T0540' },
      { file: IMAGE_BASE + 'dust_noise.jpg', name: '扬尘噪声', id: 'T0541' },
    ],
  },
  {
    key: 'label_e2',
    id: 'L06',
    name: '标签 E2',
    model: MODEL_BASE + 'label_e2.glb',
    textures: [], // 复用 L05 的贴图
  },
]

// ==================== 内部索引 ====================

/** 模型 ID → 资源条目 */
const modelById = new Map()
/** 贴图 ID → { file, name, id } */
const textureById = new Map()

for (const asset of LABEL_ASSETS) {
  modelById.set(asset.id, asset)
  for (const tex of asset.textures) {
    textureById.set(tex.id, tex)
  }
}

/** 默认模型 ID */
export const DEFAULT_MODEL_ID = 'L06'

// ==================== 解析函数 ====================

/**
 * 将模型标识解析为实际文件路径。
 * - 支持 ID（如 `L05`）、key（如 `label_e`）
 * - 包含 `/` 或 `.` 的值视为完整路径，直接返回
 * @param {string} key - 模型 ID、key 或路径
 * @returns {string}
 */
export function resolveModel(key) {
  if (!key) return modelById.get(DEFAULT_MODEL_ID).model
  if (key.includes('/') || key.includes('.')) return key
  // 按 ID 查找
  const byId = modelById.get(key)
  if (byId) return byId.model
  // 按 key 查找
  const byKey = LABEL_ASSETS.find((a) => a.key === key)
  if (byKey) return byKey.model
  return modelById.get(DEFAULT_MODEL_ID).model
}

/**
 * 将贴图标识解析为实际文件路径。
 * - 支持 ID（如 `T0538`）
 * - 包含 `/` 或 `.` 的值视为完整路径，直接返回
 * - 空字符串返回空（不贴图）
 * @param {string} key - 贴图 ID 或路径
 * @returns {string}
 */
export function resolveTexture(key) {
  if (!key) return ''
  if (key.includes('/') || key.includes('.')) return key
  const tex = textureById.get(key)
  return tex ? tex.file : ''
}

// ========== 辅助：名称牌（Canvas Sprite） ==========

const NAME_TAG_HEIGHT = 0.5

/**
 * 名称牌画布超采样倍率。
 * 名称牌世界尺寸会随标签 scale/nameTagScale 被放大，而画布分辨率固定，
 * 屏幕像素超过纹理像素时文字会发糊。按倍率预放大画布可提升纹理像素密度，
 * 世界尺寸与排版保持不变。
 */
const NAME_TAG_TEXTURE_SCALE = 2

/** 名称牌字体（字号可配置） */
function nameTagFont(fontSize) {
    return `600 ${fontSize}px "PingFang SC", "Microsoft YaHei", Arial, sans-serif`
}

/** 测量文字宽度（与绘制使用同一字体） */
function measureText(text, fontSize) {
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.font = nameTagFont(fontSize)
    return Math.ceil(ctx.measureText(text).width)
}

/**
 * 合并名称牌样式默认值。所有项均可缺省：
 * - nameTagStyle: 'bubble' （默认：气泡） | 'glow' （光晕）| 'plaque' （铭牌） | 'stacked' （立体字）
 * - ringColor: 主题色（边框/侧壁/竖条的兜底颜色）
 * - nameTagFontSize: 字号，默认 44
 * - nameTagPadding: [上下, 左右] 内边距（px），默认 [15, 26]；也兼容单个数字（四边相同）
 * - nameTagBgColor: 背景色，字符串=纯色，[顶, 底]=渐变；缺省用样式内置值
 * - nameTagBorderColor: 边框颜色，默认跟随 ringColor
 * - nameTagBorderWidth: 边框宽度，缺省 glow 2.5 / plaque 3 / bubble 0，显式 0 表示无边框
 * - nameTagTextColor: 文字颜色，默认 glow 用主题色、其余白色
 * @param {object} opts
 * @returns {{style:string, accent:string, fontSize:number, padding:number[],
 *   borderWidth:number, borderColor:string, textColor:string, background:(string|string[]|null)}}
 */
function resolveNameTagStyle(opts = {}) {
    const style = opts.nameTagStyle || 'plaque'
    const accent = opts.ringColor || '#88ddff'
    const fontSize = Number(opts.nameTagFontSize) > 0 ? Number(opts.nameTagFontSize) : 44

    // 内边距：[上下, 左右]；兼容单个数字（上下左右相同）
    let padding = [15, 26]
    const rawPadding = opts.nameTagPadding
    if (Array.isArray(rawPadding) && rawPadding.length >= 2) {
        const vertical = Number(rawPadding[0])
        const horizontal = Number(rawPadding[1])
        if (Number.isFinite(vertical) && Number.isFinite(horizontal)) {
            padding = [vertical, horizontal]
        }
    } else if (Number.isFinite(rawPadding)) {
        padding = [rawPadding, rawPadding]
    }

    const explicitWidth = opts.nameTagBorderWidth
    const hasExplicitWidth = explicitWidth !== null && explicitWidth !== undefined && explicitWidth !== ''
    const borderWidth = hasExplicitWidth
        ? Math.max(0, Number(explicitWidth) || 0)
        : (style === 'glow' ? 2.5 : style === 'plaque' ? 3 : 0)

    return {
        style,
        accent,
        fontSize,
        padding,
        borderWidth,
        borderColor: opts.nameTagBorderColor || accent,
        textColor: opts.nameTagTextColor || (style === 'glow' ? accent : '#ffffff'),
        background: opts.nameTagBgColor || null,
    }
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
}

// ========== 辅助：立体字名称牌（opentype → ExtrudeGeometry） ==========

const STACKED_FONT_URL = './cdn/assets/font/Alibaba_PuHuiTi_2.0_95_ExtraBold_95_ExtraBold.ttf'
const STACKED_FONT_SIZE = 100       // 提取字形轮廓时的字号（决定坐标精度）
const STACKED_TEXT_HEIGHT = 0.32    // 字面高度（名称牌局部单位，与 Sprite 版 0.5 高度配比）
const STACKED_DEPTH_UNITS = 16      // 挤出厚度（字体单位）

// 按文字缓存挤出几何体：多标签共用，用户数有界
const stackedGeometryCache = new Map()
let stackedFontPromise = null

/** 加载并解析立体字字体（只加载一次，失败后允许重试） */
function loadStackedFont() {
    if (!stackedFontPromise) {
        stackedFontPromise = fetch(STACKED_FONT_URL)
            .then((resp) => {
                if (!resp.ok) throw new Error(`字体加载失败 HTTP ${resp.status}: ${STACKED_FONT_URL}`)
                return resp.arrayBuffer()
            })
            .then((buf) => opentype.parse(buf))
            .catch((err) => {
                stackedFontPromise = null
                throw err
            })
    }
    return stackedFontPromise
}

/**
 * opentype 路径指令 → ShapePath → Shape[]。
 * opentype 输出画布坐标系（Y 向下），取反 Y 转成 three.js 的 Y 向上。
 */
function opentypePathToShapes(path) {
    const shapePath = new THREE.ShapePath()
    for (const cmd of path.commands) {
        switch (cmd.type) {
            case 'M': shapePath.moveTo(cmd.x, -cmd.y); break
            case 'L': shapePath.lineTo(cmd.x, -cmd.y); break
            case 'C': shapePath.bezierCurveTo(cmd.x1, -cmd.y1, cmd.x2, -cmd.y2, cmd.x, -cmd.y); break
            case 'Q': shapePath.quadraticCurveTo(cmd.x1, -cmd.y1, cmd.x, -cmd.y); break
        }
    }
    return shapePath.toShapes()
}

/** 获取（并缓存）文字的挤出几何体 */
function getStackedTextGeometry(font, text) {
    if (stackedGeometryCache.has(text)) return stackedGeometryCache.get(text)
    let geometry = null
    const path = font.getPath(text, 0, 0, STACKED_FONT_SIZE, { kerning: true })
    const shapes = opentypePathToShapes(path)
    if (shapes.length > 0) {
        geometry = new THREE.ExtrudeGeometry(shapes, {
            depth: STACKED_DEPTH_UNITS,
            bevelEnabled: true,
            bevelThickness: STACKED_FONT_SIZE * 0.03,
            bevelSize: STACKED_FONT_SIZE * 0.02,
            bevelSegments: 2,
            curveSegments: 8,
            steps: 1,
        })
        // 模块级缓存共享，禁止随单个标签释放（disposeObject3D 依据该标记跳过）
        geometry.userData.noDispose = true
    }
    stackedGeometryCache.set(text, geometry)
    return geometry
}

/** 挤出字网格：正面用文字色、侧壁用边框色，按包围盒归一化到目标字面高度并居中 */
function buildStackedMesh(font, text, cfg) {
    const geometry = getStackedTextGeometry(font, text)
    if (!geometry) return null

    const bbox = new THREE.Box3().setFromBufferAttribute(geometry.attributes.position)
    const size = bbox.getSize(new THREE.Vector3())
    const center = bbox.getCenter(new THREE.Vector3())
    const s = STACKED_TEXT_HEIGHT / Math.max(size.y, 0.0001)

    // 标签是场景 UI：使用 unlit 材质并关闭色调映射，避免被场景灯光/曝光改变颜色
    const faceMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(cfg.textColor), toneMapped: false,
    })
    const sideMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(cfg.borderColor), toneMapped: false,
    })
    // ExtrudeGeometry 材质组：0=正/背面，1=侧壁
    const mesh = new THREE.Mesh(geometry, [faceMat, sideMat])
    mesh.scale.setScalar(s)
    mesh.position.set(-center.x * s, -center.y * s, -STACKED_DEPTH_UNITS * s / 2)
    mesh.castShadow = false
    mesh.layers.set(2)
    return mesh
}

/**
 * 立体字名称牌：真 3D 挤出字，字体异步就绪后挂载网格；
 * 字体缺失/解析失败时回退为铭牌 Sprite。
 * @returns {THREE.Group}
 */
function createStackedNameTag(text, cfg) {
    const tag = new THREE.Group()
    tag.userData.isNameTag = true
    tag.userData.nameTagStyle = 'stacked'

    loadStackedFont()
        .then((font) => {
            // 异步返回时标签可能已被移除，避免向游离节点塞网格
            if (!tag.parent) return
            const mesh = buildStackedMesh(font, text, cfg)
            if (mesh) {
                tag.add(mesh)
                return
            }
            const fallback = createPlaqueNameTag(text, { ...cfg, style: 'plaque' })
            fallback.traverse((c) => c.layers.set(2))
            tag.add(fallback)
        })
        .catch((err) => {
            console.error('[label-assets] 立体字字体加载失败，已回退为铭牌样式：', err)
            if (!tag.parent) return
            const fallback = createPlaqueNameTag(text, { ...cfg, style: 'plaque' })
            fallback.traverse((c) => c.layers.set(2))
            tag.add(fallback)
        })

    return tag
}

/**
 * 绘制名称牌画布（bubble / glow / plaque 共用）。
 * @param {string} text - 显示文字
 * @param {object} cfg - resolveNameTagStyle 的结果
 * @returns {HTMLCanvasElement}
 */
function drawBadgeCanvas(text, cfg) {
    const { style, accent, fontSize, padding, borderWidth, borderColor, textColor, background } = cfg
    const [padV, padH] = padding
    const textW = measureText(text, fontSize)
    const bgW = textW + padH * 2
    const bgH = Math.ceil(fontSize + padV * 2)
    const triH = style === 'bubble' ? Math.round(bgH * 0.24) : 0
    const nativeDpr = window.devicePixelRatio || 1;
    const maxCanvasSize = 2048;
    // 超采样：纹理像素 = 逻辑像素 × dpr × 超采样倍率
    const baseScale = nativeDpr * NAME_TAG_TEXTURE_SCALE;

    // 先计算理论尺寸
    let theoreticalWidth = bgW * baseScale;
    let theoreticalHeight = (bgH + triH) * baseScale;

    // 如果超出限制，按上限等比收敛
    let renderScale = baseScale;
    if (theoreticalWidth > maxCanvasSize || theoreticalHeight > maxCanvasSize) {
        renderScale = Math.min(
            maxCanvasSize / bgW,
            maxCanvasSize / (bgH + triH),
            baseScale,
        );
        console.warn(
            `[label-assets] Canvas size ${theoreticalWidth.toFixed(0)}x${theoreticalHeight.toFixed(0)} exceeds limit, ` +
            `using scale ${renderScale.toFixed(2)} instead of ${baseScale.toFixed(2)}`
        );
    }

    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bgW * renderScale))
    canvas.height = Math.max(1, Math.round((bgH + triH) * renderScale))
    const ctx = canvas.getContext('2d')
    ctx.scale(canvas.width / bgW, canvas.height / (bgH + triH))
    ctx.font = nameTagFont(fontSize)
    ctx.textBaseline = 'middle'

    // 背景：未配置时按样式内置；数组按纵向渐变绘制
    const bg = background || (style === 'plaque'
        ? ['rgba(32, 36, 56, 0.98)', 'rgba(12, 14, 26, 0.98)']
        : style === 'glow' ? 'rgba(6, 6, 18, 0.78)' : 'rgba(10, 10, 26, 0.72)')
    const fillBackground = (radius) => {
        if (Array.isArray(bg)) {
            const grad = ctx.createLinearGradient(0, 0, 0, bgH)
            grad.addColorStop(0, bg[0])
            grad.addColorStop(1, bg[1] || bg[0])
            ctx.fillStyle = grad
        } else {
            ctx.fillStyle = bg
        }
        roundRect(ctx, 0, 0, bgW, bgH, radius)
        ctx.fill()
    }

    if (style === 'glow') {    // 光晕牌
        fillBackground(bgH / 2)
        if (borderWidth > 0) {
            ctx.shadowColor = accent
            ctx.shadowBlur = 14
            ctx.strokeStyle = borderColor
            ctx.lineWidth = borderWidth
            roundRect(ctx, 0, 0, bgW, bgH, bgH / 2)
            ctx.stroke()
            ctx.shadowBlur = 0
        }
        ctx.fillStyle = textColor
        ctx.fillText(text, padH, bgH / 2)
    } else if (style === 'plaque') {  // 立体铭牌正面贴图
        fillBackground(8)
        if (borderWidth > 0) {
            const inset = Math.max(2, borderWidth + 1)
            ctx.strokeStyle = borderColor
            ctx.lineWidth = borderWidth
            roundRect(ctx, inset, inset, bgW - inset * 2, bgH - inset * 2, 6)
            ctx.stroke()
        }
        ctx.fillStyle = textColor
        ctx.fillText(text, padH, bgH / 2)
    } else {
        // bubble（默认兜底）：胶囊底 + 左侧主题色竖条 + 底部指向三角
        fillBackground(bgH / 2)
        if (borderWidth > 0) {
            ctx.strokeStyle = borderColor
            ctx.lineWidth = borderWidth
            roundRect(ctx, 0, 0, bgW, bgH, bgH / 2)
            ctx.stroke()
        }
        const barH = Math.round(bgH * 0.27)
        const triW = Math.round(bgH * 0.12)
        ctx.fillStyle = accent
        roundRect(ctx, 10, bgH / 2 - barH / 2, 4, barH, 2)
        ctx.fill()
        ctx.beginPath()
        ctx.moveTo(bgW / 2 - triW, bgH - 1)
        ctx.lineTo(bgW / 2 + triW, bgH - 1)
        ctx.lineTo(bgW / 2, bgH + triH - 2)
        ctx.closePath()
        ctx.fill()
        ctx.fillStyle = textColor
        ctx.fillText(text, padH, bgH / 2)
    }
    return canvas
}

/** 画布 → 纹理（统一色彩空间与各向异性） */
function canvasToTexture(canvas) {
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 4
    return texture
}

/** 画布 → Sprite（glow 记录材质引用，供呼吸动画使用） */
function spriteFromCanvas(canvas, style) {
    const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
            map: canvasToTexture(canvas), transparent: true, depthWrite: false, toneMapped: false,
        }),
    )
    sprite.scale.set(NAME_TAG_HEIGHT * canvas.width / canvas.height, NAME_TAG_HEIGHT, 1)
    sprite.userData.isNameTag = true
    if (style === 'glow') sprite.userData.nameTagMaterial = sprite.material
    return sprite
}

/**
 * 立体铭牌：真 3D 薄盒体 + 边框（正面贴画布纹理）。
 * 使用 unlit 材质并关闭阴影，保证颜色/亮度与场景灯光隔离。
 * @returns {THREE.Group}
 */
function createPlaqueNameTag(text, cfg) {
    const tag = new THREE.Group()
    const canvas = drawBadgeCanvas(text, { ...cfg, style: 'plaque' })
    const h = NAME_TAG_HEIGHT
    const w = h * canvas.width / canvas.height
    const thickness = 0.07

    const sideMat = new THREE.MeshBasicMaterial({ color: 0x1a1c2c, toneMapped: false })
    const frontMat = new THREE.MeshBasicMaterial({
        map: canvasToTexture(canvas), transparent: true, toneMapped: false,
    })
    // 盒体材质顺序：+x, -x, +y, -y, +z(正面贴图), -z
    const plate = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, thickness),
        [sideMat, sideMat, sideMat, sideMat, frontMat, sideMat],
    )
    plate.castShadow = false
    plate.layers.set(2)
    tag.add(plate)

    const frame = new THREE.Mesh(
        new THREE.BoxGeometry(w + 0.05, h + 0.05, 0.05),
        new THREE.MeshBasicMaterial({
            color: new THREE.Color(cfg.borderColor), toneMapped: false,
        }),
    )
    frame.position.z = -0.035
    frame.castShadow = false
    frame.layers.set(2)
    tag.add(frame)

    tag.userData.isNameTag = true
    tag.userData.nameTagStyle = 'plaque'
    return tag
}

/**
 * 创建名称牌。
 * @param {string} text - 显示文字
 * @param {object} opts - 标签 opts，样式相关字段见 resolveNameTagStyle（缺省使用内置默认值）
 * @returns {THREE.Object3D} bubble/glow 返回 Sprite，plaque/stacked 返回 Group
 */
export function createNameTag(text, opts = {}) {
    const cfg = resolveNameTagStyle(opts)
    if (cfg.style === 'stacked') {
        return createStackedNameTag(text, cfg)
    }
    if (cfg.style === 'plaque') {
        return createPlaqueNameTag(text, cfg)
    }
    return spriteFromCanvas(drawBadgeCanvas(text, cfg), cfg.style)
}
