import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

/**
 * DOM 标注渲染器（CSS2DObject）。
 *
 * 在 3D 世界坐标处放置 HTML 标注，支持 Vue 组件自动生命周期管理。
 * 与 LabelRenderer（3D 图标标签）和 TextLabelManager（文本标签）不同，
 * 本类专门管理通用的 HTML 标注（如信息面板、坐标拾取标记等）。
 */
export class DomLabelRenderer {
    /** @type {THREE.Scene} */
    #scene

    /** @type {CSS2DObject[]} */
    #labels = []

    /**
     * @param {THREE.Scene} scene - 场景实例
     */
    constructor(scene) {
        this.#scene = scene
    }

    /**
     * 在 3D 世界坐标处添加一个 HTML 标注。
     *
     * 如果 element 上挂载了 Vue 组件（通过 element.__vueApp__ 标记），
     * clear 时会自动 unmount，避免内存泄漏。
     *
     * @param {THREE.Vector3} position - 世界坐标
     * @param {HTMLElement} element - DOM 元素（可预先挂载 Vue 组件）
     * @param {Object} [vueApp] - 关联的 Vue app 实例（createApp 返回值），清理时自动 unmount
     * @returns {CSS2DObject} 标注对象引用，可用于后续移除
     */
    add(position, element, vueApp) {
        this.clear()
        const label = new CSS2DObject(element)
        label.position.copy(position)
        // 记录 Vue app 实例，清理时 unmount
        if (vueApp) element.__vueApp__ = vueApp
        this.#scene.add(label)
        this.#labels.push(label)
        return label
    }

    /**
     * 移除指定标注。
     * @param {CSS2DObject} label
     */
    remove(label) {
        this.#scene.remove(label)
        const idx = this.#labels.indexOf(label)
        if (idx !== -1) this.#labels.splice(idx, 1)
        this.#disposeLabel(label)
    }

    /** 移除全部标注 */
    clear() {
        for (const label of this.#labels) {
            this.#scene.remove(label)
            this.#disposeLabel(label)
        }
        this.#labels.length = 0
    }

    /**
     * 释放单个标注资源。
     * @private
     * @param {CSS2DObject} label
     */
    #disposeLabel(label) {
        // unmount 关联的 Vue 组件，防止内存泄漏
        if (label.element?.__vueApp__) {
            label.element.__vueApp__.unmount()
            label.element.__vueApp__ = null
        }
        if (label.element?.parentNode) {
            label.element.parentNode.removeChild(label.element)
        }
    }

    /** 销毁渲染器，释放所有标注 */
    dispose() {
        this.clear()
    }
}
