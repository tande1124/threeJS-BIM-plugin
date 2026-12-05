<template>
    <!-- 坐标拾取浮层 -->
    <div v-if="popoverVisible" class="coord-popover" :style="{ left: popX + 'px', top: popY + 'px' }">
        <div class="coord-popover-header">
            <span>坐标拾取</span>
            <span class="coord-popover-close" @click="popoverVisible = false">&times;</span>
        </div>

        <template v-if="pickResult">
            <div class="coord-popover-body">
                <div class="coord-row">
                    <span class="coord-label">经度</span>
                    <span class="coord-value">{{ pickResult.longitude.toFixed(8) }}&deg;</span>
                </div>
                <div class="coord-row">
                    <span class="coord-label">纬度</span>
                    <span class="coord-value">{{ pickResult.latitude.toFixed(8) }}&deg;</span>
                </div>
                <div class="coord-row">
                    <span class="coord-label">高程</span>
                    <span class="coord-value">{{ pickResult.height.toFixed(2) }} m</span>
                </div>
                <!-- <div class="coord-row">
                    <span class="coord-label">场景 X</span>
                    <span class="coord-value">{{ pickResult.sceneX }}</span>
                </div>
                <div class="coord-row">
                    <span class="coord-label">场景 Y</span>
                    <span class="coord-value">{{ pickResult.sceneY }}</span>
                </div>
                <div class="coord-row">
                    <span class="coord-label">场景 Z</span>
                    <span class="coord-value">{{ pickResult.sceneZ }}</span>
                </div> -->
            </div>
            <div class="coord-popover-footer">
                <button class="coord-btn" @click="handleCopy">复制</button>
            </div>
        </template>
    </div>
</template>

<script>
import { defineComponent } from 'vue'
import * as THREE from 'three'
import { ecefToLonLatHeight, sceneToEcefPosition } from '../../utils/geo-coordinate'

/**
 * 坐标拾取浮层组件。
 *
 * Ctrl + 右键 点击 3D 场景（GLB 模型或 3D Tiles 地形），
 * 在鼠标位置弹出浮层，显示该点的经纬度、高程和场景坐标。
 * 支持一键复制经纬度。
 *
 */
export default defineComponent({
    name: 'CoordinatePicker',
    props: {
        /** BimViewerController 实例 */
        controller: {
            type: Object,
            default: null,
        },
    },
    data() {
        return {
            popoverVisible: false,
            popX: 0,
            popY: 0,
            /** 拾取结果：{ longitude, latitude, height, sceneX, sceneY, sceneZ } 或 null */
            pickResult: null,
            _canvas: null,
            _onContextMenu: null,
            _raycaster: new THREE.Raycaster(),
        }
    },
    watch: {
        controller: {
            handler(val) {
                this.detachCanvas()
                if (val) this.attachCanvas()
            },
            immediate: true,
        },
    },
    beforeUnmount() {
        this.detachCanvas()
    },
    methods: {
        /** 绑定 canvas 的 contextmenu 事件 */
        attachCanvas() {
            const canvas = this.controller?.renderer?.domElement
            if (!canvas) return
            this._canvas = canvas

            // 启用所有图层，确保射线能命中 Layer 0（地形）和 Layer 1（GLB）
            this._raycaster.layers.enableAll()

            this._onContextMenu = (e) => this.handleContextMenu(e)
            canvas.addEventListener('contextmenu', this._onContextMenu)
        },

        /** 解绑 canvas 事件 */
        detachCanvas() {
            if (this._canvas && this._onContextMenu) {
                this._canvas.removeEventListener('contextmenu', this._onContextMenu)
            }
            this._canvas = null
            this._onContextMenu = null
        },

        /** Ctrl + 右键：射线检测 → ECEF → 经纬度 → 弹出浮层 */
        handleContextMenu(e) {
            if (!e.ctrlKey) return
            e.preventDefault()
            e.stopPropagation()

            const canvas = this._canvas
            const camera = this.controller?.cameraManager?.camera
            if (!canvas || !camera) return

            // NDC 坐标
            const rect = canvas.getBoundingClientRect()
            const ndc = new THREE.Vector2(
                ((e.clientX - rect.left) / rect.width) * 2 - 1,
                -((e.clientY - rect.top) / rect.height) * 2 + 1,
            )

            // 射线检测全场景可见 mesh
            camera.updateMatrixWorld()
            this.controller.scene.updateMatrixWorld(true)
            this._raycaster.setFromCamera(ndc, camera)

            const hits = this._raycaster.intersectObjects(this.controller.scene.children, true)
            const hit = hits.find((h) => {
                if (!h.object.isMesh) return false
                let node = h.object
                while (node) {
                    if (node.visible === false) return false
                    node = node.parent
                }
                return true
            })

            if (!hit) return

            const worldPos = hit.point
            const ecefToScene = this.controller.getEcefToSceneTransform?.()

            if (ecefToScene) {
                // 场景坐标 → ECEF → 经纬度
                const ecef = sceneToEcefPosition(worldPos, ecefToScene)
                const { longitude, latitude, height } = ecefToLonLatHeight(ecef)
                this.pickResult = {
                    longitude,
                    latitude,
                    height,
                    sceneX: worldPos.x.toFixed(3),
                    sceneY: worldPos.y.toFixed(3),
                    sceneZ: worldPos.z.toFixed(3),
                }
            } else {
                // 无变换矩阵，只显示场景坐标
                this.pickResult = {
                    longitude: NaN,
                    latitude: NaN,
                    height: NaN,
                    sceneX: worldPos.x.toFixed(3),
                    sceneY: worldPos.y.toFixed(3),
                    sceneZ: worldPos.z.toFixed(3),
                }
            }

            // 浮层定位（避免超出视口右侧/底部）
            this.popX = Math.min(e.clientX + 8, window.innerWidth - 280)
            this.popY = Math.min(e.clientY + 8, window.innerHeight - 300)
            this.popoverVisible = true
        },

        /** 复制经纬度到剪贴板 */
        async handleCopy() {
            if (!this.pickResult || isNaN(this.pickResult.longitude)) {
                this.$message.info('无经纬度数据')
                return
            }
            const { longitude, latitude, height } = this.pickResult
            const text = `${longitude.toFixed(8)}, ${latitude.toFixed(8)}, ${height.toFixed(2)}`
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(text)
                    this.$message.success('已复制')
                } else {
                    this.fallbackCopy(text)
                }
            } catch {
                this.fallbackCopy(text)
            }
            this.popoverVisible = false
        },

        /** 降级复制方案 */
        fallbackCopy(text) {
            const textarea = document.createElement('textarea')
            textarea.value = text
            textarea.style.position = 'fixed'
            textarea.style.left = '-9999px'
            document.body.appendChild(textarea)
            textarea.focus()
            textarea.select()
            try {
                document.execCommand('copy')
                this.$message.success('已复制')
            } catch {
                this.$message.error('复制失败')
            }
            document.body.removeChild(textarea)
        },
    },
})
</script>

<style lang="scss" scoped>
.coord-popover {
    position: fixed;
    z-index: 10000;
    min-width: 240px;
    background: rgba(30, 36, 50, 0.9);
    border: 1px solid rgba(32, 160, 255, 0.5);
    border-radius: 4px;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
    animation: coordPopFadeIn 0.12s ease-out;
    overflow: hidden;
}

@keyframes coordPopFadeIn {
    from {
        opacity: 0;
        transform: scale(0.95);
    }

    to {
        opacity: 1;
        transform: scale(1);
    }
}

.coord-popover-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0 12px;
    height: 34px;
    border-bottom: 1px solid rgba(32, 160, 255, 0.3);
    color: #fff;
    font-size: 14px;
}

.coord-popover-close {
    cursor: pointer;
    font-size: 18px;
    line-height: 1;
    opacity: 0.6;
    transition: opacity 0.15s;

    &:hover {
        opacity: 1;
    }
}

.coord-popover-body {
    padding: 10px 14px;
}

.coord-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 3px 0;
    font-size: 13px;
}

.coord-label {
    color: rgba(255, 255, 255, 0.6);
}

.coord-value {
    color: #4fc3f7;
    font-family: 'Consolas', 'Monaco', monospace;
    user-select: text;
}

.coord-divider {
    height: 1px;
    margin: 6px 0;
    background: rgba(32, 160, 255, 0.2);
}

.coord-popover-footer {
    border-top: 1px solid rgba(32, 160, 255, 0.3);
    padding: 6px 14px 10px;
    display: flex;
    justify-content: flex-end;
}

.coord-btn {
    height: 28px;
    line-height: 28px;
    padding: 0 14px;
    border: 1px solid rgba(32, 160, 255, 0.4);
    border-radius: 2px;
    background: rgba(32, 160, 255, 0.15);
    color: #fff;
    font-size: 13px;
    cursor: pointer;
    outline: none;
    transition: background 0.2s, border-color 0.2s;

    &:hover {
        background: rgba(32, 160, 255, 0.3);
        border-color: rgba(32, 160, 255, 0.7);
    }
}
</style>
