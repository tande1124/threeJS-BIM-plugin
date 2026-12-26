/**
 * BIM 查看器宿主调用接口（bimControls）
 *
 * 供宿主项目在 InsBimPlusViewer 组件外部调用，覆盖模型加载、材质、
 * 环境、相机、部件、图层与生命周期等能力。
 *
 * 约定：
 * - 所有方法最后一个参数为 viewerId（可选，省略时操作第一个已注册实例）；
 * - 内部缓存与状态统一按 resolveViewerId 规范化后的 ID 隔离；
 * - 标注 @returns {Promise<...>} 的方法需要 await。
 *
 * 使用方式：
 *   import { bimControls } from '@ins/vam2-plugin-bim'
 */


import * as THREE from 'three'
import { getViewer, resolveViewerId } from './internal/viewerRegistry'
import { MaterialConfigurator, clearWireframeFromMesh, isHexColor, isOpacityLockedMaterial, filterConfigByModel } from '../core/loaders/MaterialConfigurator'
import {
	normalizeGeoConfig,
	resolveModelGeo,
	upsertModelGeo,
	cloneGeoConfig,
} from '../utils/geo-calibration'

/** 材质配置器缓存实例，按 viewerId 隔离 */
const _matCfgCache = new Map()
/** 当前材质配置，按 viewerId 隔离 */
const _materialConfigCache = new Map()
/** 共享材质库数据（所有 viewer 共用同一套配置） */
let _libraryData = null
/** 共享材质库加载 Promise（全局只请求一次，避免多场景重复拉取） */
let _libraryPromise = null
/** 双面渲染状态，按 viewerId 隔离（undefined = 未开启） */
const _doubleSidedState = new Map()
/** GLB 模型全局透明度，按 viewerId 隔离（undefined = 未设置） */
const _modelOpacityState = new Map()
/** 材质透明度原始状态缓存，避免覆盖材质自身的 transparent/opacity */
const _materialOpacityOrigin = new WeakMap()
/** 地理配准配置（base + models），按 viewerId 隔离 */
const _geoConfigCache = new Map()

/**
 * 材质是否自带透明度（玻璃、半透明、带 alpha 的自定义色值）。
 * 自带透明度优先于全局透明度，避免整体调透明时把单独设置过的构件冲掉。
 */
function _hasOwnTransparency(mat) {
	// 贴图材质、8 位色值显式透明度材质固定自身外观，始终以自身值为准
	if (isOpacityLockedMaterial(mat)) return true
	// 已被全局透明度改写过时以首次快照为基准，避免把全局值误判成材质自身透明度
	const base = _materialOpacityOrigin.get(mat) || mat
	return base.transparent === true && base.opacity < 1
}

/** 将透明度应用到一个材质；opacity >= 1 时恢复原始状态 */
function _setMaterialOpacity(mat, opacity) {
	if (!mat) return

	if (opacity >= 1) {
		const origin = _materialOpacityOrigin.get(mat)
		if (!origin) return
		mat.transparent = origin.transparent
		mat.opacity = origin.opacity
		mat.needsUpdate = true
		_materialOpacityOrigin.delete(mat)
		return
	}

	// 自带透明度的材质保持自身值：整体设为 0 时，单独设为 50% 的构件仍保持 50%
	if (_hasOwnTransparency(mat)) return

	if (!_materialOpacityOrigin.has(mat)) {
		_materialOpacityOrigin.set(mat, { transparent: mat.transparent, opacity: mat.opacity })
	}
	mat.transparent = true
	mat.opacity = opacity
	mat.needsUpdate = true
}

/** 将透明度应用到一个对象下所有网格/线/点材质的（共享材质只处理一次） */
function _setObjectOpacity(object, opacity) {
	if (!object) return
	const materials = new Set()
	object.traverse((obj) => {
		if (!obj.isMesh && !obj.isLine && !obj.isLineSegments && !obj.isPoints) return
		if (Array.isArray(obj.material)) {
			for (const mat of obj.material) {
				if (mat?.isMaterial) materials.add(mat)
			}
		} else if (obj.material?.isMaterial) {
			materials.add(obj.material)
		}
	})
	for (const mat of materials) _setMaterialOpacity(mat, opacity)
}

/** 材质变更后沿用当前全局透明度 */
function _applyGlobalOpacityToPart(part, viewerId) {
	const opacity = _getModelOpacity(viewerId)
	if (opacity === undefined || opacity >= 1) return
	_setObjectOpacity(part, opacity)
}

/** 统一 cache 键：把 viewerId 规范化为实际注册 ID */
function _viewerKey(viewerId) {
	return resolveViewerId(viewerId)
}

/** 获取指定 viewer 的 GLB 模型根节点 */
function _getGltfRoot(viewerId) {
	return getViewer(viewerId)?.getGltfModelLoader()?.root ?? null
}

/** 场景材质配置是否需要材质库（仅库 ID 需要，自定义色值不需要） */
function _configNeedsLibrary(config) {
	return Array.isArray(config) && config.some((item) => {
		const key = item?.matKey ?? item?.color
		return !!key && !isHexColor(key)
	})
}

/** 当前记录的全局模型透明度 */
function _getModelOpacity(viewerId) {
	return _modelOpacityState.get(_viewerKey(viewerId))
}

/** 材质资源根路径（相对页面地址） */
const MATERIAL_LIBRARY_BASE = './cdn/assets'
/** 共享材质库配置文件地址 */
const MATERIAL_LIBRARY_URL = `${MATERIAL_LIBRARY_BASE}/material-library.json`

/** 把共享材质库应用到所有已创建的 viewer */
function _applyLibraryToAllViewers(lib) {
	for (const key of [..._matCfgCache.keys()]) {
		if (getViewer(key)) _setMaterialLibrary(lib, key)
	}
}

/**
 * 加载共享材质库：全局只请求一次，所有场景复用同一份配置。
 * 失败时允许后续调用重试，不阻塞 viewer 初始化。
 * @returns {Promise<Object|null>}
 */
function _loadSharedMaterialLibrary() {
	if (_libraryData) return Promise.resolve(_libraryData)
	if (_libraryPromise) return _libraryPromise

	_libraryPromise = (async () => {
		try {
			const res = await fetch(MATERIAL_LIBRARY_URL)
			if (!res.ok) throw new Error(`HTTP ${res.status}`)
			_libraryData = await res.json()
			_applyLibraryToAllViewers(_libraryData)
			return _libraryData
		} catch (error) {
			console.warn('[bimControls] 材质库加载失败，材质映射将不生效', MATERIAL_LIBRARY_URL, error)
			_libraryPromise = null // 允许重试
			return null
		}
	})()
	return _libraryPromise
}


const ServerService = ''

/**
 * 根据当前页面地址动态计算服务基址。
 */
export function getServiceBaseUrl() {
	const cleanHref = window.location.href.split('#')[0].split('?')[0]
	return new URL('.', cleanHref).href.replace(/\/$/, '')
}

/** 获取指定 viewer 的材质配置器（懒创建，共享材质库就绪时直接注入） */
function _getMatCfg(viewerId) {
	const key = _viewerKey(viewerId)
	const c = getViewer(key)
	if (!c) return null
	if (!_matCfgCache.has(key)) {
		// 共享材质库已就绪时直接注入，避免每个 viewer 重复请求
		_matCfgCache.set(key, new MaterialConfigurator(c.renderer, {
			library: _libraryData,
			libraryBaseUrl: MATERIAL_LIBRARY_BASE,
		}))
		if (!_libraryData) _loadSharedMaterialLibrary()
	}
	return _matCfgCache.get(key)
}

/** 按网格记录的 matKey 重新绑定材质（材质库整体替换后使用） */
function _rebindModelMaterials(model, matCfg) {
	model.traverse((obj) => {
		const mesh = obj
		if (!mesh.isMesh) return
		const matKey = mesh.userData._matKey
		if (!matKey) return
		const mat = matCfg.getMaterialByKey(matKey)
		if (!mat) return
		if (mat.isWireframe) {
			matCfg.applyWireframeToMesh(mesh, mat)
			return
		}
		if (mat instanceof THREE.Material) mesh.material = mat
	})
}

/**
 * 内部：整体替换共享材质库，并重新绑定所有已加载模型的材质。
 * 旧材质会在重绑完成后才释放，避免模型引用被提前 dispose 的材质。
 * @param {Object} lib - 材质库配置（支持 { categories: {...} } 或扁平分类结构）
 * @param {string} [viewerId]
 * @returns {boolean}
 */
function _setMaterialLibrary(lib, viewerId) {
	const matCfg = _getMatCfg(viewerId)
	if (!matCfg || !lib) return false
	const key = _viewerKey(viewerId)

	const snapshot = matCfg.setLibrary(lib)
	const root = _getGltfRoot(viewerId)
	if (root) {
		const config = _materialConfigCache.get(key)
		const opacity = _getModelOpacity(key)
		for (const model of root.children) {
			// 先按 matKey 重绑，再应用场景配置覆盖，最后沿用全局透明度
			_rebindModelMaterials(model, matCfg)
			if (config) matCfg.applyConfig(config, model, model.userData?.sourceId)
			if (opacity !== undefined) _setObjectOpacity(model, opacity)
		}
	}

	// 收集仍被网格引用的旧材质（含线框底层材质），避免释放后模型材质失效
	const inUse = new Set()
	root?.traverse((obj) => {
		if (!obj.isMesh && !obj.isLineSegments) return
		if (obj.material) inUse.add(obj.material)
		const originalMat = obj.userData?._wireframeOriginalMaterial
		if (originalMat) inUse.add(originalMat)
	})
	matCfg.disposeCacheSnapshot(snapshot, inUse)
	return true
}


/**
 * ========================================= BIM 查看器外部操作接口===========================================================
 */
const bimControls = {
	// TODO ========== 数据加载 ==========

	/**
	 * 加载 3D Tiles 地形。
	 * @param {Array<{id: string, url: string, name?: string, visible?: boolean}>} sources
	 * @param {string} [viewerId]
	 */
	async loadTilesets(sources, viewerId) {
		const c = getViewer(viewerId)
		if (!c || !sources?.length) return
		const mapped = sources.map((s) => {
			let url = s.url
			if (!/^https?:\/\//i.test(url)) {
				url = /^https?:\/\//i.test(ServerService)
					? `${ServerService.replace(/\/$/, '')}${s.url}`
					: getServiceBaseUrl() + `/${ServerService}${s.url}`
			}
			return { id: s.id, name: s.name || s.id, kind: 'terrain', url }
		})
		await c.loadScene(mapped)

		for (const s of sources) {
			if (s.visible === false) {
				c.setModelVisible(s.id, false, '3dtiles')
			}
		}

		this.refreshSceneShadows(viewerId)
	},

	/**
	 * 依次加载 GLTF/GLB 模型。
	 * @param {Array<{id: string, url: string, name?: string, visible?: boolean}>} sources
	 * @param {Object} [geoOrigin] - 地理配准原点
	 * @param {string} [viewerId]
	 * @param {{ onModelLoaded?: Function, onError?: Function }} [callbacks]
	 */
	async loadGltfModels(sources, geoOrigin, viewerId, callbacks) {
		const c = getViewer(viewerId)
		if (!c || !sources?.length) return
		const key = _viewerKey(viewerId)
		const loader = c.getGltfModelLoader()
		const matCfg = _getMatCfg(viewerId)
		const matConfig = _materialConfigCache.get(key)
		// 仅当配置引用材质库 ID 时才等待共享材质库；纯色值配置无需加载
		if (_configNeedsLibrary(matConfig)) await _loadSharedMaterialLibrary()
		// 未显式传入时复用当前 viewer 的配准配置，其次当前场景默认配置（window._geoInfoConfig），
		// 叠加加载（如页面里的 loadBIMOverlay）不传 geoOrigin 也能对齐
		const effectiveRaw = geoOrigin || (key != null ? _geoConfigCache.get(key) : null) || window._geoInfoConfig
		const geoConfig = normalizeGeoConfig(effectiveRaw)
		if (geoOrigin && geoConfig && key != null) _geoConfigCache.set(key, geoConfig)

		let loadedAny = false
		for (const source of sources) {
			try {
				// 按模型 ID 解析各自的绝对参数；无条目时继承基准
				const geo = geoConfig ? resolveModelGeo(geoConfig, source.id) : effectiveRaw
				const model = await loader.loadGltf(source.url, { geo, id: source.id, name: source.name })
				loadedAny = true

				if (matConfig && matCfg) {
					matCfg.applyConfig(matConfig, model, source.id)
				}

				// 已设置过全局透明度时，新加载的模型立即同步
				const modelOpacity = _getModelOpacity(key)
				if (modelOpacity !== undefined) _setObjectOpacity(model, modelOpacity)

				if (source.visible === false) {
					model.visible = false
				}
				if (callbacks?.onModelLoaded) {
					callbacks.onModelLoaded(source.id, source.url, model)
				} else {
					console.log(`已加载模型: ${source.id} (${source.url})`)
				}
			} catch (error) {
				if (callbacks?.onError) {
					callbacks.onError(error, source.id, source.url)
				} else {
					console.error(`模型加载失败: ${source.url}`, error)
				}
			}
		}
		// 全局描边已开启时，新加载的模型也需要同步生成边线（未开启则内部直接跳过）
		if (loadedAny) getViewer(viewerId)?.refreshOutline?.()
	},



	// TODO ========== 配置管理（整体替换） ==========

	/**
	 * 应用环境配置（天空/HDR/光照/曝光）。
	 * @param {Object} config
	 * @param {string} [viewerId]
	 */
	async applyEnvConfig(config, viewerId) {
		const env = config || window._envConfig
		await getViewer(viewerId)?.applyEnvConfig(env)
	},

	/**
	 * 应用材质映射配置，并重新应用到所有已加载 GLB 模型。
	 * @param {Array} config
	 * @param {string} [viewerId]
	 */
	async applyMaterialConfig(config, viewerId) {
		const matCfg = _getMatCfg(viewerId)
		if (!matCfg) return
		const key = _viewerKey(viewerId)
		_materialConfigCache.set(key, config)
		// 自定义色值（#rrggbb）不依赖材质库，仅在有库 ID 时才加载共享材质库
		if (_configNeedsLibrary(config)) await _loadSharedMaterialLibrary()

		const root = _getGltfRoot(viewerId)
		const opacity = _getModelOpacity(key)
		if (root) {
			for (const model of root.children) {
				matCfg.applyConfig(config, model, model.userData?.sourceId)
				// 重新分配材质后沿用当前全局透明度
				if (opacity !== undefined) _setObjectOpacity(model, opacity)
			}
		}
	},

	/**
	 * 设置相机位置和观察目标。
	 * @param {{ position?: {x,y,z}, target?: {x,y,z} }} cfg
	 * @param {string} [viewerId]
	 */
	applyCameraConfig(cfg, viewerId) {
		getViewer(viewerId)?.applyCameraConfig(cfg)
	},

	/**
	 * 获取当前相机位置和观察目标。
	 * @param {string} [viewerId]
	 * @returns {{ position: {x,y,z}, target: {x,y,z} } | null}
	 */
	getCameraInfo(viewerId) {
		const c = getViewer(viewerId)
		if (!c?.cameraManager?.camera) return null
		const pos = c.cameraManager.camera.position
		const tgt = c.cameraManager.controls?.target
		if (!tgt) return null
		return {
			position: { x: pos.x, y: pos.y, z: pos.z },
			target: { x: tgt.x, y: tgt.y, z: tgt.z },
		}
	},

	/**
	 * 回归视角。
	 * @param {Object} [cameraConfig]
	 * @param {number} [duration=3000]
	 * @param {string} [viewerId]
	 */
	resetCamera(cameraConfig, duration = 3000, viewerId) {
		getViewer(viewerId)?.resetCamera(cameraConfig, duration)
	},


	// TODO========== 运行时细粒度调参 ==========

	/**
	 * 修改单个环境参数并立即生效。
	 * @param {string} key
	 * @param {*} value
	 * @param {string} [viewerId]
	 */
	setEnvParam(key, value, viewerId) {
		const env = getViewer(viewerId)?.environment
		if (!env?.config) return

		const parts = key.split('.')
		let obj = env.config
		for (let i = 0; i < parts.length - 1; i++) {
			if (!obj[parts[i]]) obj[parts[i]] = {}
			obj = obj[parts[i]]
		}
		obj[parts.at(-1)] = value

		if (parts[0] === 'bloom') {
			env.applyBloom(env.config.bloom)
		} else {
			env.applyAllParams()
		}
	},

	/**
	 * 返回当前环境配置对象（只读快照）。
	 * @param {string} [viewerId]
	 * @returns {Object|null}
	 */
	getEnvConfig(viewerId) {
		return getViewer(viewerId)?.environment?.getConfig() ?? null
	},


	// TODO ========== 部件操作 ==========

	/**
	 * 通过来源 ID 获取模型结构树。
	 * @param {string} id
	 * @param {string} [viewerId]
	 * @returns {Object|null}
	 */
	getModelTreeById(id, viewerId) {
		return getViewer(viewerId)?.getGltfModelLoader()?.getModelTreeById(id) ?? null
	},

	/**
	 * 设置 GLB 模型的爆炸视图（拆解）距离。
	 * @param {string} id - 模型来源 ID
	 * @param {number} factor - 拆解系数（0~1），0 为合拢状态
	 * @param {string} [viewerId]
	 * @returns {boolean}
	 */
	decomposeModel(id, factor, viewerId) {
		return getViewer(viewerId)?.getGltfModelLoader()?.setDecomposeById(id, factor) ?? false
	},

	/**
	 * 按名称查找部件，返回结构化信息。
	 * @param {string} name
	 * @param {string} [viewerId]
	 * @returns {Object|null}
	 */
	findPartByName(name, viewerId) {
		return getViewer(viewerId)?.getGltfModelLoader()?.findPartByName(name) ?? null
	},

	/**
	 * 按 name 修改部件材质。
	 * @param {string} name
	 * @param {string|THREE.Material} matKey - 材质库 ID（如 "m5"）、自定义色值（如 "#ff0000"）或材质实例
	 * @param {string} [viewerId]
	 * @returns {boolean}
	 */
	setPartMaterial(name, matKey, viewerId) {
		const info = this.findPartByName(name, viewerId)
		if (!info) {
			console.warn(`部件 "${name}" 未找到`)
			return false
		}
		const part = info.object
		// 统一收口：材质变更后沿用全局透明度
		const finish = () => {
			_applyGlobalOpacityToPart(part, viewerId)
			return true
		}

		if (!matKey) {
			part.traverse((c) => {
				if (!c.isMesh) return
				// 清除线框覆盖层并释放克隆材质
				clearWireframeFromMesh(c)
				if (c.userData._gltfOriginalMaterial) {
					if (c.material !== c.userData._gltfOriginalMaterial && typeof c.material.dispose === 'function') {
						c.material.dispose()
					}
					c.material = c.userData._gltfOriginalMaterial
				}
				// 已恢复原始材质，清除材质库绑定标记
				delete c.userData._matKey
			})
			return finish()
		}

		if (typeof matKey === 'string') {
			const matCfg = _getMatCfg(viewerId)
			if (!matCfg) return false
			if (!matCfg.isLibraryLoaded() && !isHexColor(matKey)) {
				console.warn('[bimControls] 材质库尚未加载，请确认 material-library.json 已部署且可访问')
				return false
			}
			const mat = matCfg.getMaterialByKey(matKey)
			if (!mat) return false

			if (mat.isWireframe) {
				part.traverse((mesh) => {
					if (mesh.isMesh) {
						matCfg.applyWireframeToMesh(mesh, mat)
						mesh.userData._matKey = matKey
					}
				})
				return finish()
			}

			if (!mat.isMaterial) return false
			// 应用新材质后，继承当前双面渲染状态
			const dsEnabled = _doubleSidedState.get(_viewerKey(viewerId))
			part.traverse((c) => {
				if (c.isMesh) {
					clearWireframeFromMesh(c)
					c.material = mat
					c.userData._matKey = matKey
					if (dsEnabled) {
						mat.side = THREE.DoubleSide
						mat.needsUpdate = true
					}
				}
			})
			return finish()
		}

		// 外部直接传入材质实例，无法通过材质库重建，清除绑定标记
		const dsEnabled = _doubleSidedState.get(_viewerKey(viewerId))
		part.traverse((c) => {
			if (c.isMesh) {
				clearWireframeFromMesh(c)
				c.material = matKey
				delete c.userData._matKey
				if (dsEnabled && matKey.isMaterial) {
					matKey.side = THREE.DoubleSide
					matKey.needsUpdate = true
				}
			}
		})
		return finish()
	},

	/**
	 * 按 name 设置部件显隐。
	 * @param {string} name
	 * @param {boolean} visible
	 * @param {string} [viewerId]
	 * @returns {boolean}
	 */
	setPartVisible(name, visible, viewerId) {
		this.clearHighlight(viewerId)
		const info = this.findPartByName(name, viewerId)
		if (!info) return false
		info.object.visible = visible
		return true
	},

	/**
	 * 按 name 高亮部件（半透明 + 轮廓线）并飞行聚焦。
	 * @param {string} name
	 * @param {string} [viewerId]
	 * @returns {Object|false}
	 */
	highlightPart(name, viewerId) {
		const c = getViewer(viewerId)
		const loader = c?.getGltfModelLoader()
		const info = this.findPartByName(name, viewerId)
		if (!info || !loader) return false
		loader.highlight(info.object)
		loader.flyToObject(info.object)
		console.log(`已高亮部件 "${name}"`, info)
		return info
	},

	/** 清除当前高亮 */
	clearHighlight(viewerId) {
		getViewer(viewerId)?.clearGltfHighlight()
	},


	// TODO ========== 图层控制 ==========

	/** 控制环境贴图是否启用 */
	controlEnvEnabled(enabled, viewerId) {
		getViewer(viewerId)?.environment.controlEnvMapEnabled(enabled)
	},

	/** 显示/隐藏灯光方向辅助线 */
	toggleLightHelper(show, viewerId) {
		getViewer(viewerId)?.environment.toggleLightHelper(show)
	},

	/**
	 * 刷新场景阴影设置（模型加载后调用）。
	 * @param {string} [viewerId]
	 */
	refreshSceneShadows(viewerId) {
		const env = getViewer(viewerId)?.environment
		if (!env?.dirLight) return
		const shadowEnabled = env.config?.dirLight?.shadow?.enabled ?? true
		env._setMeshShadows(shadowEnabled)
		env._autoFitShadowCamera()
	},

	/**
	 * 根据来源 ID 设置模型显隐。
	 * @param {string} id
	 * @param {boolean} visible
	 * @param {'3dtiles'|'glb'|'gltf'} [type]
	 * @param {string} [viewerId]
	 * @returns {boolean}
	 */
	setModelVisible(id, visible, type, viewerId) {
		return getViewer(viewerId)?.setModelVisible(id, visible, type) ?? false
	},

	/**
	 * 按类型批量设置所有模型的显隐。
	 * @param {'3dtiles'|'glb'|'gltf'} type
	 * @param {boolean} visible
	 * @param {string} [viewerId]
	 */
	setModelVisibleByType(type, visible, viewerId) {
		const c = getViewer(viewerId)
		if (!c) return

		if (type === '3dtiles') {
			for (const tr of c.tileModelLoader.tilesRenderers) {
				tr.group.visible = visible
			}
			return
		}

		if (type === 'glb' || type === 'gltf') {
			const root = _getGltfRoot(viewerId)
			if (!root) return
			for (const model of root.children) {
				model.visible = visible
			}
		}
	},

	/**
	 * 按类型获取已加载模型的基本信息（名称、显隐、透明度）。
	 * @param {'3dtiles'|'glb'|'gltf'} type - 模型类型
	 * @param {string} [viewerId]
	 * @returns {Array<{ id: string, name: string, visible: boolean, opacity: number, type: string }>}
	 *   按加载顺序返回；类型不支持或 viewer 不存在时返回空数组
	 */
	getModelsInfoByType(type, viewerId) {
		const c = getViewer(viewerId)
		if (!c) return []

		if (type === '3dtiles') {
			const loader = c.tileModelLoader
			const opacity = loader.getTilesOpacity()
			return loader.tilesRenderers.map((tr) => ({
				id: tr.group.userData.sourceId || '',
				name: tr.group.userData.displayName || tr.group.userData.sourceId || '',
				visible: tr.group.visible,
				opacity,
				type: '3dtiles',
			}))
		}

		if (type === 'glb' || type === 'gltf') {
			const root = _getGltfRoot(viewerId)
			if (!root) return []
			const opacity = _getModelOpacity(viewerId) ?? 1
			return root.children.map((model) => ({
				id: model.userData?.sourceId || '',
				name: model.userData?.displayName || model.name || model.userData?.sourceId || '',
				visible: model.visible,
				opacity,
				type: 'glb',
			}))
		}

		return []
	},

	/**
	 * 设置所有地形瓦片的透明度。
	 * @param {number} opacity - 0~1
	 * @param {string} [viewerId]
	 */
	setTilesOpacity(opacity, viewerId) {
		getViewer(viewerId)?.setTilesOpacity(opacity)
	},


	/**
	 * 设置所有已加载 GLB 模型的透明度（0~1），传 1 恢复材质原始透明度。
	 * 只作用于 gltf-root 下的模型，不影响 3D Tiles / GeoJSON 等图层；
	 * 后续加载模型或切换部件材质时会自动沿用当前透明度。
	 * @param {number} opacity
	 * @param {string} [viewerId]
	 * @returns {boolean}
	 */
	setModelsOpacity(opacity, viewerId) {
		const root = _getGltfRoot(viewerId)
		if (!root) return false

		const value = Number(opacity)
		if (!Number.isFinite(value)) return false
		const clamped = Math.min(1, Math.max(0, value))

		_modelOpacityState.set(_viewerKey(viewerId), clamped)
		for (const model of root.children) {
			_setObjectOpacity(model, clamped)
		}
		return true
	},

	/**
	 * 获取所有 GLB 模型当前的全局透明度。
	 * @param {string} [viewerId]
	 * @returns {number} 未设置时返回 1
	 */
	getModelsOpacity(viewerId) {
		return _getModelOpacity(viewerId) ?? 1
	},

	/**
	 * 根据来源 ID 移除模型。
	 * @param {string} id
	 * @param {'3dtiles'|'glb'|'gltf'} [type]
	 * @param {boolean} [clearCache=true] - 是否同步清理该模型在材质配置缓存中的条目
	 * @param {string} [viewerId]
	 * @returns {boolean}
	 */
	removeModel(id, type, clearCache = true, viewerId) {
		const removed = getViewer(viewerId)?.removeModel(id, type) ?? false
		// 材质配置只作用于 GLB，移除地形时不能牵连同 id 的模型配置
		if (removed && clearCache && id && type !== '3dtiles') {
			const key = _viewerKey(viewerId)
			const config = _materialConfigCache.get(key)
			if (Array.isArray(config)) {
				_materialConfigCache.set(key, filterConfigByModel(config, id))
			}
		}
		return removed
	},

	/** 获取当前双透视模式状态 */
	getDualPass(viewerId) {
		return getViewer(viewerId)?.getDualPass() ?? false
	},

	/** 切换双相机透视渲染模式 */
	setDualPass(enabled, viewerId) {
		getViewer(viewerId)?.setDualPass(enabled)
	},

	/**
	 * 开启/关闭遮挡白边（地图配准专用）。
	 * 开启后 BIM 被地形遮挡的部分以外廓细白线叠加显示，BIM 自身内部遮挡不产生白线；
	 * 双透视模式下自动不生效。
	 * @param {boolean} enabled
	 * @param {string} [viewerId]
	 */
	setOccludedSilhouette(enabled, viewerId) {
		getViewer(viewerId)?.setOccludedSilhouette(!!enabled)
	},

	/**
	 * 开启/关闭环绕视角约束（把视角锁定在模型范围内，默认关闭）。
	 * 开启后相机绕模型 360° 自由水平旋转；平移可用但 target 被夹紧在模型范围内；俯仰角受限、缩放收紧。
	 * @param {boolean} enabled
	 * @param {object} [options] - 可含 min/max（俯仰角）、azimuthSpan（方位角范围，默认不限制）、radius（包围球半径）、maxDistanceFactor（距离系数）、center（平移夹紧中心，缺省用当前 target）
	 * @param {string} [viewerId]
	 */
	setOrbitConstraint(enabled, options, viewerId) {
		getViewer(viewerId)?.setOrbitConstraint(!!enabled, options)
	},

	/**
	 * 开启/关闭「点击选中部件」。
	 * 关闭时不高亮、不飞行聚焦；suppressPickEvent=true 时连 onGltfPick / structure-click 也不触发。
	 * @param {boolean} enabled
	 * @param {boolean} [suppressPickEvent=false] - 是否抑制拾取事件回调
	 * @param {string} [viewerId]
	 */
	setClickPickEnabled(enabled, suppressPickEvent = false, viewerId) {
		getViewer(viewerId)?.setClickPickEnabled(!!enabled, !!suppressPickEvent)
	},

	/**
	 * 根据来源 ID 飞行定位到指定模型。
	 * @param {string} id
	 * @param {number} [duration=3000]
	 * @param {'3dtiles'|'glb'|'gltf'} [type]
	 * @param {string} [viewerId]
	 * @returns {boolean}
	 */
	flyToModel(id, duration = 3000, type, viewerId) {
		return getViewer(viewerId)?.flyToModel(id, duration, type) ?? false
	},

	/**
	 * 读取 GLB 模型当前的配准参数（从模型世界位姿反算，而非读取传入缓存）。
	 * 与 setGltfGeoOrigin 的入参同构，可直接比较「保存值」与「实际落点」。
	 * @param {string} [viewerId]
	 * @returns {Object|null}
	 */
	getGltfGeoOrigin(viewerId) {
		return getViewer(viewerId)?.getGltfGeoOrigin?.() ?? null
	},

	/**
	 * 读取指定模型当前的配准参数（从世界位姿反算；无法反算时回退配置解析值）。
	 * @param {string} sourceId - 模型来源 ID
	 * @param {string} [viewerId]
	 * @returns {Object|null}
	 */
	getModelGeoOrigin(sourceId, viewerId) {
		const actual = getViewer(viewerId)?.getGltfGeoOrigin?.(sourceId)
		if (actual) return actual
		const cfg = this.getGeoConfig(viewerId)
		return cfg ? resolveModelGeo(cfg, sourceId) : null
	},

	/**
	 * 获取当前 viewer 的配准配置（base + models 结构副本）。
	 * @param {string} [viewerId]
	 * @returns {Object|null}
	 */
	getGeoConfig(viewerId) {
		const key = _viewerKey(viewerId)
		const cached = key != null ? _geoConfigCache.get(key) : null
		return cloneGeoConfig(cached || normalizeGeoConfig(window._geoInfoConfig))
	},

	/**
	 * 清空指定 viewer（或全部）的配准配置缓存，用于切换场景时避免沿用旧参数。
	 * @param {string} [viewerId]
	 */
	clearGeoConfig(viewerId) {
		if (viewerId !== undefined) {
			const key = _viewerKey(viewerId)
			if (key != null) _geoConfigCache.delete(key)
		} else {
			_geoConfigCache.clear()
		}
		window._geoInfoConfig = null
	},

	/**
	 * 动态更新 GLB 模型的配准配置（无需重新加载模型）。
	 *
	 * 支持多模型配置（base + 每模型增量/独立条目）与扁平参数（整体视为 base）。
	 * 仅影响 GLB 模型，3D Tiles 不受影响。
	 * @param {Object} newGeoInfo - 多模型配准配置或扁平绝对参数
	 * @param {string} [viewerId]
	 * @returns {Promise<boolean>}
	 */
	async setGltfGeoOrigin(newGeoInfo, viewerId) {
		const config = normalizeGeoConfig(newGeoInfo)
		if (!config) return false
		// 关闭全局描边，避免影响模型偏移效果
		this.setGlobalOutline(false, viewerId)
		// 同步配置缓存，保证后续叠加加载的模型使用同一套配准参数
		const key = _viewerKey(viewerId)
		if (key != null) _geoConfigCache.set(key, config)
		window._geoInfoConfig = config
		return getViewer(viewerId)?.setGltfGeoOrigin(config) ?? false
	},

	/**
	 * 只更新指定模型的配准参数（写入该模型自己的增量/独立条目，其他模型不变）。
	 * @param {string} sourceId - 模型来源 ID
	 * @param {Object} geoInfo - 该模型的绝对配准参数
	 * @param {string} [viewerId]
	 * @returns {Promise<boolean>}
	 */
	async setModelGeoOrigin(sourceId, geoInfo, viewerId) {
		const key = _viewerKey(viewerId)
		const current = (key != null ? _geoConfigCache.get(key) : null) || normalizeGeoConfig(window._geoInfoConfig)
		const next = upsertModelGeo(current, sourceId, geoInfo)
		if (!next) return false
		this.setGlobalOutline(false, viewerId)
		if (key != null) _geoConfigCache.set(key, next)
		window._geoInfoConfig = next
		// 只重新定位该模型，避免其他模型重复套矩阵与自检日志
		const geo = resolveModelGeo(next, sourceId)
		if (!geo) return false
		return getViewer(viewerId)?.setModelGeoOrigin?.(sourceId, geo) ?? false
	},



	// TODO ========== 全局描边 ==========

	/**
	 * 开启或关闭全局描边（EdgesGeometry 边线覆盖层）。
	 * 仅对 GLB/GLTF 模型生效，不影响 3D Tiles 地形。
	 * @param {boolean} enabled - 是否开启
	 * @param {string} [viewerId] - 查看器 ID，省略时操作第一个实例
	 */
	setGlobalOutline(enabled, viewerId) {
		getViewer(viewerId)?.setGlobalOutline(enabled)
	},

	/**
	 * 修改全局描边参数并立即重新生成（仅在已开启时生效）。
	 * @param {Object} options - 描边参数（只传需要修改的字段）
	 * @param {string} [options.color] - 描边颜色，如 '#ffff'
	 * @param {number} [options.threshold] - 边线角度阈值（度），越小边线越多
	 * @param {number} [options.opacity] - 透明度 0~1
	 * @param {string} [viewerId] - 查看器 ID，省略时操作第一个实例
	 */
	refreshOutline(options, viewerId) {
		getViewer(viewerId)?.refreshOutline(options)
	},

	/**
	 * 设置 GLB 模型是否双面渲染。
	 *
	 * 开启时保存每个材质的原始 side 值，再切换为 DoubleSide；
	 * 关闭时从保存的值恢复，保证回到初始状态。
	 * 注意：双面渲染会增加约 50% 的片元着色开销。
	 *
	 * @param {boolean} enabled - true 开启双面渲染，false 恢复初始状态
	 * @param {string} [sourceId] - 模型来源 ID，省略时对所有 GLB 模型生效
	 * @param {string} [viewerId]
	 * @returns {number} 受影响的材质数量
	 */
	setDoubleSided(enabled, sourceId, viewerId) {
		const loader = getViewer(viewerId)?.getGltfModelLoader()
		if (!loader) return 0

		// 规范化 viewerId 并记录状态，供后续材质替换时继承
		const resolvedId = _viewerKey(viewerId)
		_doubleSidedState.set(resolvedId, !!enabled)

		const seen = new Set()
		let count = 0

		const processMaterial = (mat) => {
			if (!mat || seen.has(mat)) return
			seen.add(mat)

			if (enabled) {
				// 首次开启时保存原始 side（后续开关复用该值）
				if (mat._dsOriginal === undefined) {
					mat._dsOriginal = mat.side
				}
				if (mat.side !== THREE.DoubleSide) {
					mat.side = THREE.DoubleSide
					mat.needsUpdate = true
					count++
				}
			} else {
				// 恢复保存的原始值，未保存则默认 FrontSide
				const original = mat._dsOriginal ?? THREE.FrontSide
				if (mat.side !== original) {
					mat.side = original
					mat.needsUpdate = true
					count++
				}
			}
		}

		const applyToModel = (model) => {
			model.traverse((obj) => {
				if (!obj.isMesh || !obj.material) return
				const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
				for (const mat of mats) processMaterial(mat)
			})
		}

		if (sourceId) {
			for (const model of loader.root.children) {
				if (model.userData?.sourceId === sourceId) {
					applyToModel(model)
					break
				}
			}
		} else {
			for (const model of loader.root.children) {
				applyToModel(model)
			}
		}
		return count
	},

	// ========== 生命周期 ==========

	/**
	 * 释放指定查看器的 bimControls 内部缓存 GPU 资源。
	 * @param {string} [viewerId] - 省略时释放所有
	 */
	dispose(viewerId) {
		if (viewerId !== undefined) {
			const key = resolveViewerId(viewerId) ?? viewerId
			const matCfg = _matCfgCache.get(key)
			if (matCfg) {
				matCfg.clearCache()
				_matCfgCache.delete(key)
			}
			_materialConfigCache.delete(key)
			_doubleSidedState.delete(key)
			_modelOpacityState.delete(key)
			_geoConfigCache.delete(key)
		} else {
			for (const [, matCfg] of _matCfgCache) matCfg.clearCache()
			_matCfgCache.clear()
			_materialConfigCache.clear()
			_doubleSidedState.clear()
			_modelOpacityState.clear()
			_geoConfigCache.clear()
		}
		window._geoInfoConfig = null
		window._envConfig = null
	},
}

export { bimControls }

// 所有场景共用同一套材质库：模块加载后预拉取一次，避免每个 viewer 重复请求
if (typeof window !== 'undefined') _loadSharedMaterialLibrary()