<!-- BIM 参数设置面板（合并：地图配准 + 环境设置 + 显示设置） -->
<template>
  <div v-show="visible" class="env-config-panel">
    <div class="panel-header">
      <span class="panel-title">参数设置</span>
      <el-button type="info" link @click="close">
        <el-icon><Close /></el-icon>
      </el-button>
    </div>
    <div class="panel-body">
      <el-tabs v-model="activeTab">
        <!-- ====== Tab 1: 地图配准 ====== -->
        <el-tab-pane label="地图配准" name="calibration">
          <CalibrationPanel
            ref="calibrationPanelRef"
            @geo-change="onCalibrationApply"
            @dragging-changed="onCalibrationDragChanged"
          />
        </el-tab-pane>

        <!-- ====== Tab 2: 环境设置 ====== -->
        <el-tab-pane label="环境设置" name="env">
          <el-form :model="envForm" label-width="80px" size="small" @submit.prevent>
            <!-- 环境光照 -->
            <div class="env-section-title" @click="toggleSection('basic')">
              <span class="collapse-arrow" :class="{ collapsed: collapsedSections.basic }"></span>环境光照
            </div>
            <div v-show="!collapsedSections.basic">
              <el-form-item label="HDR 贴图">
                <el-switch v-model="envForm.envMapEnabled" @change="applyEnvMap" />
              </el-form-item>
              <el-form-item label="IBL 强度">
                <el-input-number v-model="envForm.envLight.intensity" :min="0" :max="20" :step="0.1" :precision="1" controls-position="right" @change="applyParam('envLight.intensity', envForm.envLight.intensity)" />
              </el-form-item>
              <el-form-item label="背景强度">
                <el-input-number v-model="envForm.envLight.bgIntensity" :min="0" :max="5" :step="0.1" :precision="1" controls-position="right" @change="applyParam('envLight.bgIntensity', envForm.envLight.bgIntensity)" />
              </el-form-item>
              <el-form-item label="曝光度">
                <el-input-number v-model="envForm.envLight.exposure" :min="0" :max="5" :step="0.1" :precision="1" controls-position="right" @change="applyParam('envLight.exposure', envForm.envLight.exposure)" />
              </el-form-item>
            </div>

            <!-- 主灯光 -->
            <div class="env-section-title" @click="toggleSection('dirLight')">
              <span class="collapse-arrow" :class="{ collapsed: collapsedSections.dirLight }"></span>主灯光
            </div>
            <div v-show="!collapsedSections.dirLight">
              <el-form-item label="强度">
                <el-input-number v-model="envForm.dirLight.intensity" :min="0" :max="10" :step="0.1" :precision="1" controls-position="right" @change="applyParam('dirLight.intensity', envForm.dirLight.intensity)" />
              </el-form-item>
              <el-form-item label="水平角度">
                <el-input-number v-model="envForm.dirLight.yaw" :min="0" :max="360" :step="5" :precision="0" controls-position="right" @change="applyParam('dirLight.yaw', envForm.dirLight.yaw)" />
              </el-form-item>
              <el-form-item label="俯仰角度">
                <el-input-number v-model="envForm.dirLight.pitch" :min="0" :max="90" :step="5" :precision="0" controls-position="right" @change="applyParam('dirLight.pitch', envForm.dirLight.pitch)" />
              </el-form-item>
              <el-form-item label="颜色">
                <el-color-picker v-model="envForm.dirLight.color" :teleported="false" @change="applyParam('dirLight.color', envForm.dirLight.color)" />
              </el-form-item>
              <el-form-item label="控制线">
                <div style="display: flex; align-items: center; gap: 6px;">
                  <el-switch v-model="showLightHelper" @change="onToggleLightHelper" />
                  <span class="form-hint">显示光照方向辅助线，拖动上方角度滑块可调整光照方向</span>
                </div>
              </el-form-item>
              <el-form-item label="光照阴影">
                <el-switch v-model="envForm.dirLight.shadow.enabled" @change="applyParam('dirLight.shadow.enabled', envForm.dirLight.shadow.enabled)" />
              </el-form-item>
              <template v-if="envForm.dirLight.shadow.enabled">
                <el-form-item label="分辨率">
                  <el-select v-model="envForm.dirLight.shadow.resolution" :teleported="false" @change="applyParam('dirLight.shadow.resolution', envForm.dirLight.shadow.resolution)">
                    <el-option label="1024" :value="1024" />
                    <el-option label="2048" :value="2048" />
                    <el-option label="4096" :value="4096" />
                  </el-select>
                </el-form-item>
                <el-form-item label="范围">
                  <el-input-number v-model="envForm.dirLight.shadow.range" :min="1" :step="10" :precision="0" controls-position="right" @change="applyParam('dirLight.shadow.range', envForm.dirLight.shadow.range)" />
                </el-form-item>
                <el-form-item label="X 偏移">
                  <el-input-number v-model="envForm.dirLight.shadow.offsetX" :step="1" :precision="1" controls-position="right" @change="applyParam('dirLight.shadow.offsetX', envForm.dirLight.shadow.offsetX)" />
                </el-form-item>
                <el-form-item label="Y 偏移">
                  <el-input-number v-model="envForm.dirLight.shadow.offsetY" :step="1" :precision="1" controls-position="right" @change="applyParam('dirLight.shadow.offsetY', envForm.dirLight.shadow.offsetY)" />
                </el-form-item>
                <el-form-item label="深度偏移">
                  <el-input-number v-model="envForm.dirLight.shadow.bias" :min="-0.01" :max="0" :step="0.0001" :precision="4" controls-position="right" @change="applyParam('dirLight.shadow.bias', envForm.dirLight.shadow.bias)" />
                </el-form-item>
              </template>
            </div>

            <!-- 后期泛光 -->
            <div class="env-section-title" @click="toggleSection('bloom')">
              <span class="collapse-arrow" :class="{ collapsed: collapsedSections.bloom }"></span>后期泛光
            </div>
            <div v-show="!collapsedSections.bloom">
              <el-form-item label="启用">
                <el-switch v-model="envForm.bloom.enabled" @change="applyParam('bloom.enabled', envForm.bloom.enabled)" />
              </el-form-item>
              <template v-if="envForm.bloom.enabled">
                <el-form-item label="强度">
                  <el-input-number v-model="envForm.bloom.strength" :min="0" :max="1" :step="0.001" :precision="3" controls-position="right" @change="applyParam('bloom.strength', envForm.bloom.strength)" />
                </el-form-item>
                <el-form-item label="半径">
                  <el-input-number v-model="envForm.bloom.radius" :min="0" :max="5" :step="0.1" :precision="1" controls-position="right" @change="applyParam('bloom.radius', envForm.bloom.radius)" />
                </el-form-item>
                <el-form-item label="阈值">
                  <el-input-number v-model="envForm.bloom.threshold" :min="0" :max="5" :step="0.1" :precision="1" controls-position="right" @change="applyParam('bloom.threshold', envForm.bloom.threshold)" />
                </el-form-item>
              </template>
            </div>
          </el-form>
        </el-tab-pane>

        <!-- ====== Tab 3: 其他 ====== -->
        <el-tab-pane label="其他" name="other">
          <el-form size="small" label-width="80px" @submit.prevent>
            <div class="cal-section">显示设置</div>
            <el-form-item label="双透视">
              <el-switch v-model="displayForm.dualPass" @change="handleDisplayChange('dualPass', $event)" />
            </el-form-item>
            <el-form-item label="双面渲染">
              <el-switch v-model="displayForm.doubleSided" @change="handleDisplayChange('doubleSided', $event)" />
            </el-form-item>
            <el-form-item v-if="has3dTiles" label="地形">
              <el-slider v-model="displayForm.tileOpacity" style="margin: 0 10px; width: 40%;" :min="0" :max="100" :step="1" @input="handleTileOpacity" />
            </el-form-item>
            <el-form-item v-if="hasModels" label="BIM">
              <el-slider v-model="displayForm.modelOpacity" style="margin: 0 10px; width: 40%;" :min="0" :max="100" :step="1" @input="handleModelOpacity" />
            </el-form-item>

            <div class="cal-section">遮挡白边</div>
            <el-form-item label="启用">
              <div style="display: flex; align-items: center; gap: 6px;">
                <el-switch v-model="displayForm.occludedSilhouette" :disabled="displayForm.dualPass"
                  @change="handleOccludedSilhouette" />
                <span v-if="displayForm.dualPass" class="form-hint">双透视模式下 BIM 本就叠加在地形上，无需白边</span>
              </div>
            </el-form-item>
            <div v-if="displayForm.occludedSilhouette && !displayForm.dualPass" class="form-hint"
              style="margin: -2px 0 6px 80px;">
              BIM 实体正常显示；被地形挡住的部分以外廓细白线显示
            </div>
          </el-form>

          <el-form size="small" label-width="80px" @submit.prevent>
            <div class="cal-section">全局描边</div>
            <el-form-item label="启用">
              <el-switch v-model="displayForm.globalOutline" @change="handleGlobalOutline" />
            </el-form-item>
            <template v-show="displayForm.globalOutline">
              <el-form-item label="描边颜色">
                <el-color-picker v-model="displayForm.outlineColor" :teleported="false" />
              </el-form-item>
              <el-form-item label="阈值">
                <el-input-number v-model="displayForm.outlineThreshold" :min="0" :max="90" :step="1" :precision="0" controls-position="right" />
              </el-form-item>
              <el-form-item label="透明度">
                <el-slider v-model="displayForm.outlineOpacity" style="margin: 0 10px;" :min="0" :max="90" :step="1" />
              </el-form-item>
              <div style="display: flex; justify-content: flex-end; align-items: center;">
                <el-button type="primary" size="small" plain style="margin-top: 10px; width: 50px;" @click="refreshOutline">应用</el-button>
              </div>
            </template>
          </el-form>
        </el-tab-pane>
      </el-tabs>
    </div>
    <div class="panel-footer">
      <el-button size="small" @click="cancel">取消</el-button>
      <el-button type="primary" size="small" @click="confirm">保存</el-button>
    </div>
  </div>
</template>

<script>
import { Close } from '@element-plus/icons-vue'
import { bimControls } from '../exports/bimControls'
import CalibrationPanel from './CalibrationPanel.vue'
import sceneConfig from '../config/scene-config'

// 默认环境配置
const DEFAULT_FORM = {
  envMapEnabled: true,
  dirLight: {
    intensity: 1.5, yaw: 45, pitch: 50, color: '#ffffff',
    shadow: { enabled: true, resolution: 4096, range: 62, offsetX: 0, offsetY: 0, bias: -0.001 },
  },
  envLight: { intensity: 1, bgIntensity: 1.5, exposure: 1.3 },
  bloom: { enabled: false, strength: 0.001, radius: 0, threshold: 0 },
}

// 默认显示设置
const DEFAULT_DISPLAY = {
  dualPass: false,
  doubleSided: false,
  tileOpacity: 100,
  modelOpacity: 100,
  globalOutline: false,
  outlineColor: '#ffffff',
  outlineThreshold: 35,
  outlineOpacity: 50,
  // 遮挡白边：BIM 实体正常显示，被地形遮挡的部分以外廓细白线显示
  occludedSilhouette: false,
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj))
}

/** 深度合并：嵌套对象递归合并，而非直接覆盖 */
function deepMerge(target, source) {
  const result = { ...target }
  for (const key of Object.keys(source)) {
    if (
      source[key] && typeof source[key] === 'object' && !Array.isArray(source[key]) &&
      target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])
    ) {
      result[key] = deepMerge(target[key], source[key])
    } else {
      result[key] = source[key]
    }
  }
  return result
}



export default {
  name: 'EnvConfigPanel',
  components: { CalibrationPanel, Close },
  emits: ['close', 'geo-change', 'dragging-changed'],
  data() {
    return {
      visible: false,
      has3dTiles: false,
      hasModels: false,
      showLightHelper: false,
      activeTab: 'calibration',
      _bimViewer: null,
      collapsedSections: { basic: false, dirLight: false, bloom: false },
      envForm: deepClone(DEFAULT_FORM),
      originalForm: null,
      displayForm: deepClone(DEFAULT_DISPLAY),
      _originalDisplay: null,
      _originalOffset: null,
    }
  },
  methods: {
    /** 打开面板 */
    show(bimViewer, options = {}) {
      this._bimViewer = bimViewer
      this.visible = true
      this.showLightHelper = false
      this.activeTab = options.defaultTab || 'calibration'

      // 检测是否已加载 3D Tiles / GLB 模型
      const ctrl = bimViewer?.controller
      this.has3dTiles = !!(ctrl?.tileModelLoader?.tilesRenderers?.length)
      this.hasModels = !!(ctrl?.getGltfModelLoader?.()?.root?.children?.length)

      // 同步 viewer 当前的遮挡白边状态
      this.displayForm.occludedSilhouette =
        bimControls.getOccludedSilhouette?.() ?? this.displayForm.occludedSilhouette

      // 加载环境配置（优先 viewer 当前值，其次本地 scene-config）
      const src = bimControls.getEnvConfig?.() ?? sceneConfig?.envConfig
      if (src) {
        this.envForm = deepMerge(DEFAULT_FORM, deepClone(src))
      } else {
        this.envForm = deepClone(DEFAULT_FORM)
      }
      // 防御：补全缺失块
      if (!this.envForm.dirLight) this.envForm.dirLight = { ...DEFAULT_FORM.dirLight }
      if (!this.envForm.dirLight.shadow) this.envForm.dirLight.shadow = { ...DEFAULT_FORM.dirLight.shadow }
      if (!this.envForm.envLight) this.envForm.envLight = { ...DEFAULT_FORM.envLight }
      if (!this.envForm.bloom) this.envForm.bloom = { ...DEFAULT_FORM.bloom }
      if (this.envForm.envMapEnabled === undefined) this.envForm.envMapEnabled = true

      this.originalForm = deepClone(this.envForm)
      this._originalDisplay = deepClone(this.displayForm)

      // 初始化配准面板（调用其 show 方法）
      this.$nextTick(() => {
        const calPanel = this.$refs.calibrationPanelRef
        if (calPanel) {
          calPanel.show(bimViewer, options.geoOrigin || null)
        }
      })
    },


    /** 展开/收起 section */
    toggleSection(key) {
      this.collapsedSections[key] = !this.collapsedSections[key]
    },

    /** 显示设置变更 */
    handleDisplayChange(key, val) {
      const handlers = {
        dualPass: () => bimControls.setDualPass?.(val),
        doubleSided: () => bimControls.setDoubleSided?.(val),
      }
      handlers[key]?.()
    },

    /** 地形透明度 */
    handleTileOpacity(val) {
      bimControls.setTilesOpacity?.(val / 100)
    },

    /** 模型透明度（材质自带透明度的构件不受影响） */
    handleModelOpacity(val) {
      bimControls.setModelsOpacity?.(val / 100)
    },

    /** 遮挡白边开关 */
    handleOccludedSilhouette(val) {
      bimControls.setOccludedSilhouette?.(val)
    },

    /** 全局描边 */
    handleGlobalOutline(val) {
      bimControls.setGlobalOutline?.(val)
      if (val) this.refreshOutline()
    },

    /** 描边参数应用 */
    refreshOutline() {
      if (this.displayForm.globalOutline) {
        bimControls.refreshOutline?.({
          color: this.displayForm.outlineColor,
          threshold: this.displayForm.outlineThreshold,
          opacity: this.displayForm.outlineOpacity,
        })
      }
    },

    /** HDR 贴图开关 */
    applyEnvMap(val) {
      bimControls.controlEnvEnabled?.(val)
    },

    /** 光照控制线开关 */
    onToggleLightHelper(val) {
      bimControls.toggleLightHelper?.(val)
    },

    /** 实时应用单个环境参数 */
    applyParam(key, value) {
      bimControls.setEnvParam?.(key, value)
    },

    /** CalibrationPanel 配准参数变更：同步偏移量 */
    onCalibrationApply(geo) {
      this.$emit('geo-change', geo)
    },

    /** 配准拖拽状态变更：转发给父组件 */
    onCalibrationDragChanged(active) {
      this.$emit('dragging-changed', active)
    },

    /** 转发模型拾取给配准面板 */
    handleGltfPick(info) {
      this.$refs.calibrationPanelRef?.handleGltfPick(info)
    },

    /** 检测面板值是否有修改 */
    _hasChanges() {
      return JSON.stringify(this.envForm) !== JSON.stringify(this.originalForm) ||
        JSON.stringify(this.displayForm) !== JSON.stringify(this._originalDisplay)
    },

    /** 恢复 viewer 到打开面板时的初始状态 */
    _restoreOriginal() {
      if (this.originalForm) {
        bimControls.applyEnvConfig?.(this.originalForm)
      }
      if (this._originalDisplay) {
        bimControls.setDualPass?.(this._originalDisplay.dualPass ?? false)
        bimControls.setDoubleSided?.(this._originalDisplay.doubleSided ?? false)
        if (this._originalDisplay.tileOpacity !== undefined) {
          bimControls.setTilesOpacity?.(this._originalDisplay.tileOpacity / 100)
        }
        if (this._originalDisplay.modelOpacity !== undefined) {
          bimControls.setModelsOpacity?.(this._originalDisplay.modelOpacity / 100)
        }
        bimControls.setOccludedSilhouette?.(this._originalDisplay.occludedSilhouette ?? false)
        bimControls.setGlobalOutline?.(this._originalDisplay.globalOutline ?? false)
        if (this._originalDisplay.globalOutline) {
          bimControls.refreshOutline?.({
            color: this._originalDisplay.outlineColor,
            threshold: this._originalDisplay.outlineThreshold,
            opacity: this._originalDisplay.outlineOpacity,
          })
        }
      }
    },

    /** 取消：恢复初始值并关闭 */
    cancel() {
      this._restoreOriginal()
      this._doClose()
    },

    /** 保存（插件无服务端，关闭并保留当前值） */
    confirm() {
      this.$refs.calibrationPanelRef?.stopDrag()
      // 保存前把模型实际位姿收敛成参数并抛给父组件（父组件负责持久化），
      // 否则拖拽/微调后的最新值可能没同步出去
      this.$refs.calibrationPanelRef?.prepareSave()
      this.$refs.calibrationPanelRef?.accept()
      this._doClose()
    },

    /** 关闭按钮 */
    close() {
      if (this._hasChanges()) {
        // 简单提示，插件无服务端持久化
        this._restoreOriginal()
      }
      this._doClose()
    },

    /** 内部关闭 */
    _doClose() {
      const calPanel = this.$refs.calibrationPanelRef
      if (calPanel?.visible) {
        calPanel.forceClose()
      }
      if (this.showLightHelper) {
        this.showLightHelper = false
        bimControls.toggleLightHelper?.(false)
      }
      this.visible = false
      this._bimViewer = null
      this.originalForm = null
      this.$emit('close')
    },
  },
  watch: {
    // 切换 tab 时自动关闭拖拽控制柄 / 光照控制线
    activeTab(newTab) {
      if (newTab !== 'calibration') {
        this.$refs.calibrationPanelRef?.stopDrag()
      }
      if (newTab !== 'env' && this.showLightHelper) {
        this.showLightHelper = false
        bimControls.toggleLightHelper?.(false)
      }
    },
  },
}
</script>

<style lang="scss" scoped>
.env-config-panel {
  position: absolute;
  right: 30px;
  top: 65px;
  width: 480px;
  max-height: calc(100% - 110px);
  background: #fff;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
  display: flex;
  flex-direction: column;
  z-index: 100;
  font-size: 12px;

  .panel-header {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid #ebeef5;
    flex-shrink: 0;

    .panel-title {
      font-size: 14px;
      font-weight: 600;
      color: #303133;
      flex: 1;
    }

    .el-button {
      padding: 2px;
    }
  }

  .panel-body {
    flex: 1;
    overflow-y: auto;
    padding: 0 10px 8px;
  }

  .panel-footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 8px 10px;
    border-top: 1px solid #ebeef5;
    flex-shrink: 0;
  }
}

.env-section-title {
  font-size: 13px;
  font-weight: 600;
  color: #409eff;
  margin: 8px 0 4px;
  padding-bottom: 3px;
  border-bottom: none;
  cursor: pointer;
  user-select: none;
  display: flex;
  align-items: center;
  gap: 4px;

  &:first-child {
    margin-top: 2px;
  }

  &:hover {
    color: #66b1ff;
  }

  .collapse-arrow {
    display: inline-block;
    width: 0;
    height: 0;
    border-left: 4px solid currentColor;
    border-top: 3px solid transparent;
    border-bottom: 3px solid transparent;
    transition: transform 0.2s;
    flex-shrink: 0;

    &.collapsed {
      transform: rotate(-90deg);
    }
  }
}

.cal-section {
  font-size: 13px;
  font-weight: 600;
  color: #409eff;
  margin: 10px 0 6px;
  padding-bottom: 4px;
  border-bottom: 1px solid #ebeef5;
}

.form-hint {
  font-size: 11px;
  color: #909399;
  margin-left: 4px;
}

:deep(.el-form-item) {
  margin-bottom: 4px;
}

:deep(.el-form-item .el-form-item__label) {
  font-size: 11px;
}

:deep(.el-input-number) {
  width: 130px;
}

:deep(.el-select) {
  width: 130px;
}

:deep(.el-tabs__header) {
  margin-bottom: 0;
}

:deep(.el-tabs__nav-wrap::after) {
  height: 1px;
}

:deep(.el-tabs__item) {
  font-size: 12px;
  height: 34px;
  line-height: 34px;
  padding: 0 16px;
}
</style>
