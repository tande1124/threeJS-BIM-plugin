/**
 * 场景叠加层外部操作接口
 *
 * 管理 3D 场景上的信息叠加层：3D 标签、HTML 标注、GeoJSON 等。
 *
 * 使用方式：
 *   import { overlayControls } from '@ins/vam2-plugin-bim'
 *   overlayControls.renderLabels(config)             // 加载 3D 标签
 *   overlayControls.flyToLabel('L01')               // 飞行到标签
 *   overlayControls.addAnnotation(pos, el, vueApp)  // 添加 HTML 标注
 *   overlayControls.renderTextLabels(config)         // 渲染文本标签（CSS2DObject）
 *   overlayControls.removeTextLabels(['t1', 't2'])  // 移除文本标签
 *   overlayControls.clearTextLabels()               // 清除所有文本标签
 *   overlayControls.flyToTextLabel('t1')             // 飞行定位到文本标签
 *   overlayControls.renderGeoJSON(id, geojson)      // 渲染 GeoJSON
 *   overlayControls.removeGeoJSON(id)               // 移除 GeoJSON 图层
 *   overlayControls.flyToGeoJSON(id)                // 飞行定位到 GeoJSON 图层
 *   overlayControls.setGeoJSONVisible(id, false)    // 控制 GeoJSON 图层显隐
 *
 * 所有方法最后一个参数为 viewerId（可选，省略时操作第一个注册的实例）。
 */
import { getViewer } from './internal/viewerRegistry'

const overlayControls = {

	// TODO ========== 3D 标签（LabelRenderer） ==========

	/**
	 * 加载并渲染 3D 标签，完成后自动飞行到标签位置。
	 * @param {Object} config - 标签配置对象
	 * @param {string} [viewerId] - 查看器 ID
	 * @param {boolean} [shouldRemoveExisting=true] - 是否先删除同类型已有标签（false 时可追加标签）
	 */
	async renderLabels(config, viewerId, shouldRemoveExisting = true) {
		const loader = getViewer(viewerId)?.getLabelRenderer()
		if (!loader) return
		await loader.renderFromConfig(config, shouldRemoveExisting)
	},

	/**
	 * 切换标签图层的显隐。
	 * @param {string} type
	 * @param {boolean} visible
	 * @param {string} [viewerId]
	 */
	setLabelVisible(type, visible, viewerId) {
		getViewer(viewerId)?.getLabelRenderer()?.setGroupVisible(type, visible)
	},

	/**
	 * 运行时切换标签状态（如设备上下线）。
	 * 'offline' 图标置灰（贴图/自发光亮度混合 + 圆环变灰），'online' 恢复。
	 * @param {number|string} id - 标签 ID（renderLabels 配置中 list 项的 id）
	 * @param {string} status - 'online' | 'offline'
	 * @param {string} [viewerId]
	 * @returns {boolean} 是否找到并更新
	 */
	setLabelStatus(id, status, viewerId) {
		return getViewer(viewerId)?.getLabelRenderer()?.setLabelStatus(id, status) ?? false
	},

	/**
	 * 根据标签 ID 飞行定位到对应 3D 标签。
	 * @param {number|string} id
	 * @param {number} [duration=3000]
	 * @param {string} [viewerId]
	 */
	flyToLabel(id, duration = 3000, viewerId) {
		this.clearLabelHighlight(viewerId)
		const c = getViewer(viewerId)
		this.setLabelHighlight(id, true, true, viewerId)
		const loader = c?.getLabelRenderer()
		if (!loader || !c) return
		const target = loader.flyToLabel(id)
		if (target) {
			c.cameraManager.flyToPosition(target.cameraPosition, target.center, duration)
		}
	},

	/**
	 * 控制标签高亮边框的显隐。
	 * @param {number|string} id - 标签 ID（renderLabels 配置中 list 项的 id）
	 * @param {boolean} visible - 是否显示高亮
	 * @param {string} [viewerId]
	 */
	setLabelHighlight(id, visible, highlightAnim, viewerId) {
		return getViewer(viewerId)?.getLabelRenderer()?._setLabelHighlight(id, visible, highlightAnim) ?? false
	},

	/**
	 * 清除当前悬停的标签高亮，恢复高亮前的动画状态。
	 * @param {string} [viewerId]
	 */
	clearLabelHighlight(viewerId) {
		getViewer(viewerId)?.getLabelRenderer()?.clearLabelHighlight()
	},


	// TODO   ========== 文本标签（TextLabel）==========

	/**
	 * 批量渲染文本标签（CSS2DObject）。
	 * @param {Object} config - 标签配置
	 * @param {Object} [config.style] - 全局 CSS 样式（可被条目 style 覆盖）
	 * @param {Array} config.list - 标签列表
	 * @param {string|number} config.list[].id - 唯一 ID
	 * @param {string} config.list[].text - 显示文本
	 * @param {number} [config.list[].x] - 场景 X 坐标（x/y/z 同时为数字时优先，跳过经纬度换算）
	 * @param {number} [config.list[].y] - 场景 Y 坐标
	 * @param {number} [config.list[].z] - 场景 Z 坐标
	 * @param {number} [config.list[].longitude] - 经度（未提供 x/y/z 时必填）
	 * @param {number} [config.list[].latitude] - 纬度（未提供 x/y/z 时必填）
	 * @param {number} [config.list[].altitude=0] - 海拔高度
	 * @param {Object} [config.list[].style] - 条目级样式覆盖
	 * @param {string} [viewerId]
	 */
	renderTextLabels(config, viewerId) {
		getViewer(viewerId)?.getLabelRenderer()?.renderTextLabels(config)
	},

	/**
	 * 移除指定文本标签。
	 * @param {Array<string|number>} ids - 标签 ID 数组
	 * @param {string} [viewerId]
	 */
	removeTextLabels(ids, viewerId) {
		getViewer(viewerId)?.getLabelRenderer()?.removeTextLabels(ids)
	},

	/**
	 * 移除所有文本标签。
	 * @param {string} [viewerId]
	 */
	clearTextLabels(viewerId) {
		getViewer(viewerId)?.getLabelRenderer()?.clearTextLabels()
	},

	/**
	 * 控制文本标签显隐。
	 * @param {string|number} id - 标签 ID
	 * @param {boolean} visible
	 * @param {string} [viewerId]
	 * @returns {boolean}
	 */
	setTextLabelVisible(id, visible, viewerId) {
		return getViewer(viewerId)?.getLabelRenderer()?.setTextLabelVisible(id, visible) ?? false
	},

	/**
	 * 飞行定位到指定文本标签。
	 * @param {string|number} id - 文本标签 ID
	 * @param {number} [duration=3000] - 飞行动画时长（ms）
	 * @param {string} [viewerId]
	 */
	flyToTextLabel(id, duration = 3000, viewerId) {
		const c = getViewer(viewerId)
		const loader = c?.getLabelRenderer()
		if (!loader || !c) return
		const target = loader.flyToTextLabel(id)
		if (target) {
			c.cameraManager.flyToPosition(target.cameraPosition, target.center, duration)
		}
	},


	// TODO ========== HTML 标注（CSS2DObject） ==========

	/**
	 * 添加 HTML 标注（位置，元素）。
	 * @param {THREE.Vector3} position
	 * @param {HTMLElement} element
	 * @param {Object} [vueApp]
	 * @param {string} [viewerId]
	 */
	addAnnotation(position, element, vueApp, viewerId) {
		getViewer(viewerId)?.getDomLabelRenderer()?.add(position, element, vueApp)
	},

	/** 清除所有标注 */
	clearAnnotations(viewerId) {
		getViewer(viewerId)?.getDomLabelRenderer()?.clear()
	},


	// TODO ========== GeoJSON (GeoJsonRenderer) ==========

	/**
	 * 渲染 GeoJSON 数据（线/面要素）。
	 * @param {string} id - 图层唯一标识
	 * @param {Object} geojson - GeoJSON FeatureCollection / Feature / Geometry
	 * @param {Object} [options] - 渲染选项
	 * @param {string} [options.color='#4fd8e8'] - 线/填充颜色
	 * @param {number} [options.lineWidth=2] - 线宽（像素）
	 * @param {number} [options.fillOpacity=0.35] - 面填充透明度
	 * @param {boolean} [options.clampToGround=true] - 是否贴地（需要 3D Tiles 背景）
	 * @param {number} [options.height=0] - 统一抬高高度（米），仅 clampToGround=false 时生效
	 * @param {Function} [options.onClampProgress] - 贴地进度回调 (done, total) => void
	 * @param {string} [viewerId]
	 */
	renderGeoJSON(id, geojson, options, viewerId) {
		const renderer = getViewer(viewerId)?.getGeoJsonRenderer?.()
		if (!renderer) return
		renderer.addLayer(id, geojson, options)
	},

	/**
	 * 移除指定 GeoJSON 图层。
	 * @param {string} id - 图层标识
	 * @param {string} [viewerId]
	 */
	removeGeoJSON(id, viewerId) {
		const renderer = getViewer(viewerId)?.getGeoJsonRenderer?.()
		if (!renderer) return
		renderer.removeLayer(id)
	},

	/**
	 * 移除所有 GeoJSON 图层。
	 * @param {string} [viewerId]
	 */
	clearGeoJSON(viewerId) {
		const renderer = getViewer(viewerId)?.getGeoJsonRenderer?.()
		if (!renderer) return
		renderer.clear()
	},

	/**
	 * 飞行定位到指定 GeoJSON 图层。
	 * @param {string} id - 图层标识
	 * @param {number} [duration=1500] - 飞行动画时长（ms）
	 * @param {string} [viewerId]
	 * @returns {boolean} 是否成功
	 */
	flyToGeoJSON(id, duration, viewerId) {
		const renderer = getViewer(viewerId)?.getGeoJsonRenderer?.()
		if (!renderer) return false
		return renderer.flyToLayer(id, duration)
	},

	/**
	 * 控制指定 GeoJSON 图层的显隐。
	 * @param {string} id - 图层标识
	 * @param {boolean} visible
	 * @param {string} [viewerId]
	 */
	setGeoJSONVisible(id, visible, viewerId) {
		const renderer = getViewer(viewerId)?.getGeoJsonRenderer?.()
		if (!renderer) return
		renderer.setLayerVisible(id, visible)
	},

	/**
	 * 高亮 GeoJSON 图层中匹配 RefName 的要素。
	 * @param {string} layerId - 图层标识
	 * @param {string} refName - 要素 RefName（对应 GeoJSON properties.RefName）
	 * @param {string} [highlightColor='#FFD966'] - 高亮颜色
	 * @param {string} [viewerId]
	 * @returns {boolean} 是否找到并高亮
	 */
	highlightGeoFeature(layerId, refName, highlightColor, viewerId) {
		const renderer = getViewer(viewerId)?.getGeoJsonRenderer?.()
		if (!renderer) return false
		return renderer.highlightFeature(layerId, refName, highlightColor)
	},

	/**
	 * 清除当前 GeoJSON 要素高亮。
	 * @param {string} [viewerId]
	 */
	clearGeoFeatureHighlight(viewerId) {
		const renderer = getViewer(viewerId)?.getGeoJsonRenderer?.()
		if (!renderer) return
		renderer.clearFeatureHighlight()
	}
}

export { overlayControls }
