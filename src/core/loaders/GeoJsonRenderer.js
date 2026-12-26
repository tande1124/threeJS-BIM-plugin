import * as THREE from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { lonLatHeightToEcef } from '../../utils/geo-coordinate'

// ========== 常量 ==========

/** 一纬度 ≈ 米 */
const LAT_M = 110540
/** 一经度 ≈ 米（赤道），投影时按 cos(lat) 缩放 */
const LON_M = 111320
/** 贴地射线起点高度（场景 Y） */
const RAY_ORIGIN_Y = 8000
/** 线贴地加密间距（米） */
const LINE_DENSIFY_STEP = 25
/** 面轮廓贴地加密间距（米） */
const POLY_RING_DENSIFY_STEP = 20
/** 面三角化内部细分最大边长（米） */
const POLY_MAX_EDGE = 50
/** 面细分最大递归深度 */
const POLY_MAX_DEPTH = 4
/** 贴地高度网格基准间距（米） */
const GRID_STEP = 40
/** 贴地分帧时间预算（ms/帧） */
const DRAPE_FRAME_BUDGET = 30

// ========== GeoJSON 渲染器 ==========

/**
 * GeoJSON 渲染器：解析 GeoJSON 数据并将线/面渲染到 3D 场景中。
 *
 * 支持的几何类型：
 * - LineString / MultiLineString → Line2 像素宽度线
 * - Polygon / MultiPolygon → ShapeUtils 三角化填充 + Line2 轮廓
 *
 * 坐标转换：GeoJSON [lon, lat, height?] → ECEF → 场景局部坐标。
 */
export class GeoJsonRenderer {
	/** @type {Map<string, { group: THREE.Group, lines: Array, fills: Array, draping: boolean, _token: number }>} */
	_layers = new Map()

	// 贴地射线检测复用对象
	_raycaster = new THREE.Raycaster()
	_rayDown = new THREE.Vector3(0, -1, 0)
	_rayOrigin = new THREE.Vector3()

	// 全局高亮状态（同时只有一个要素被高亮）
	_highlightedLayerId = null
	_highlightedRef = null

	/**
	 * @param {Object} deps
	 * @param {THREE.Scene} deps.scene
	 * @param {THREE.WebGLRenderer} deps.renderer
	 * @param {Function} deps.getEcefToSceneTransform - () => THREE.Matrix4 | null
	 * @param {Function} [deps.getTilesRoot] - () => THREE.Object3D | null，3D Tiles 根节点（贴地射线检测用）
	 * @param {Function} [deps.getCameraManager] - () => CameraManager | null，飞行定位用
	 */
	constructor(deps) {
		this.deps = deps
		this._raycaster.far = 100000
	}

	// ========== 公共方法 ==========

	/**
	 * 添加一个 GeoJSON 图层。
	 * @param {string} id - 图层唯一标识
	 * @param {Object} geojson - GeoJSON FeatureCollection / Feature / Geometry
	 * @param {Object} [options]
	 * @param {string} [options.color='#4fd8e8'] - 线/填充颜色
	 * @param {number} [options.lineWidth=2] - 线宽（像素）
	 * @param {number} [options.fillOpacity=0.35] - 面填充透明度
	 * @param {boolean} [options.clampToGround=true] - 是否贴地（需要 3D Tiles 背景）
	 * @param {number} [options.height=0] - 统一抬高高度（米），仅 clampToGround=false 时生效
	 * @param {boolean} [options.showLabels=true] - 是否在要素中心显示 RefName 文本标签
	 * @param {number} [options.labelMaxDistance=0] - 标签最大可见距离（米），相机距离超过此值时隐藏标签，0 表示始终显示
	 * @param {Function} [options.onClampProgress] - 贴地进度回调 (done, total) => void
	 */
	addLayer(id, geojson, options = {}) {
		// 移除同 ID 旧图层
		this.removeLayer(id)

		const ecefToScene = this.deps.getEcefToSceneTransform?.()
		if (!ecefToScene) {
			console.warn('[GeoJsonRenderer] ECEF → 场景变换不可用，无法渲染 GeoJSON。')
			return
		}

		const color = options.color || '#4fd8e8'
		const lineWidth = options.lineWidth ?? 2
		const fillOpacity = options.fillOpacity ?? 0.35
		const clampToGround = options.clampToGround ?? true
		const heightOffset = (!clampToGround && options.height) ? options.height : 0
		const showLabels = options.showLabels ?? true

		const group = new THREE.Group()
		group.name = `geojson-${id}`
		this.deps.scene.add(group)

		const layer = { group, lines: [], fills: [], labels: [], draping: false, _token: 0, _clampToGround: clampToGround, _labelMaxDistance: options.labelMaxDistance ?? 0 }
		this._layers.set(id, layer)

		// 解析几何体
		const geoms = []
		this._collectGeoms(geojson, geoms)

		for (const g of geoms) {
			const propsColor = g.__props?.color
			const c = propsColor || color
			const refName = g.__props?.RefName || ''
			if (g.type === 'LineString') this._addLine(layer, g.coordinates, c, lineWidth, ecefToScene, clampToGround, heightOffset, refName, showLabels)
			else if (g.type === 'MultiLineString') g.coordinates.forEach(r => this._addLine(layer, r, c, lineWidth, ecefToScene, clampToGround, heightOffset, refName, showLabels))
			else if (g.type === 'Polygon') this._addPoly(layer, g.coordinates, c, lineWidth, fillOpacity, ecefToScene, clampToGround, heightOffset, refName, showLabels)
			else if (g.type === 'MultiPolygon') g.coordinates.forEach(r => this._addPoly(layer, r, c, lineWidth, fillOpacity, ecefToScene, clampToGround, heightOffset, refName, showLabels))
		}

		// 响应窗口变化更新线宽分辨率
		this._updateLineResolutions()

		// 贴地后处理（异步分帧）
		if (clampToGround) this._startDrape(layer, options.onClampProgress)
	}

	/**
	 * 移除指定图层。
	 * @param {string} id
	 */
	removeLayer(id) {
		const layer = this._layers.get(id)
		if (!layer) return
		layer._token++ // 取消正在进行的贴地计算
		this._disposeLayer(layer)
		this.deps.scene.remove(layer.group)
		this._layers.delete(id)
	}

	/**
	 * 飞行定位到指定图层（相机聚焦其包围盒）。
	 * @param {string} id - 图层标识
	 * @param {number} [duration=1500] - 飞行动画时长（ms）
	 * @returns {boolean} 是否成功
	 */
	flyToLayer(id, duration = 1500) {
		const layer = this._layers.get(id)
		if (!layer) return false
		const box = new THREE.Box3().setFromObject(layer.group)
		if (box.isEmpty()) return false
		const cam = this.deps.getCameraManager?.()
		if (!cam) return false
		return cam.flyToBox(box, duration)
	}

	/**
	 * 控制指定图层的显隐。
	 * @param {string} id - 图层标识
	 * @param {boolean} visible
	 */
	setLayerVisible(id, visible) {
		const layer = this._layers.get(id)
		if (!layer) return
		layer.group.visible = !!visible
	}

	/** 视口尺寸变化时同步 Line2 线宽分辨率 */
	resize() {
		this._updateLineResolutions()
	}

	/** 移除所有图层 */
	clear() {
		for (const [id] of this._layers) this.removeLayer(id)
	}

	/** 释放全部资源 */
	dispose() {
		this.clear()
	}

	// ========== 解析 ==========

	/**
	 * 递归收集 GeoJSON 中的基本几何体。
	 * @private
	 */
	_collectGeoms(json, out) {
		if (!json || typeof json !== 'object') return
		if (json.type === 'FeatureCollection') {
			(json.features || []).forEach(f => this._collectGeoms(f, out))
		} else if (json.type === 'Feature') {
			if (json.geometry) {
				json.geometry.__props = json.properties || {}
				this._collectGeoms(json.geometry, out)
			}
		} else if (json.type === 'GeometryCollection') {
			(json.geometries || []).forEach(g => this._collectGeoms(g, out))
		} else if (['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'].includes(json.type)) {
			out.push(json)
		}
	}

	// ========== 坐标转换 ==========

	/**
	 * 经纬度 → 场景坐标。
	 * @private
	 */
	_toScene(lon, lat, height, ecefToScene) {
		const ecef = lonLatHeightToEcef(lon, lat, height || 0)
		return ecef.applyMatrix4(ecefToScene)
	}

	// ========== 线渲染 ==========

	/**
	 * @private
	 */
	_addLine(layer, coords, color, lineWidth, ecefToScene, clampToGround, heightOffset, refName, showLabels) {
		const flat = []
		for (const c of coords) {
			const p = this._toScene(c[0], c[1], (c[2] || 0) + heightOffset, ecefToScene)
			flat.push(p.x, p.y, p.z)
		}
		if (flat.length < 6) return

		const base = Float32Array.from(flat)
		const obj = this._createLine2(layer, flat, color, lineWidth)
		layer.lines.push({ obj, base, refName, origColor: color, origOpacity: 0.95, origLineWidth: lineWidth })

		// 文本标签：取线中点
		if (showLabels && refName) {
			const mid = Math.floor(flat.length / 6) * 3
			const entry = layer.lines[layer.lines.length - 1]
			this._addLabel(layer, entry, refName, flat[mid], flat[mid + 1], flat[mid + 2])
		}
	}

	/**
	 * 创建 Line2 对象。
	 * @private
	 */
	_createLine2(layer, flat, color, lineWidth) {
		const renderer = this.deps.renderer
		const mat = new LineMaterial({
			color: new THREE.Color(color),
			linewidth: lineWidth,
			transparent: true,
			opacity: 0.95,
			depthWrite: false,
			depthTest: false,
		})
		mat.resolution.set(renderer.domElement.clientWidth, renderer.domElement.clientHeight)

		const obj = new Line2(new LineGeometry().setPositions(flat), mat)
		obj.renderOrder = 1000
		layer.group.add(obj)
		return obj
	}

	// ========== 面渲染 ==========

	/**
	 * @private
	 */
	_addPoly(layer, rings, color, lineWidth, fillOpacity, ecefToScene, clampToGround, heightOffset, refName, showLabels) {
		const outer = rings[0]
		if (!outer || outer.length < 3) return

		// 局部米制投影（以环点包围盒中心为原点）
		let lonMin = Infinity, lonMax = -Infinity, latMin = Infinity, latMax = -Infinity
		for (const c of outer) {
			if (c[0] < lonMin) lonMin = c[0]
			if (c[0] > lonMax) lonMax = c[0]
			if (c[1] < latMin) latMin = c[1]
			if (c[1] > latMax) latMax = c[1]
		}
		const lon0 = (lonMin + lonMax) / 2
		const lat0 = (latMin + latMax) / 2
		const kx = LON_M * Math.cos(lat0 * Math.PI / 180)
		const ky = LAT_M

		const to2d = (c) => [(c[0] - lon0) * kx, (c[1] - lat0) * ky]

		// ---- 面域三角化（贴地时做边加密 + 内部细分，否则直接耳切）----

		const allPts2d = []  // 2D 局部米坐标
		const allAlt = []     // 每点对应的原始高程（插值）
		const mkRing = (ring) => {
			const start = allPts2d.length
			for (let i = 0; i < ring.length - 1; i++) {
				const c0 = ring[i], c1 = ring[i + 1]
				const a = to2d(c0), b = to2d(c1)
				const d = Math.hypot(b[0] - a[0], b[1] - a[1])
				const step = clampToGround ? POLY_RING_DENSIFY_STEP : d
				const n = Math.min(60, Math.max(1, Math.ceil(d / step)))
				for (let j = 0; j < n; j++) {
					const t = j / n
					allPts2d.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
					allAlt.push((c0[2] || 0) + ((c1[2] || 0) - (c0[2] || 0)) * t)
				}
			}
			return allPts2d.slice(start)
		}

		const outerPts = mkRing(outer)
		const holePts = []
		for (let i = 1; i < rings.length; i++) {
			if (rings[i] && rings[i].length >= 3) holePts.push(mkRing(rings[i]))
		}

		const outerV2 = outerPts.map(p => new THREE.Vector2(p[0], p[1]))
		const holeV2 = holePts.map(h => h.map(p => new THREE.Vector2(p[0], p[1])))
		const tris0 = THREE.ShapeUtils.triangulateShape(outerV2, holeV2)

		// 贴地时内部细分：长边 > POLY_MAX_EDGE 的三角形递归 4 分
		let indexArr
		if (clampToGround) {
			const midMap = new Map()
			const edge2d = (i, j) => Math.hypot(allPts2d[i][0] - allPts2d[j][0], allPts2d[i][1] - allPts2d[j][1])
			const midpoint = (i, j) => {
				const k = i < j ? i + ',' + j : j + ',' + i
				let m = midMap.get(k)
				if (m === undefined) {
					m = allPts2d.length
					allPts2d.push([(allPts2d[i][0] + allPts2d[j][0]) / 2, (allPts2d[i][1] + allPts2d[j][1]) / 2])
					allAlt.push((allAlt[i] + allAlt[j]) / 2)
					midMap.set(k, m)
				}
				return m
			}
			const sub = []
			const subdiv = (a, b, c, d) => {
				if (d >= POLY_MAX_DEPTH || (edge2d(a, b) <= POLY_MAX_EDGE && edge2d(b, c) <= POLY_MAX_EDGE && edge2d(c, a) <= POLY_MAX_EDGE)) {
					sub.push(a, b, c); return
				}
				const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a)
				subdiv(a, ab, ca, d + 1); subdiv(ab, b, bc, d + 1); subdiv(ca, bc, c, d + 1); subdiv(ab, bc, ca, d + 1)
			}
			for (const t of tris0) subdiv(t[0], t[1], t[2], 0)
			indexArr = new Uint32Array(sub)
		} else {
			indexArr = new Uint32Array(tris0.length * 3)
			for (let i = 0; i < tris0.length; i++) {
				indexArr[i * 3] = tris0[i][0]
				indexArr[i * 3 + 1] = tris0[i][1]
				indexArr[i * 3 + 2] = tris0[i][2]
			}
		}

		// 2D 局部米 → 经纬度 → 场景坐标
		const back = (x, y) => [lon0 + x / kx, lat0 + y / ky]
		const n = allPts2d.length
		const flat = new Float32Array(n * 3)
		for (let i = 0; i < n; i++) {
			const [lon, lat] = back(allPts2d[i][0], allPts2d[i][1])
			const p = this._toScene(lon, lat, allAlt[i] + heightOffset, ecefToScene)
			flat[i * 3] = p.x
			flat[i * 3 + 1] = p.y
			flat[i * 3 + 2] = p.z
		}

		const geo = new THREE.BufferGeometry()
		geo.setAttribute('position', new THREE.BufferAttribute(flat, 3))
		geo.setIndex(new THREE.BufferAttribute(indexArr, 1))

		const fillMat = new THREE.MeshBasicMaterial({
			color: new THREE.Color(color),
			transparent: true,
			opacity: fillOpacity,
			side: THREE.DoubleSide,
			depthWrite: false,
			depthTest: false,
		})

		const mesh = new THREE.Mesh(geo, fillMat)
		mesh.renderOrder = 999
		layer.group.add(mesh)
		layer.fills.push({ mesh, base: flat.slice(), refName, origColor: color, origOpacity: fillOpacity })

		// 文本标签：取外环质心
		if (showLabels && refName) {
			let cx = 0, cy = 0, cz = 0, cnt = 0
			for (let i = 0; i < flat.length; i += 3) {
				cx += flat[i]; cy += flat[i + 1]; cz += flat[i + 2]; cnt++
			}
			if (cnt > 0) {
				const entry = layer.fills[layer.fills.length - 1]
				this._addLabel(layer, entry, refName, cx / cnt, cy / cnt, cz / cnt)
			}
		}

		// 面轮廓线：与填充面共用同样的加密采样，保证贴地后线面一致
		for (const ring of rings) {
			if (!ring || ring.length < 3) continue
			const flatRing = []
			for (let i = 0; i < ring.length - 1; i++) {
				const c0 = ring[i], c1 = ring[i + 1]
				const p0 = this._toScene(c0[0], c0[1], (c0[2] || 0) + heightOffset, ecefToScene)
				const p1 = this._toScene(c1[0], c1[1], (c1[2] || 0) + heightOffset, ecefToScene)
				const d = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z)
				const step = clampToGround ? POLY_RING_DENSIFY_STEP : d
				const segs = Math.min(60, Math.max(1, Math.ceil(d / step)))
				for (let j = 0; j < segs; j++) {
					const t = j / segs
					flatRing.push(p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t, p0.z + (p1.z - p0.z) * t)
				}
			}
			// 闭合
			const first = this._toScene(ring[0][0], ring[0][1], (ring[0][2] || 0) + heightOffset, ecefToScene)
			flatRing.push(first.x, first.y, first.z)
			if (flatRing.length >= 6) {
				const base = Float32Array.from(flatRing)
				const obj = this._createLine2(layer, flatRing, color, lineWidth)
				layer.lines.push({ obj, base: Float32Array.from(flatRing), refName, origColor: color, origOpacity: 0.95, origLineWidth: lineWidth })
			}
		}
	}

	/**
	 * 在指定场景坐标创建 CSS2DObject 文本标签。
	 * @private
	 */
	_addLabel(layer, entry, text, x, y, z) {
		const el = document.createElement('div')
		el.className = 'geo-label'
		el.textContent = text
		const label = new CSS2DObject(el)
		label.position.set(x, y, z)
		layer.group.add(label)
		layer.labels.push(label)
		entry.label = label
	}

	/**
	 * 贴地完成后根据贴地后的坐标重新定位文本标签。
	 * @private
	 */
	_updateLabelsAfterDrape(layer) {
		// 线标签：从加密贴地后的 flat 取中点
		for (const l of layer.lines) {
			if (!l.label || !l.flat) continue
			const mid = Math.floor(l.flat.length / 6) * 3
			l.label.position.set(l.flat[mid], l.flat[mid + 1], l.flat[mid + 2])
		}
		// 面标签：从贴地后的 mesh 顶点取质心
		for (const f of layer.fills) {
			if (!f.label) continue
			const pos = f.mesh.geometry.attributes.position.array
			let cx = 0, cy = 0, cz = 0, cnt = 0
			for (let i = 0; i < pos.length; i += 3) {
				cx += pos[i]; cy += pos[i + 1]; cz += pos[i + 2]; cnt++
			}
			if (cnt > 0) f.label.position.set(cx / cnt, cy / cnt, cz / cnt)
		}
	}

	/**
	 * 高亮指定图层中匹配 refName 的要素（变色 + 加粗线宽 + 增加面透明度），
	 * 并飞行定位到该要素正上方俯视。
	 * 自动清除上一次的高亮，全局同时只有一个要素被高亮。
	 * @param {string} layerId - 图层标识
	 * @param {string} refName - 要素 RefName
	 * @param {string} [highlightColor='#FFD966'] - 高亮颜色
	 * @returns {boolean} 是否找到并高亮
	 */
	highlightFeature(layerId, refName, highlightColor = '#FFD966') {
		this.clearFeatureHighlight()
		const layer = this._layers.get(layerId)
		if (!layer) return false

		let found = false

		for (const l of layer.lines) {
			if (l.refName === refName) {
				l.obj.material.color.set(highlightColor)
				l.obj.material.linewidth = l.origLineWidth * 2
				found = true
			}
		}
		for (const f of layer.fills) {
			if (f.refName === refName) {
				f.mesh.material.color.set(highlightColor)
				f.mesh.material.opacity = Math.min(1, f.origOpacity + 0.4)
				found = true
			}
		}

		if (found) {
			this._highlightedLayerId = layerId
			this._highlightedRef = refName
			// 贴地中延迟飞行，等贴地完成后再用贴地后坐标定位
			if (!layer.draping) {
				this._flyToFeature(layer, refName)
			}
		}
		return found
	}

	/**
	 * 根据图层中匹配 refName 的要素坐标计算包围盒，飞行到正上方俯视。
	 * 优先使用贴地后的坐标（line.flat / mesh.geometry），无贴地时回退到 base。
	 * @private
	 */
	_flyToFeature(layer, refName) {
		const cam = this.deps.getCameraManager?.()
		if (!cam) return

		let minX = Infinity, minY = Infinity, minZ = Infinity
		let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
		let count = 0

		const accumulate = (arr) => {
			for (let i = 0; i < arr.length; i += 3) {
				const x = arr[i], y = arr[i + 1], z = arr[i + 2]
				if (x < minX) minX = x; if (x > maxX) maxX = x
				if (y < minY) minY = y; if (y > maxY) maxY = y
				if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
				count++
			}
		}

		for (const l of layer.lines) {
			if (l.refName !== refName) continue
			// 优先用贴地后的加密坐标，否则用原始 base
			accumulate(l.flat || l.base)
		}
		for (const f of layer.fills) {
			if (f.refName !== refName) continue
			// 优先用贴地后的 mesh 顶点，否则用原始 base
			const pos = f.mesh.geometry.attributes.position.array
			accumulate(pos)
		}

		if (count === 0) return

		const center = new THREE.Vector3(
			(minX + maxX) / 2,
			(minY + maxY) / 2,
			(minZ + maxZ) / 2,
		)
		const extent = Math.max(maxX - minX, maxZ - minZ, 10)
		const distance = extent * 2

		// 保持当前方位角（水平朝向），切换到俯视角度
		const currentOffset = cam.camera.position.clone().sub(cam.controls.target)
		const horizontalDist = Math.hypot(currentOffset.x, currentOffset.z)
		const azimuth = Math.atan2(currentOffset.x, currentOffset.z)

		// 用当前方位角 + 微小水平偏移 + 大部分高度，实现俯视且不丢失朝向
		const hOffset = Math.max(horizontalDist * 0.1, distance * 0.01)
		const position = new THREE.Vector3(
			center.x + Math.sin(azimuth) * hOffset,
			center.y + distance,
			center.z + Math.cos(azimuth) * hOffset,
		)
		cam.flyToPosition(position, center, 1500)
	}

	/**
	 * 贴地完成后，如果有高亮要素则自动飞行定位。
	 * @private
	 */
	_flyToHighlightedFeature() {
		if (!this._highlightedLayerId || !this._highlightedRef) return
		const layer = this._layers.get(this._highlightedLayerId)
		if (!layer) return
		this._flyToFeature(layer, this._highlightedRef)
	}

	/**
	 * 清除当前高亮，恢复原始颜色/线宽/透明度。
	 * 无需传 layerId，自动根据上一次高亮记录恢复。
	 */
	clearFeatureHighlight() {
		if (!this._highlightedLayerId || !this._highlightedRef) return
		const layer = this._layers.get(this._highlightedLayerId)
		if (layer) {
			for (const l of layer.lines) {
				if (l.refName === this._highlightedRef) {
					l.obj.material.color.set(l.origColor)
					l.obj.material.linewidth = l.origLineWidth
				}
			}
			for (const f of layer.fills) {
				if (f.refName === this._highlightedRef) {
					f.mesh.material.color.set(f.origColor)
					f.mesh.material.opacity = f.origOpacity
				}
			}
		}
		this._highlightedLayerId = null
		this._highlightedRef = null
	}

	/**
	 * 根据相机位置更新标签可见性。
	 * 当图层设置了 labelMaxDistance 时，距离超过阈值的标签自动隐藏。
	 * 在渲染循环中调用。
	 * @param {THREE.Vector3} cameraPosition - 当前相机位置
	 */
	updateLabelVisibility(cameraPosition) {
		for (const layer of this._layers.values()) {
			if (!layer._labelMaxDistance || layer.labels.length === 0) continue
			const maxDist2 = layer._labelMaxDistance * layer._labelMaxDistance
			for (const label of layer.labels) {
				const dx = cameraPosition.x - label.position.x
				const dy = cameraPosition.y - label.position.y
				const dz = cameraPosition.z - label.position.z
				const dist2 = dx * dx + dy * dy + dz * dz
				label.visible = dist2 <= maxDist2
			}
		}
	}

	// ========== 工具 ==========

	/** 窗口变化时更新线宽分辨率 */
	_updateLineResolutions() {
		const renderer = this.deps.renderer
		const w = renderer.domElement.clientWidth
		const h = renderer.domElement.clientHeight
		for (const layer of this._layers.values()) {
			layer.group.traverse(obj => {
				if (obj.isLine2 && obj.material?.resolution) {
					obj.material.resolution.set(w, h)
				}
			})
		}
	}

	/** 释放图层内所有 GPU 资源（含 CSS2DObject 标签清理） */
	_disposeLayer(layer) {
		layer.group.traverse(obj => {
			if (obj.geometry) obj.geometry.dispose()
			if (obj.material) {
				const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
				mats.forEach(m => {
					if (m.map) m.map.dispose()
					m.dispose()
				})
			}
			// 清理 CSS2DObject 标签
			if (obj.isCSS2DObject && obj.element) {
				if (obj.element.parentNode) obj.element.parentNode.removeChild(obj.element)
			}
		})
	}

	// ========== 贴地 ==========

	/**
	 * 线加密：按 ~LINE_DENSIFY_STEP 米间距插入采样点。
	 * @private
	 */
	_densifyLine(base) {
		if (base.length / 3 > 3000) return Float32Array.from(base)
		const dense = []
		for (let i = 0; i < base.length - 3; i += 3) {
			const ax = base[i], ay = base[i + 1], az = base[i + 2]
			const bx = base[i + 3], by = base[i + 4], bz = base[i + 5]
			const n = Math.min(80, Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay, bz - az) / LINE_DENSIFY_STEP)))
			for (let j = 0; j < n; j++) {
				const t = j / n
				dense.push(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t)
			}
		}
		dense.push(base[base.length - 3], base[base.length - 2], base[base.length - 1])
		return Float32Array.from(dense)
	}

	/**
	 * 重建 Line2 几何体（贴地后用新顶点替换）。
	 * @private
	 */
	_rebuildLine(lineEntry, flat) {
		lineEntry.obj.geometry.dispose()
		lineEntry.obj.geometry = new LineGeometry().setPositions(flat)
	}

	/**
	 * 取可见链完整的最高命中 = 影像真实地表。
	 * 3D Tiles 被细化的父级粗 LOD 瓦片 visible=false 但仍留在场景里，
	 * 射线会先命中它们，必须按可见链跳过。
	 * @private
	 */
	_pickHitY(hits) {
		for (const h of hits) {
			let o = h.object, vis = true
			while (o) {
				if (o.visible === false) { vis = false; break }
				o = o.parent
			}
			if (vis) return h.point.y
		}
		return null
	}

	/**
	 * 按 XZ 包围盒预筛候选瓦片 mesh，避免全场景数千瓦片逐个求交。
	 * @private
	 */
	_collectCandidates(bounds) {
		const out = []
		const root = this.deps.getTilesRoot?.()
		if (!root) return out
		const _c = new THREE.Vector3(), _s = new THREE.Vector3()
		root.traverse(o => {
			if (!o.isMesh || !o.geometry) return
			const bs = o.geometry.boundingSphere
			if (!bs) return
			_c.copy(bs.center).applyMatrix4(o.matrixWorld)
			_s.setFromMatrixScale(o.matrixWorld)
			const r = bs.radius * Math.max(_s.x, _s.y, _s.z)
			if (r > 1e5 || !Number.isFinite(r)) return
			if (_c.x + r < bounds.minX || _c.x - r > bounds.maxX ||
				_c.z + r < bounds.minZ || _c.z - r > bounds.maxZ) return
			out.push(o)
		})
		return out
	}

	/**
	 * 从 (x, RAY_ORIGIN_Y, z) 向下射线，取可见地形的 Y 高度。
	 * @private
	 */
	_terrainY(x, z, cands) {
		const root = this.deps.getTilesRoot?.()
		if (!root) return null
		this._raycaster.set(this._rayOrigin.set(x, RAY_ORIGIN_Y, z), this._rayDown)
		if (cands && cands.length) {
			// 近中心优先逐个求交，命中即返回
			const _c2 = new THREE.Vector3()
			const sorted = cands.map(o => {
				_c2.copy(o.geometry.boundingSphere.center).applyMatrix4(o.matrixWorld)
				return { o, d: (_c2.x - x) ** 2 + (_c2.z - z) ** 2 }
			}).sort((a, b) => a.d - b.d)
			for (const { o } of sorted) {
				const y = this._pickHitY(this._raycaster.intersectObject(o, false))
				if (y != null) return y
			}
			return null
		}
		return this._pickHitY(this._raycaster.intersectObject(root, true))
	}

	/**
	 * 异步分帧贴地：先用网格采样地形高度，再对每个顶点双线性插值 + 兜底单点射线。
	 * @private
	 * @param {Object} layer
	 * @param {Function} [onProgress] - (done, total) => void
	 */
	_startDrape(layer, onProgress) {
		const root = this.deps.getTilesRoot?.()
		if (!root) return // 无 3D Tiles 背景，跳过贴地

		const token = ++layer._token
		layer.draping = true

		// 准备贴地任务：线（加密后）+ 面域顶点
		const tasks = []
		for (const l of layer.lines) {
			const flat = this._densifyLine(l.base)
			l.flat = flat
			tasks.push({ kind: 'line', l, flat })
		}
		for (const f of layer.fills) {
			tasks.push({ kind: 'fill', f, flat: Float32Array.from(f.base) })
		}

		// 预筛候选瓦片（要素 XZ 包围盒外扩 50m）
		const bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }
		for (const t of tasks) {
			for (let i = 0; i < t.flat.length; i += 3) {
				const x = t.flat[i], z = t.flat[i + 2]
				if (x < bounds.minX) bounds.minX = x
				if (x > bounds.maxX) bounds.maxX = x
				if (z < bounds.minZ) bounds.minZ = z
				if (z > bounds.maxZ) bounds.maxZ = z
			}
		}
		bounds.minX -= 50; bounds.maxX += 50; bounds.minZ -= 50; bounds.maxZ += 50
		const cands = this._collectCandidates(bounds)

		// 自适应网格间距：基准 GRID_STEP，总格数封顶 ~1000
		const spanX = Math.max(bounds.maxX - bounds.minX, 1e-3)
		const spanZ = Math.max(bounds.maxZ - bounds.minZ, 1e-3)
		const step = Math.max(GRID_STEP, Math.sqrt(spanX * spanZ / 1000))
		const nx = Math.max(2, Math.min(64, Math.ceil(spanX / step) + 1))
		const nz = Math.max(2, Math.min(64, Math.ceil(spanZ / step) + 1))
		const grid = new Float32Array(nx * nz).fill(NaN)

		let drapeDone = 0
		const drapeTotal = nx * nz + tasks.reduce((s, t) => s + t.flat.length / 3, 0)

		// 双线性插值取网格高度，NaN 角点回退单点射线
		const gridY = (x, z) => {
			const fx = (x - bounds.minX) / spanX * (nx - 1)
			const fz = (z - bounds.minZ) / spanZ * (nz - 1)
			const ix = Math.min(nx - 2, Math.max(0, Math.floor(fx)))
			const iz = Math.min(nz - 2, Math.max(0, Math.floor(fz)))
			const tx = Math.min(1, Math.max(0, fx - ix))
			const tz = Math.min(1, Math.max(0, fz - iz))
			const a = grid[iz * nx + ix], b = grid[iz * nx + ix + 1]
			const c = grid[(iz + 1) * nx + ix], d = grid[(iz + 1) * nx + ix + 1]
			if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(d)) return null
			return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz
		}
		const sample = (x, z) => {
			const y = gridY(x, z)
			return y != null ? y : this._terrainY(x, z, cands)
		}

		// 分帧循环：网格阶段 → 顶点阶段，每帧 ≤ DRAPE_FRAME_BUDGET ms
		let gi = 0, ti = 0, vi = 0
		const stepFn = () => {
			if (token !== layer._token) return
			const t0 = performance.now()
			// 网格阶段
			while (gi < nx * nz) {
				const x = bounds.minX + spanX * (gi % nx) / (nx - 1)
				const z = bounds.minZ + spanZ * ((gi / nx) | 0) / (nz - 1)
				const y = this._terrainY(x, z, cands)
				if (y != null) grid[gi] = y
				gi++; drapeDone++
				if (performance.now() - t0 > DRAPE_FRAME_BUDGET) break
			}
			// 顶点阶段
			while (gi >= nx * nz && ti < tasks.length) {
				const t = tasks[ti]
				const y = sample(t.flat[vi * 3], t.flat[vi * 3 + 2])
				if (y != null) t.flat[vi * 3 + 1] = y
				vi++; drapeDone++
				if (vi >= t.flat.length / 3) {
					if (t.kind === 'line') this._rebuildLine(t.l, t.flat)
					else if (t.kind === 'fill') {
						const attr = t.f.mesh.geometry.attributes.position
						attr.array.set(t.flat)
						attr.needsUpdate = true
						t.f.mesh.geometry.computeBoundingSphere()
					}
					ti++; vi = 0
				}
				if (performance.now() - t0 > DRAPE_FRAME_BUDGET) break
			}
			onProgress?.(drapeDone, drapeTotal)
			if (gi < nx * nz || ti < tasks.length) {
				setTimeout(stepFn, 0)
			} else {
				layer.draping = false
				this._updateLabelsAfterDrape(layer)
				this._flyToHighlightedFeature()
				onProgress?.(drapeTotal, drapeTotal)
			}
		}
		setTimeout(stepFn, 0)
	}
}
