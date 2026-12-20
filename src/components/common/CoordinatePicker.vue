<template>
    <!-- 坐标拾取浮层 -->
    <div v-if="popoverVisible" class="coord-popover" :style="{ left: popX + 'px', top: popY + 'px' }">
        <div class="coord-popover-header">
            <span>位置拾取</span>
            <span class="coord-popover-close" @click="popoverVisible = false">&times;</span>
        </div>

        <template v-if="pickResult">
            <div class="coord-section-header">
                <span>位置信息</span>
                <button class="coord-btn coord-btn-inline" @click="handleCopy">复制</button>
            </div>
            <div class="coord-popover-body" v-if="ecefToScene">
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
            </div>
            <div class="coord-popover-body" v-else>
                <div class="coord-row">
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
                </div>
            </div>
        </template>

        <template v-if="cameraInfo">
            <div class="coord-section-header">
                <span>视角信息</span>
                  <button class="coord-btn coord-btn-inline" @click="handleCopyCamera">复制</button>
            </div>
            <div class="coord-popover-body">
                <div class="coord-row">
                    <span class="coord-label">相机位置</span>
                    <span class="coord-value">{{ formatVec(cameraInfo.position) }}</span>
                </div>
                <div class="coord-row">
                    <span class="coord-label">观察目标</span>
                    <span class="coord-value">{{ formatVec(cameraInfo.target) }}</span>
                </div>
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
            /** 当前视角：{ position: {x,y,z}, target: {x,y,z} } 或 null */
            cameraInfo: null,
            _canvas: null,
            _onContextMenu: null,
            _raycaster: new THREE.Raycaster(),
            ecefToScene: null, // ECEF 到场景坐标变换矩阵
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
            this.ecefToScene = this.controller.getEcefToSceneTransform?.()

            if (this.ecefToScene) {
                // 场景坐标 → ECEF → 经纬度
                const ecef = sceneToEcefPosition(worldPos, this.ecefToScene)
                const { longitude, latitude, height } = ecefToLonLatHeight(ecef)
                this.pickResult = {
                    longitude,
                    latitude,
                    height
                }
            } else {
                // 无变换矩阵，只显示场景坐标
                this.pickResult = {
                    sceneX: worldPos.x.toFixed(3),
                    sceneY: worldPos.y.toFixed(3),
                    sceneZ: worldPos.z.toFixed(3),
                }
            }

            // 记录当前视角（sceneCode 为空时展示，可单独复制）
            this.cameraInfo = this.getCameraInfo()

            // 浮层定位（避免超出视口右侧/底部）
            this.popX = Math.min(e.clientX + 8, window.innerWidth - 300)
            this.popY = Math.min(e.clientY + 8, window.innerHeight - 320)
            this.popoverVisible = true
        },

        /** 获取当前相机位置与观察目标（与 bimControls.getCameraInfo 结构一致） */
        getCameraInfo() {
            const camera = this.controller?.cameraManager?.camera
            const target = this.controller?.cameraManager?.controls?.target
            if (!camera || !target) return null
            return {
                position: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
                target: { x: target.x, y: target.y, z: target.z },
            }
        },

        /** 相机位置/目标格式化为 x, y, z */
        formatVec(vec) {
            return [vec.x, vec.y, vec.z].map((v) => v.toFixed(3)).join(', ')
        },

        /** 复制拾取到的位置 */
        async handleCopy() {
            if (!this.pickResult) {
                this.$message.info('无有效位置信息')
                return
            }
            const { longitude, latitude, height, sceneX, sceneY, sceneZ } = this.pickResult
            let text = `${sceneX}, ${sceneY}, ${sceneZ}`
            if (this.ecefToScene) {
                text = `${longitude.toFixed(8)}, ${latitude.toFixed(8)}, ${height.toFixed(2)}`
            }
            await this.copyText(text)
            this.popoverVisible = false
        },

        /** 单独复制视角信息 */
        async handleCopyCamera() {
            if (!this.cameraInfo) {
                this.$message.info('无有效视角信息')
                return
            }
            const { position, target } = this.cameraInfo
            const round = (v) => Number(v.toFixed(3))
            const text = JSON.stringify({
                position: { x: round(position.x), y: round(position.y), z: round(position.z) },
                target: { x: round(target.x), y: round(target.y), z: round(target.z) },
            })
            await this.copyText(text)
            this.popoverVisible = false
        },

        /** 复制文本：优先 Clipboard API，失败时降级 */
        async copyText(text) {
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(text)
                    this.$message.success('已复制')
                    return true
                }
            } catch {
                // 走降级方案
            }
            return this.fallbackCopy(text)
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
            let ok = false
            try {
                ok = document.execCommand('copy')
                this.$message[ok ? 'success' : 'error'](ok ? '已复制' : '复制失败')
            } catch {
                this.$message.error('复制失败')
            }
            document.body.removeChild(textarea)
            return ok
        },
    },
})
</script>

<style lang="scss" scoped>
.coord-popover {
    position: fixed;
    z-index: 10000;
    min-width: 280px;
    background: rgba(26, 32, 46, 0.94);
    border: 1px solid rgba(32, 160, 255, 0.45);
    border-radius: 6px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
    animation: coordPopFadeIn 0.12s ease-out;
    max-height: calc(100vh - 16px);
    overflow: hidden auto;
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
    border-bottom: 1px solid rgba(32, 160, 255, 0.25);
    color: #fff;
    font-size: 14px;
    font-weight: 500;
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

.coord-section-header {
    display: flex;
    align-items: center;
    padding: 7px 14px;
    background: rgba(79, 195, 247, 0.07);
    border-top: 1px solid rgba(32, 160, 255, 0.18);
    border-bottom: 1px solid rgba(32, 160, 255, 0.18);
    color: rgba(255, 255, 255, 0.8);
    font-size: 12px;
    letter-spacing: 1px;

    &::before {
        content: '';
        width: 2px;
        height: 11px;
        margin-right: 6px;
        background: #4fc3f7;
        border-radius: 1px;
    }
}

.coord-popover-body {
    padding: 10px 14px;
}

.coord-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 4px 0;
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


.coord-btn {
    height: 24px;
    line-height: 22px;
    padding: 0 12px;
    border: 1px solid rgba(32, 160, 255, 0.35);
    border-radius: 3px;
    background: rgba(32, 160, 255, 0.12);
    color: #d6ecff;
    font-size: 12px;
    cursor: pointer;
    outline: none;
    transition: background 0.2s, border-color 0.2s;

    &:hover {
        background: rgba(32, 160, 255, 0.28);
        border-color: rgba(32, 160, 255, 0.65);
    }
}

.coord-btn-inline {
    margin-left: auto;
    letter-spacing: 0;
}
</style>
