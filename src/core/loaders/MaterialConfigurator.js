import * as THREE from 'three'
import { getRenderPreset } from '../../utils/render-level.js'

// ========== 预置材质库 ==========

/** 材质分类（顺序与 idMap 构建顺序一致） */
const LIBRARY_TYPES = ['solid', 'tex', 'metal', 'trans', 'glass', 'wireframe', 'other']

/** 材质资源默认根路径（纹理等相对此路径解析） */
const DEFAULT_LIBRARY_BASE_URL = './cdn/assets'

/** 自定义纯色值：直接以 #rgb / #rrggbb / #rrggbbaa 作为 matKey */
const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

function normalizeHexColor(value) {
	const color = typeof value === 'string' ? value.trim().toLowerCase() : ''
	if (!HEX_COLOR_RE.test(color)) return ''
	// 8 位色值代表显式透明度（含 #rrggbbff = 100%），保留原样以区别于「继承全局透明度」的 6 位色值
	return color
}

/** 固定透明度的材质集合（贴图材质、显式 8 位色值材质），不参与全局透明度覆盖 */
const _opacityLockedMaterials = new WeakSet()

/** 材质是否固定自身透明度，不受全局透明度影响 */
export function isOpacityLockedMaterial(mat) {
	return !!mat && _opacityLockedMaterials.has(mat)
}

/** 是否为自定义纯色值（如 #ff0000 / #ff000080） */
export function isHexColor(value) {
	return !!normalizeHexColor(value)
}

/**
 * 从材质配置数组中移除指定模型的条目，保留 HDR 元数据。
 * 模型标识规则与 parseStateArray 保持一致（modelId ?? modelName）。
 * @param {Array} arr - material-state 数组（可含 __hdrMeta 元数据项）
 * @param {string} modelId - 模型来源 ID
 * @returns {Array} 过滤后的新数组；入参不是数组时原样返回
 */
export function filterConfigByModel(arr, modelId) {
	if (!Array.isArray(arr)) return arr
	return arr.filter((item) => {
		if (!item || typeof item !== 'object') return false
		// HDR 元数据属于场景级配置，不随模型移除
		if (item.__hdrMeta === true) return true
		return (item.modelId ?? item.modelName) !== modelId
	})
}

function createEmptyLibrary() {
	const lib = {}
	for (const type of LIBRARY_TYPES) lib[type] = []
	return lib
}

function cloneEntry(entry) {
	return entry && typeof entry === 'object' ? { ...entry } : entry
}

/**
 * 归一化材质库配置，兼容两种结构：
 * - { version, categories: { solid: [...], tex: [...] } }
 * - { solid: [...], tex: [...] }
 *
 * 逐条校验 id 唯一性，非法条目丢弃并告警，避免宿主配置错误中断渲染。
 * 配置只描述数据，分类到材质工厂的映射仍由 createMaterial 负责。
 */
function normalizeLibrary(raw) {
	// 兼容 ESM 命名空间对象（import * as lib from './material-library.json'）
	const config = raw?.default && typeof raw.default === 'object' && !raw.categories ? raw.default : raw
	const source = config && typeof config === 'object'
		? (config.categories && typeof config.categories === 'object' ? config.categories : config)
		: {}
	const lib = createEmptyLibrary()
	const seen = new Set()

	for (const type of LIBRARY_TYPES) {
		const items = source[type]
		if (!Array.isArray(items)) continue
		for (const item of items) {
			if (!item || typeof item !== 'object') continue
			if (typeof item.id !== 'string' || item.id.trim() === '') {
				console.warn(`[MaterialConfigurator] 忽略缺少 id 的材质条目（${type}）`)
				continue
			}
			if (seen.has(item.id)) {
				console.warn(`[MaterialConfigurator] 忽略重复的材质 id：${item.id}`)
				continue
			}
			seen.add(item.id)
			lib[type].push(cloneEntry(item))
		}
	}

	return lib
}

/** 绝对地址：协议头（http/data/blob 等）或以 / 开头的根路径 */
const ABSOLUTE_ASSET_RE = /^(?:[a-z][a-z0-9+.-]*:|\/)/i
/** 显式的页面相对路径（历史配置），保持原样加载 */
const LEGACY_RELATIVE_RE = /^\.\.?\//

/**
 * 解析材质资源地址：
 * - 绝对 URL / 根路径 / ./ ../ 开头的历史路径原样返回；
 * - 其余相对路径按 libraryBaseUrl 拼接。
 */
function resolveLibraryAsset(url, baseUrl) {
	if (!url || typeof url !== 'string') return ''
	if (ABSOLUTE_ASSET_RE.test(url) || LEGACY_RELATIVE_RE.test(url)) return url
	const base = (baseUrl || DEFAULT_LIBRARY_BASE_URL).replace(/\/+$/, '')
	return `${base}/${url.replace(/^\/+/, '')}`
}

/**
 * 清除 mesh 上的线框覆盖层并恢复线框应用前的原始材质。
 * 切换回普通材质时必须调用，避免边线残留和 clone 材质泄漏。
 * @param {THREE.Mesh} mesh
 */
export function clearWireframeFromMesh(mesh) {
	const oldEdge = mesh.children?.find((c) => c.name === '_wireframeEdge')
	if (oldEdge) {
		oldEdge.geometry.dispose()
		mesh.remove(oldEdge)
	}

	const originalMat = mesh.userData._wireframeOriginalMaterial
	if (originalMat) {
		if (mesh.material && mesh.material !== originalMat && typeof mesh.material.dispose === 'function') {
			mesh.material.dispose()
		}
		mesh.material = originalMat
		delete mesh.userData._wireframeOriginalMaterial
	}
}

// ========== 材质创建函数 ==========

function createSolidMaterial(cfg) {
	return new THREE.MeshStandardMaterial({
		name: cfg.name,
		color: cfg.color || '#ff6633',
		metalness: 0,
		roughness: 0.5,
	})
}

/** 自定义纯色材质（支持 #rrggbbaa 透明度，直接由色值创建，不写入材质库） */
function createColorMaterial(hex) {
	const alpha = hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1
	const mat = new THREE.MeshStandardMaterial({
		name: `自定义 ${hex}`,
		color: hex.length === 9 ? hex.slice(0, 7) : hex,
		metalness: 0,
		roughness: 0.5,
		transparent: alpha < 1,
		opacity: alpha,
	})
	// 8 位色值代表显式透明度，标记后不会被全局透明度覆盖
	if (hex.length === 9) _opacityLockedMaterials.add(mat)
	return mat
}

/** 共享 TextureLoader 实例（避免每次创建材质重复实例化） */
const _textureLoader = new THREE.TextureLoader()

function createTexMaterial(cfg, renderer, libraryBaseUrl) {
	const mat = new THREE.MeshStandardMaterial({
		name: cfg.name,
		color: cfg.color || '#ffffff',
		metalness: 0,
		roughness: cfg.roughness !== undefined ? cfg.roughness : 0.5,
		transparent: cfg.transparent === true,
	})
	if (cfg.textureDataURL) {
		const url = resolveLibraryAsset(cfg.textureDataURL, libraryBaseUrl)
		const tex = _textureLoader.load(
			url,
			undefined,
			undefined,
			() => {
				// 纹理缺失时退回纯色，避免整个材质创建流程中断
				console.warn(`[MaterialConfigurator] 纹理加载失败，使用纯色兜底：${url}`)
				mat.map = null
				mat.needsUpdate = true
			},
		)
		tex.wrapS = tex.wrapT = THREE.RepeatWrapping
		tex.repeat.set(cfg.tileX || 1, cfg.tileY || 1)
		tex.colorSpace = THREE.SRGBColorSpace
		// 各向异性过滤（提升斜角采样质量），上限由渲染档位控制
		const maxAniso = Math.min(
			renderer?.capabilities.getMaxAnisotropy?.() ?? 16,
			getRenderPreset().anisotropy,
		)
		tex.anisotropy = maxAniso
		mat.map = tex
		mat.needsUpdate = true
	}
	// 贴图材质保持自身外观，不受全局透明度影响
	_opacityLockedMaterials.add(mat)
	return mat
}

function createMetalMaterial(cfg) {
	return new THREE.MeshStandardMaterial({
		name: cfg.name,
		color: cfg.color || '#ff8800',
		metalness: cfg.metalness ?? 0.8,
		roughness: cfg.roughness ?? 0.2,
	})
}

function createTransMaterial(cfg) {
	return new THREE.MeshStandardMaterial({
		name: cfg.name,
		color: cfg.color || '#44aaff',
		metalness: 0,
		roughness: 0.3,
		transparent: true,
		opacity: cfg.opacity ?? 0.6,
	})
}

function createOtherMaterial(cfg) {
	if (cfg.wireframe) {
		return new THREE.MeshStandardMaterial({
			name: cfg.name,
			color: cfg.color || '#00ffff',
			wireframe: true,
		})
	}
	return new THREE.MeshStandardMaterial({
		name: cfg.name,
		color: cfg.color || '#ffffff',
	})
}

/** 创建玻璃材质（MeshPhysicalMaterial，物理折射 + 清漆层） */
function createGlassMaterial(cfg) {
	return new THREE.MeshPhysicalMaterial({
		name: cfg.name,
		color: cfg.color || '#88ddff',
		metalness: 0,
		roughness: 0.02,
		transparent: true,
		opacity: cfg.opacity ?? 0.2,
		ior: cfg.ior || 1.5,
		envMapIntensity: 2.0,
		clearcoat: 0.3,
		clearcoatRoughness: 0.1,
		side: THREE.DoubleSide,
		depthWrite: false,
	})
}

/**
 * 创建线框材质配置。
 * 线框不是真实 Mesh 材质，而是边线覆盖层；
 * 返回配置标记对象，由应用层构建 EdgesGeometry + LineSegments。
 */
function createWireframeMaterial(cfg) {
	return {
		isWireframe: true,
		color: cfg.color || '#00ffff',
		edgeThreshold: cfg.edgeThreshold || 45,
	}
}

// ========== 材质配置器 ==========

/**
 * GLB 模型材质统一配置入口。
 *
 * 维护一份预置材质库（纯色 / 贴图 / 金属 / 半透明 / 玻璃 / 线框 / 其它），
 * 读取配置数组中按 meshName 记录的材质分配，
 * 批量覆盖到已加载的 GLB 模型网格上。
 *
 * 材质库数据来自 material-library.json，可通过构造参数整体替换；
 * 纹理等资源地址按 libraryBaseUrl 解析。
 *
 * matKey 支持两种格式：
 * - 材质编辑器 ID 格式："m1"、"m46"（从导出的 JSON 直接读取）
 * - 类型_索引 格式："tex_0"、"solid_3"
 */
export class MaterialConfigurator {
	lib
	renderer
	libraryBaseUrl
	version = 1
	/** 材质库是否已加载（避免未加载时误用空库） */
	loaded = false
	/** ID → { type, idx } 映射表 */
	idMap = new Map()
	/** matKey → 材质实例缓存（同一 key 复用同一实例，避免 GPU 资源重复创建） */
	materialCache = new Map()
	/** 边线 LineBasicMaterial 缓存：按颜色复用（按实例隔离，避免多 viewer 互相释放） */
	edgeLineMatCache = new Map()

	/**
	 * @param {THREE.WebGLRenderer} [renderer]
	 * @param {{ library?: Object, libraryBaseUrl?: string }} [options]
	 *   library: 同步传入的完整材质库配置；缺省时由 bimControls 共享材质库自动注入
	 *   libraryBaseUrl: 纹理等资源的根路径，缺省 './cdn/assets'
	 */
	constructor(renderer, options = {}) {
		this.renderer = renderer
		this.libraryBaseUrl = options.libraryBaseUrl || DEFAULT_LIBRARY_BASE_URL
		this.lib = createEmptyLibrary()
		if (options.library) {
			this.lib = normalizeLibrary(options.library)
			this.version = options.library?.version ?? 1
			this.loaded = true
		}
		this.buildIdMap()
	}

	/** 材质库是否已加载 */
	isLibraryLoaded() {
		return this.loaded
	}

	/** 遍历材质库，为每个条目的 id 字段建立快速查找索引 */
	buildIdMap() {
		this.idMap.clear()
		for (const type of LIBRARY_TYPES) {
			const items = this.lib[type]
			for (let i = 0; i < items.length; i++) {
				const id = items[i].id
				if (id) this.idMap.set(id, { type, idx: i })
			}
		}
	}

	/**
	 * 直接传入配置数组应用材质映射。
	 * @param {Array} arr - 材质配置数组
	 * @param {THREE.Object3D} model - 已加载的 GLB 模型根节点
	 * @param {string} [sourceId] - 模型来源 ID，用于过滤配置条目（对应 gltfSources[].id）
	 * @returns {{ hdrMeta: Object|null, appliedCount: number }}
	 */
	applyConfig(arr, model, sourceId) {
		if (!Array.isArray(arr)) return { hdrMeta: null, appliedCount: 0 }
		const { entries, hdrMeta } = this.parseStateArray(arr)
		const appliedCount = this.applyEntries(entries, model, sourceId)
		return { hdrMeta, appliedCount }
	}

	/** 解析 material-state.json 数组：分离网格材质条目和 HDR 元数据。 */
	parseStateArray(arr) {
		const entries = []
		let hdrMeta = null

		for (const item of arr) {
			if (!item || typeof item !== 'object') continue
			const obj = item

			if (obj.__hdrMeta === true) {
				hdrMeta = {
					__hdrMeta: true,
					envInt: obj.envInt ?? 0,
					bgInt: obj.bgInt ?? 1,
					exposure: obj.exposure ?? 1,
				}
				continue
			}

			if (typeof obj.meshName === 'string' && (typeof obj.modelId === 'string' || typeof obj.modelName === 'string')) {
				entries.push({
					modelId: obj.modelId ?? obj.modelName,
					meshName: obj.meshName,
					// 支持 matKey 或独立的 color 字段
					matKey: normalizeHexColor(obj.color) || obj.matKey || '',
				})
			}
		}

		return { entries, hdrMeta }
	}

	/** 遍历模型，按 meshName 匹配并应用 matKey 对应的材质。支持按 sourceId 过滤。 */
	applyEntries(entries, model, sourceId) {
		// 过滤 matKey 非空的条目，若有 sourceId 则只保留匹配的条目
		const relevant = entries.filter((e) => {
			if (!e.matKey) return false
			if (sourceId && e.modelId !== sourceId) return false
			return true
		})
		if (relevant.length === 0) return 0

		// meshName → matKey 快速查找
		const meshMap = new Map()
		for (const e of relevant) {
			meshMap.set(e.meshName, e.matKey)
		}

		let appliedCount = 0
		model.traverse((obj) => {
			const mesh = obj
			if (!mesh.isMesh || !mesh.name) return

			const matKey = meshMap.get(mesh.name.trim())
			if (!matKey) return

			const mat = this.getMaterialByKey(matKey)
			if (!mat) return

			// 线框材质：构建 EdgesGeometry + LineSegments 边线覆盖层
			if (mat.isWireframe) {
				this.applyWireframeToMesh(mesh, mat)
				mesh.userData._matKey = matKey
				appliedCount++
				return
			}

			if (!(mat instanceof THREE.Material)) {
				mesh.userData._matKey = matKey
				return
			}

			// 切换回普通材质时清除线框覆盖层
			clearWireframeFromMesh(mesh)
			mesh.material = mat
			mesh.userData._matKey = matKey
			appliedCount++
		})

		return appliedCount
	}

	/**
	 * 根据 matKey 获取材质实例（缓存复用）。
	 *
	 * 同一 matKey 始终返回同一实例，多个 mesh 共享引用，
	 * 避免重复创建材质和纹理导致的 GPU 内存暴涨。
	 *
	 * @param {string} matKey
	 * @returns {THREE.Material | Object | null}
	 */
	getMaterialByKey(matKey) {
		// 直接传入色值（#rgb / #rrggbb）时创建自定义纯色材质
		const customColor = normalizeHexColor(matKey)
		// 颜色统一按小写缓存，避免 #FF0000 / #ff0000 生成两份材质
		const cacheKey = customColor || matKey

		// 命中缓存直接返回
		if (this.materialCache.has(cacheKey)) {
			return this.materialCache.get(cacheKey)
		}

		let mat = null

		if (customColor) {
			mat = createColorMaterial(customColor)
		} else {
			// 优先按 ID 格式查找（材质编辑器导出的 "mN" 格式）
			const idEntry = this.idMap.get(matKey)
			if (idEntry) {
				mat = this.createMaterial(idEntry.type, idEntry.idx)
			} else {
				// 回退到 type_idx 格式
				const sepIdx = matKey.lastIndexOf('_')
				if (sepIdx >= 0) {
					const type = matKey.slice(0, sepIdx)
					const idx = parseInt(matKey.slice(sepIdx + 1), 10)
					if (!isNaN(idx)) {
						mat = this.createMaterial(type, idx)
					}
				}
			}
		}

		if (mat) this.materialCache.set(cacheKey, mat)
		return mat
	}

	/**
	 * 按类型和索引创建材质实例（底层工厂方法）。
	 * 每次调用返回新实例。上层应优先使用 getMaterialByKey（带缓存）。
	 *
	 * @param {string} type
	 * @param {number} idx
	 * @returns {THREE.Material | Object | null}
	 */
	createMaterial(type, idx) {
		const items = this.lib[type]
		if (!items || idx < 0 || idx >= items.length) return null

		switch (type) {
			case 'solid':
				return createSolidMaterial(items[idx])
			case 'tex':
				return createTexMaterial(items[idx], this.renderer, this.libraryBaseUrl)
			case 'metal':
				return createMetalMaterial(items[idx])
			case 'trans':
				return createTransMaterial(items[idx])
			case 'glass':
				return createGlassMaterial(items[idx])
			case 'wireframe':
				return createWireframeMaterial(items[idx])
			case 'other':
				return createOtherMaterial(items[idx])
			default:
				return null
		}
	}

	/** 获取材质库（只读引用，可直接读取各分类列表） */
	getLibrary() {
		return this.lib
	}

	/**
	 * 替换整个材质库，返回被替换的旧材质快照。
	 *
	 * 为保证运行中切库安全，这里不会立即 dispose 旧材质：
	 * 调用方必须先按网格记录的 matKey 重新绑定材质，再调用 disposeCacheSnapshot()。
	 *
	 * @param {Object} lib
	 * @returns {{ materials: THREE.Material[], edgeMaterials: THREE.LineBasicMaterial[] }}
	 */
	setLibrary(lib) {
		const snapshot = {
			materials: [...this.materialCache.values()],
			edgeMaterials: [...this.edgeLineMatCache.values()],
		}
		this.version = lib?.version ?? 1
		this.lib = normalizeLibrary(lib)
		this.buildIdMap()
		this.loaded = true
		this.materialCache.clear()
		this.edgeLineMatCache.clear()
		return snapshot
	}

	/**
	 * 为单个 mesh 应用线框边线覆盖层。
	 * 外部调用入口（bimControls.setPartMaterial 等复用此方法，共享实例内的边线材质缓存）。
	 * @param {THREE.Mesh} mesh
	 * @param {{ isWireframe: true, color: string, edgeThreshold: number }} wireCfg
	 */
	applyWireframeToMesh(mesh, wireCfg) {
		// 移除旧覆盖层、恢复并释放上一次 clone 出的底材质，避免反复切换时 clone 累积
		clearWireframeFromMesh(mesh)
		if (!mesh.userData._wireframeOriginalMaterial) {
			mesh.userData._wireframeOriginalMaterial = mesh.material
		}

		const edges = new THREE.EdgesGeometry(mesh.geometry, wireCfg.edgeThreshold)
		// 按颜色复用 LineBasicMaterial
		let lineMat = this.edgeLineMatCache.get(wireCfg.color)
		if (!lineMat) {
			lineMat = new THREE.LineBasicMaterial({
				color: wireCfg.color,
				depthTest: false,
				transparent: true,
				opacity: 0.9,
			})
			this.edgeLineMatCache.set(wireCfg.color, lineMat)
		}
		const lineSegments = new THREE.LineSegments(edges, lineMat)
		lineSegments.name = '_wireframeEdge'
		lineSegments.renderOrder = 1
		lineSegments.raycast = () => { }  // 不参与拾取
		mesh.add(lineSegments)

		// 克隆材质后再修改透明度，避免污染 materialCache 中的共享实例
		mesh.material = mesh.material.clone()
		mesh.material.transparent = true
		mesh.material.opacity = 0.15
		mesh.material.depthWrite = false
	}

	/** 释放材质实例及其引用的纹理（共享纹理去重，避免二次 dispose） */
	disposeMaterials(materials) {
		const disposedTextures = new Set()
		for (const mat of materials) {
			if (!mat || typeof mat.dispose !== 'function') continue
			for (const value of Object.values(mat)) {
				if (value && value.isTexture && !disposedTextures.has(value)) {
					disposedTextures.add(value)
					value.dispose()
				}
			}
			mat.dispose()
		}
	}

	/** 释放 setLibrary 返回的旧材质快照（须在网格材质重绑完成后调用） */
	disposeCacheSnapshot(snapshot, inUse) {
		if (!snapshot) return
		this.disposeMaterials(snapshot.materials.filter((mat) => !inUse?.has(mat)))
		for (const mat of snapshot.edgeMaterials) {
			if (inUse?.has(mat)) continue
			if (mat && typeof mat.dispose === 'function') mat.dispose()
		}
	}

	/** 清除材质实例缓存（释放 GPU 资源，下次 getMaterialByKey 会重新创建） */
	clearCache() {
		this.disposeMaterials(this.materialCache.values())
		this.materialCache.clear()

		// 释放边线 LineBasicMaterial 缓存
		for (const mat of this.edgeLineMatCache.values()) {
			mat.dispose()
		}
		this.edgeLineMatCache.clear()
	}
}
