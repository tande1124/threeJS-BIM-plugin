<!-- BIM 位置配准面板（嵌入 EnvConfigPanel「地图配准」tab 使用：参数输入 / 拖拽 / 微调） -->
<template>
  <div class="calibration-panel">
    <div class="panel-body">
      <!-- 配准对象（仅多模型显示） -->
      <div v-if="isMultiModel" class="cal-target-row">
        <span class="cal-target-label">配准对象</span>
        <el-select v-model="selectedModelId" size="small" class="cal-target-select" :teleported="false"
          :disabled="!modelList.length" @change="handleModelChange">
          <el-option v-for="m in modelList" :key="m.sourceId" :label="m.name" :value="m.sourceId">
            <div class="cal-option-row">
              <span class="cal-option-name">{{ m.name }}</span>
              <span class="cal-option-id">{{ m.sourceId }}</span>
            </div>
          </el-option>
        </el-select>
        <span v-if="modelList.length" class="cal-state-tag" :class="'is-' + selectedState">
          {{ selectedStateLabel }}
        </span>
        <el-button link type="primary" size="small" :disabled="!selectedModelId"
          @click="flyToModel(selectedModelId)">定位</el-button>
      </div>
      <div v-if="!modelList.length" class="cal-empty">未加载 BIM 模型</div>

      <el-form :model="manualGeo" label-width="80px" size="small" @submit.prevent>
        <!-- 作用范围（仅多模型显示） -->
        <div v-if="isMultiModel" class="cal-mode-row">
          <span class="cal-mode-label">作用范围</span>
          <div class="cal-segment">
            <button type="button" class="cal-seg-btn" :class="{ active: scope === 'model' }"
              :disabled="!selectedModelId" @click="setScope('model')">当前模型</button>
            <button type="button" class="cal-seg-btn" :class="{ active: scope === 'base' }"
              @click="setScope('base')">基准</button>
          </div>
          <span v-if="scope === 'base'" class="cal-mode-tip">所有继承基准的模型一起生效</span>
        </div>

        <div class="cal-form-grid">
          <el-form-item label="中央经线">
            <el-input-number v-model="manualGeo.centralMeridianDeg" :step="1" :precision="0"
              :disabled="isMultiModel && scope === 'model'"
              controls-position="right" style="width: 130px" />
            <span class="cal-unit">°</span>
          </el-form-item>
          <el-form-item label="X偏移">
            <el-input-number v-model="manualGeo.offsetX" :step="1" :precision="2"
              controls-position="right" style="width: 130px" />
            <span class="cal-unit">m</span>
          </el-form-item>
          <el-form-item label="Y偏移">
            <el-input-number v-model="manualGeo.offsetY" :step="1" :precision="2"
              controls-position="right" style="width: 130px" />
            <span class="cal-unit">m</span>
          </el-form-item>
          <el-form-item label="Z偏移">
            <el-input-number v-model="manualGeo.offsetZ" :step="0.1" :precision="2"
              controls-position="right" style="width: 130px" />
            <span class="cal-unit">m</span>
          </el-form-item>
          <el-form-item label="方向角">
            <el-input-number v-model="manualGeo.headingDeg" :step="1" :precision="3"
              controls-position="right" style="width: 130px" />
            <span class="cal-unit">°</span>
          </el-form-item>
        </div>
        <!-- 相对基准增量（只读反馈，多模型且有偏差时显示） -->
        <div v-if="isMultiModel && scope === 'model' && hasDelta" class="cal-delta-row">
          <span class="cal-delta-label">相对基准</span>
          <span class="cal-delta-item">ΔX {{ formatDelta(deltaFromBase.offsetX) }} m</span>
          <span class="cal-delta-item">ΔY {{ formatDelta(deltaFromBase.offsetY) }} m</span>
          <span class="cal-delta-item">ΔZ {{ formatDelta(deltaFromBase.offsetZ) }} m</span>
          <span class="cal-delta-item">Δθ {{ formatDelta(deltaFromBase.headingDeg, 3) }}°</span>
        </div>

        <div class="cal-actions">
          <el-button type="primary" size="small" plain @click="applyManualGeo">应用</el-button>
          <template v-if="isMultiModel">
            <el-button link type="primary" size="small" :disabled="!selectedModelId || scope === 'base'"
              @click="setCurrentAsBase">设为基准</el-button>
            <el-button link type="primary" size="small" :disabled="!selectedModelId || selectedState === 'inherit'"
              @click="resetToInherit">恢复继承</el-button>
          </template>
        </div>
        <el-form-item label="控制柄">
          <el-checkbox :model-value="dragging" @change="toggleDrag" />
        </el-form-item>
        <div v-if="dragging" class="cal-hint">
          拖动箭头平移、Y 轴旋转；松开自动同步偏移与方向角，点击模型可移动控制柄
        </div>
        <div v-if="dragging && !geoBasisAvailable" class="cal-warning">
          提示：未获取到地理参考（未加载 3D Tiles 地形），拖拽/旋转只会移动模型，上方的参数无法换算。
        </div>

        <!-- 偏移微调 -->
        <div class="cal-dpad-card" v-show="dragging">
          <div class="cal-dpad-section">
            <span class="cal-dpad-label">水平偏移</span>
            <div class="cal-dpad-ring">
              <div class="cal-dpad">
                <button type="button" class="cal-dpad-btn cal-dpad-n" @click="applyDirection('north')" title="北"><span></span></button>
                <button type="button" class="cal-dpad-btn cal-dpad-w" @click="applyDirection('west')" title="西"><span></span></button>
                <div class="cal-dpad-center"><span>+</span></div>
                <button type="button" class="cal-dpad-btn cal-dpad-e" @click="applyDirection('east')" title="东"><span></span></button>
                <button type="button" class="cal-dpad-btn cal-dpad-s" @click="applyDirection('south')" title="南"><span></span></button>
              </div>
            </div>
          </div>
          <div class="cal-dpad-divider"></div>
          <div class="cal-dpad-section">
            <span class="cal-dpad-label">高程</span>
            <div class="cal-dpad-z">
              <button type="button" class="cal-dpad-btn cal-dpad-zbtn cal-dpad-up" @click="applyDirection('up')" title="上"><span></span></button>
              <button type="button" class="cal-dpad-btn cal-dpad-zbtn cal-dpad-down" @click="applyDirection('down')" title="下"><span></span></button>
            </div>
          </div>
        </div>

      </el-form>
    </div>
  </div>
</template>

<script>
import * as THREE from 'three'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { bimControls } from '../exports/bimControls'
import {
  scenePositionToLonLat,
  gaussKrugerForward,
  gaussKrugerInverse,
  createGeoReferenceMatrix,
} from '../utils/geo-coordinate'
import {
  normalizeGeo,
  normalizeGeoConfig,
  resolveModelGeo,
  upsertModelGeo,
  removeModelGeo,
  setGeoBase,
  rebaseToModel,
  cloneGeoConfig,
} from '../utils/geo-calibration'

function emptyManualGeo() {
  return {
    centralMeridianDeg: null,
    offsetX: null,
    offsetY: null,
    offsetZ: null,
    headingDeg: 0,
  }
}

function isFiniteNumber(value) {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
}

function isFiniteGeo(geo) {
  return !!geo && ['centralMeridianDeg', 'offsetX', 'offsetY', 'offsetZ'].every(
    (key) => isFiniteNumber(geo[key]),
  )
}

export default {
  name: 'CalibrationPanel',
  emits: ['geo-change', 'dragging-changed'],
  data() {
    return {
      dragging: false,
      currentGeoOrigin: null,
      stepSize: 1.0,
      manualGeo: emptyManualGeo(),
      geoBasisAvailable: false,
      // 多模型配准 UI 状态
      selectedModelId: '',
      scope: 'model',
      baseGeo: null,
      geoConfig: null,
      modelList: [],
    }
  },
  computed: {
    /** 是否多模型场景（单模型时隐藏多模型相关 UI） */
    isMultiModel() {
      return this.modelList.length > 1
    },
    selectedModelItem() {
      return this.modelList.find((m) => m.sourceId === this.selectedModelId) || null
    },
    selectedState() {
      return this.selectedModelItem?.state || 'inherit'
    },
    selectedStateLabel() {
      return this._stateLabel(this.selectedState)
    },
    deltaFromBase() {
      const base = this.baseGeo
      const g = this.manualGeo
      if (!isFiniteGeo(base) || !isFiniteGeo(g)) return null
      return {
        offsetX: Number(g.offsetX) - Number(base.offsetX),
        offsetY: Number(g.offsetY) - Number(base.offsetY),
        offsetZ: Number(g.offsetZ) - Number(base.offsetZ),
        headingDeg: (Number(g.headingDeg) || 0) - (Number(base.headingDeg) || 0),
      }
    },
    /** 相对基准是否有可见偏差（全 0 时隐藏 Δ 行） */
    hasDelta() {
      const d = this.deltaFromBase
      if (!d) return false
      return Math.abs(d.offsetX) > 0.01
        || Math.abs(d.offsetY) > 0.01
        || Math.abs(d.offsetZ) > 0.01
        || Math.abs(d.headingDeg) > 1e-3
    },
  },
  watch: {
    // 仅勾选「控制柄」时开启遮挡白边（地形遮挡的 BIM 部分显示白色轮廓线）
    dragging(val) {
      bimControls.setOccludedSilhouette?.(!!val)
    },
  },
  created() {
    this._ctrl = null
    this._gizmoControls = null
    this._gizmoRotate = null
    this._gizmoProxy = null
    this._gizmoCtrl = null
    this._snapshot = null
    this._applyPromise = null
    this._geoConfigSnapshot = null
  },
  beforeUnmount() {
    try { this._disableDragMode() } catch (e) { /* ignore */ }
    try { this._disposeGizmo() } catch (e) { /* ignore */ }
    this._ctrl = null
    this._snapshot = null
    this._applyPromise = null
  },
  methods: {
    // ====== 打开 / 关闭 ======

    /**
     * 打开配准面板
     * @param {Object} viewer - InsBimPlusViewer 组件实例
     * @param {Object} [initialGeo] - 当前偏移参数
     */
    show(viewer, initialGeo) {
      this._ctrl = viewer?.controller || null
      this._viewerId = viewer?.viewerId
      this._applyPromise = null
      this._geoConfigTouched = false
      this.dragging = false
      this.currentGeoOrigin = null
      this.manualGeo = emptyManualGeo()
      this.scope = 'model'

      try { this._disableDragMode() } catch (e) { /* ignore */ }
      if (this._gizmoCtrl && this._gizmoCtrl !== this._ctrl) {
        this._disposeGizmo()
      }

      this._captureSnapshot()
      this.geoConfig = this._loadGeoConfig(initialGeo)
      this._syncBaseFromConfig()
      this._refreshModelList()
      const resolved = this._resolveInitialGeo(initialGeo)
      this.currentGeoOrigin = resolved ? { ...resolved } : null
      this.geoBasisAvailable = !!resolved
      this._syncManualFromGeo(this.currentGeoOrigin)
      this._geoConfigSnapshot = cloneGeoConfig(this.geoConfig)
      this.visible = true
    },

    /** 强制关闭（父组件关闭参数面板时调用）：退出拖拽并还原模型位姿与配准配置 */
    forceClose() {
      try { this._disableDragMode() } catch (e) { /* ignore */ }
      const wasDragging = this.dragging
      this.dragging = false
      if (wasDragging) this.$emit('dragging-changed', false)
      const snapshotConfig = cloneGeoConfig(this._geoConfigSnapshot)
      this._geoConfigSnapshot = null
      const touched = this._geoConfigTouched
      this._restoreSnapshot()
        .then(() => {
          if (snapshotConfig) {
            this.geoConfig = snapshotConfig
            this._syncBaseFromConfig()
            this._refreshModelList()
            // 同步还原配置缓存（矩阵与已还原的位姿一致）
            this._applyConfig().catch(() => {})
          } else if (touched) {
            // 打开时没有配准配置，取消时清掉本次会话写入的缓存
            this.geoConfig = null
            this.baseGeo = null
            this._refreshModelList()
            bimControls.clearGeoConfig?.(this._viewerId)
          }
        })
        .catch(() => {})
    },

    /** 接受当前配准结果（父组件保存成功后调用）：退出拖拽并放弃快照还原 */
    accept() {
      try { this._disableDragMode() } catch (e) { /* ignore */ }
      const wasDragging = this.dragging
      this.dragging = false
      if (wasDragging) this.$emit('dragging-changed', false)
      this._snapshot = null
      this._geoConfigSnapshot = null
    },

    /** 停止拖拽（切换 tab 时调用），并把最新配准参数同步给父组件 */
    stopDrag() {
      if (this.dragging) {
        try { this._disableDragMode() } catch (e) { /* ignore */ }
        this.dragging = false
        this.$emit('dragging-changed', false)
        this._syncToParent()
      }
    },

    // ====== 多模型配准 UI ======

    /** 读取场景中全部已加载的 GLB 模型 */
    _getAllModels() {
      return this._ctrl?.gltfModelLoader?.root?.children ?? []
    },

    /** 当前选中的模型对象 */
    _getSelectedModel() {
      const models = this._getAllModels()
      if (!models.length) return null
      const found = models.find((m, i) => this._modelSourceId(m, i) === this.selectedModelId)
      return found || models[0]
    },

    /** 当前操作是否作用在“基准/全部模型”上（单模型场景等同于基准） */
    _isBaseTarget() {
      return !this.isMultiModel || this.scope === 'base'
    },

    /** 本次配准操作作用的模型集合 */
    _getTargetModels() {
      if (this._isBaseTarget()) return this._getAllModels()
      const model = this._getSelectedModel()
      return model ? [model] : []
    },

    /** 反算/校验参数时参照的模型（基准范围取第一个模型） */
    _getReconcileModel() {
      if (this._isBaseTarget()) return this._getAllModels()[0] || null
      return this._getSelectedModel()
    },

    /** 是否可以从模型位姿反算配准参数（多模型基准范围没有对应模型，跳过反算） */
    _shouldReconcileFromModel() {
      return !this.isMultiModel || this.scope !== 'base'
    },

    _modelSourceId(model, index = 0) {
      return model?.userData?.sourceId || model?.name || `model-${index}`
    },

    _modelDisplayName(model, sourceId) {
      return model?.userData?.displayName || model?.name || sourceId
    },

    _stateLabel(state) {
      return { inherit: '继承基准', delta: '增量', absolute: '独立' }[state] || '继承基准'
    },

    /** 刷新模型清单与每个模型的参数状态（基于 geoConfig 条目） */
    _refreshModelList() {
      const models = this._getAllModels()
      const list = []
      models.forEach((model, index) => {
        const sourceId = this._modelSourceId(model, index)
        const name = this._modelDisplayName(model, sourceId)
        const entry = this.geoConfig?.models?.[sourceId]
        let state = 'inherit'
        let summary = ''
        if (entry?.mode === 'absolute') {
          state = 'absolute'
          summary = `中央经线 ${Number(entry.centralMeridianDeg)}°`
        } else if (entry) {
          state = 'delta'
          summary = `Δ${this.formatDelta(entry.dOffsetX)}, ${this.formatDelta(entry.dOffsetY)}, ${this.formatDelta(entry.dOffsetZ)} m · ${this.formatDelta(entry.dHeadingDeg, 3)}°`
        } else if (!this.geoConfig && isFiniteGeo(model.userData?.geoOrigin) && isFiniteGeo(this.baseGeo)) {
          // 配置不可用时的兜底：按模型 geoOrigin 与基准比较
          const geo = model.userData.geoOrigin
          const cmSame = Math.abs(Number(geo.centralMeridianDeg) - Number(this.baseGeo.centralMeridianDeg)) < 1e-9
          const dx = Number(geo.offsetX) - Number(this.baseGeo.offsetX)
          const dy = Number(geo.offsetY) - Number(this.baseGeo.offsetY)
          const dz = Number(geo.offsetZ) - Number(this.baseGeo.offsetZ)
          const dh = (Number(geo.headingDeg) || 0) - (Number(this.baseGeo.headingDeg) || 0)
          if (!cmSame) {
            state = 'absolute'
            summary = `中央经线 ${Number(geo.centralMeridianDeg)}°`
          } else if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01 || Math.abs(dz) > 0.01 || Math.abs(dh) > 1e-3) {
            state = 'delta'
            summary = `Δ${this.formatDelta(dx)}, ${this.formatDelta(dy)}, ${this.formatDelta(dz)} m · ${this.formatDelta(dh, 3)}°`
          }
        }
        list.push({ sourceId, name, state, stateLabel: this._stateLabel(state), summary })
      })
      this.modelList = list
      if (!list.some((m) => m.sourceId === this.selectedModelId)) {
        this.selectedModelId = list[0]?.sourceId || ''
      }
      if (list.length <= 1) this.scope = 'model'
    },

    /** 读取/构建多模型配准配置：优先 viewer 缓存，否则由场景模型反推 */
    _loadGeoConfig(initialGeo) {
      const fromStore = normalizeGeoConfig(bimControls.getGeoConfig?.())
      if (fromStore) return fromStore

      const models = this._getAllModels()
      const baseCandidate = normalizeGeo(initialGeo) || this._readModelGeoOrigin(null, models[0])
      if (!baseCandidate) return null

      let cfg = normalizeGeoConfig(baseCandidate)
      models.forEach((model, index) => {
        const geo = normalizeGeo(model.userData?.geoOrigin)
          || this._readModelGeoOrigin(baseCandidate, model)
        if (!geo) return
        cfg = upsertModelGeo(cfg, this._modelSourceId(model, index), geo)
      })
      return cfg
    },

    /** 把配置中的基准同步到 baseGeo（供 Δ 行与范围切换使用） */
    _syncBaseFromConfig() {
      const cfg = this.geoConfig
      this.baseGeo = cfg
        ? {
          centralMeridianDeg: cfg.centralMeridianDeg,
          offsetX: cfg.base.offsetX,
          offsetY: cfg.base.offsetY,
          offsetZ: cfg.base.offsetZ,
          headingDeg: cfg.base.headingDeg,
        }
        : null
    },

    /** 当前选中模型的 sourceId（找不到时退回第一个模型） */
    _selectedSourceId() {
      if (this.selectedModelId) return this.selectedModelId
      const model = this._getSelectedModel()
      if (!model) return null
      const models = this._getAllModels()
      const index = models.indexOf(model)
      return this._modelSourceId(model, index >= 0 ? index : 0)
    },

    /** 解析当前操作目标的绝对参数（基准范围取 base，模型范围取配置/模型反算） */
    _resolveSelectedGeo() {
      if (this._isBaseTarget() && isFiniteGeo(this.baseGeo)) {
        return normalizeGeo(this.baseGeo)
      }
      const sourceId = this._selectedSourceId()
      const fromConfig = resolveModelGeo(this.geoConfig, sourceId)
      if (fromConfig) return fromConfig
      return this._readModelGeoOrigin(this.baseGeo || this.manualGeo, this._getReconcileModel())
    },

    /** 把当前 geoConfig 应用到 viewer（同步配置缓存并按模型重新定位） */
    _applyConfig() {
      if (!this.geoConfig) return Promise.resolve(false)
      this._geoConfigTouched = true
      const result = bimControls.setGltfGeoOrigin?.(cloneGeoConfig(this.geoConfig))
      this._applyPromise = Promise.resolve(result).catch((err) => {
        console.error('[CalibrationPanel] 应用配准配置失败', err)
      })
      return this._applyPromise
    },

    /** 只重新定位单个模型（模型范围操作，避免整场景重复套矩阵） */
    _applyModelConfig(sourceId, geo) {
      if (!sourceId || !isFiniteGeo(geo)) return this._applyConfig()
      this._geoConfigTouched = true
      const result = bimControls.setModelGeoOrigin?.(sourceId, geo)
      this._applyPromise = Promise.resolve(result)
        .then((ok) => {
          // 缓存尚未建立等情况：回退全量应用（同时建立缓存）
          if (ok === false) return this._applyConfig()
          return true
        })
        .catch((err) => {
          console.error('[CalibrationPanel] 应用模型配准参数失败', err)
        })
      return this._applyPromise
    },

    formatDelta(value, precision = 2) {
      const num = Number(value)
      if (!Number.isFinite(num)) return '0'
      const fixed = num.toFixed(precision)
      return num > 0 ? `+${fixed}` : fixed
    },

    /** 切换配准对象：停止拖拽，加载该模型参数到面板 */
    handleModelChange(sourceId) {
      if (!sourceId) return
      if (this.dragging) this.stopDrag()
      this.selectedModelId = sourceId
      const geo = this._resolveSelectedGeo()
      this.currentGeoOrigin = geo ? { ...geo } : null
      this.geoBasisAvailable = !!geo
      this._syncManualFromGeo(this.currentGeoOrigin)
    },

    setScope(scope) {
      if (!this.isMultiModel || scope === this.scope) return
      if (this.dragging) this.stopDrag()
      this.scope = scope
      if (scope === 'base' && isFiniteGeo(this.baseGeo)) {
        this.currentGeoOrigin = { ...this.baseGeo }
        this._syncManualFromGeo(this.currentGeoOrigin)
      } else if (scope === 'model') {
        const geo = this._resolveSelectedGeo()
        if (geo) {
          this.currentGeoOrigin = { ...geo }
          this._syncManualFromGeo(geo)
        }
      }
    },

    /** 以当前面板参数作为全局基准，同时保持其他模型实际落点不变 */
    async setCurrentAsBase() {
      const geo = this._manualGeoToTarget()
      if (!geo) {
        console.warn('请填写完整的配准参数')
        return
      }
      const sourceId = this._selectedSourceId()
      const allIds = this.modelList.map((m) => m.sourceId)
      this.geoConfig = rebaseToModel(this.geoConfig, sourceId, geo, allIds)
      this._syncBaseFromConfig()
      this.currentGeoOrigin = { ...geo }
      await this._applyConfig()
      this._refreshModelList()
      this._syncToParent()
    },

    /** 当前模型恢复为继承基准 */
    async resetToInherit() {
      const base = this.baseGeo
      if (!isFiniteGeo(base)) return
      const sourceId = this._selectedSourceId()
      if (!sourceId) return
      this.geoConfig = removeModelGeo(this.geoConfig, sourceId)
      this.currentGeoOrigin = { ...base }
      this._syncManualFromGeo(this.currentGeoOrigin)
      await this._applyModelConfig(sourceId, base)
      this._refreshModelList()
      this._syncToParent()
    },

    flyToModel(sourceId) {
      if (!sourceId) return
      this._ctrl?.flyToModel?.(sourceId, 900, 'glb')
    },

    /** 把面板输入转成标准 geo 对象 */
    _manualGeoToTarget() {
      const g = this.manualGeo
      if (!isFiniteGeo(g)) return null
      return {
        centralMeridianDeg: Number(g.centralMeridianDeg),
        offsetX: Number(g.offsetX),
        offsetY: Number(g.offsetY),
        offsetZ: Number(g.offsetZ),
        headingDeg: Number(g.headingDeg) || 0,
      }
    },

    // ====== 模型拾取 ======

    /**
     * 由父组件转发的模型拾取信息
     * 拖拽模式下点击模型任意位置，把控制柄移到该处作为偏移/旋转的基准点
     */
    handleGltfPick(info) {
      if (!this.visible || !this.dragging) return
      if (info?.worldPosition && this._gizmoProxy) {
        this._gizmoProxy.position.copy(info.worldPosition)
      }
    },

    // ====== 手动模式 ======

    applyManualGeo() {
      const g = this.manualGeo
      if (!isFiniteGeo(g)) {
        console.warn('请填写完整的配准参数')
        return
      }
      if (!this.currentGeoOrigin && !g.offsetX && !g.offsetY && !g.offsetZ) {
        console.warn('手动参数尚未初始化（offsetX/Y/Z 均为 0），请先加载模型或使用拖拽模式')
        return
      }
      const ctrl = this._ctrl
      const models = this._getTargetModels()
      const headingDeg = Number(g.headingDeg) || 0
      const target = {
        centralMeridianDeg: Number(g.centralMeridianDeg),
        offsetX: Number(g.offsetX),
        offsetY: Number(g.offsetY),
        offsetZ: Number(g.offsetZ),
        headingDeg,
      }

      // 中央经线变更时重投影 offsets
      const prevCM = Number(this.currentGeoOrigin?.centralMeridianDeg)
      if (isFiniteGeo(this.currentGeoOrigin)
        && Math.abs(target.centralMeridianDeg - prevCM) > 1e-9) {
        const prev = this.currentGeoOrigin
        const offsetEdited = Math.abs(Number(g.offsetX) - Number(prev.offsetX)) > 0.01
          || Math.abs(Number(g.offsetY) - Number(prev.offsetY)) > 0.01
        if (!offsetEdited) {
          const { longitude, latitude } = gaussKrugerInverse(
            Number(prev.offsetX), Number(prev.offsetY), prevCM,
          )
          const { easting, northing } = gaussKrugerForward(
            longitude, latitude, target.centralMeridianDeg,
          )
          target.offsetX = easting
          target.offsetY = northing
          this.manualGeo.offsetX = easting
          this.manualGeo.offsetY = northing
        }
      }

      const currentHeadingDeg = Number(this.currentGeoOrigin?.headingDeg) || 0
      const prevGeo = this.currentGeoOrigin
      // 基准范围与 base 比较；模型范围与模型当前反算值比较
      const compareGeo = this._isBaseTarget()
        ? (isFiniteGeo(this.baseGeo) ? this.baseGeo : prevGeo)
        : (this._reconcileGeoFromModel(currentHeadingDeg) || prevGeo)

      // 参数与当前位置一致时跳过绝对定位
      const same = isFiniteGeo(compareGeo)
        && Math.abs(target.centralMeridianDeg - Number(compareGeo.centralMeridianDeg)) < 1e-9
        && Math.abs(target.offsetX - Number(compareGeo.offsetX)) < 0.01
        && Math.abs(target.offsetY - Number(compareGeo.offsetY)) < 0.01
        && Math.abs(target.offsetZ - Number(compareGeo.offsetZ)) < 0.01
        && Math.abs(headingDeg - (Number(compareGeo.headingDeg) || 0)) < 1e-3
      if (same) {
        this.currentGeoOrigin = target
        this._syncToParent()
        return
      }

      // 更新配置：基准范围改 base，模型范围写入该模型的增量/独立条目
      if (this._isBaseTarget()) {
        this.geoConfig = setGeoBase(this.geoConfig, target)
      } else {
        if (!this.geoConfig) this.geoConfig = normalizeGeoConfig(target)
        this.geoConfig = upsertModelGeo(this.geoConfig, this._selectedSourceId(), target)
      }
      this._syncBaseFromConfig()

      if (ctrl?.getEcefToSceneTransform?.()) {
        this.currentGeoOrigin = target
        const sourceId = this._isBaseTarget() ? null : this._selectedSourceId()
        const applyTask = sourceId
          ? this._applyModelConfig(sourceId, target)
          : this._applyConfig()
        applyTask.then(() => this._refreshModelList())
      } else {
        // 无地形变换：退化为按参数差值平移目标模型
        if (isFiniteGeo(prevGeo)) {
          const delta = new THREE.Vector3(
            target.offsetX - Number(prevGeo.offsetX),
            target.offsetZ - Number(prevGeo.offsetZ),
            -(target.offsetY - Number(prevGeo.offsetY)),
          )
          for (const model of models) model.position.add(delta)
        }
        this.currentGeoOrigin = target
        for (const model of models) model.userData.geoOrigin = { ...target }
        this._refreshModelList()
      }
      this._syncToParent()
    },

    /** 保存前收尾 */
    prepareSave() {
      if (!this.visible) return
      if (this._isManualDirty()) {
        this.applyManualGeo()
        return
      }
      const headingDeg = Number(this.currentGeoOrigin?.headingDeg) || 0
      const reconciled = this._shouldReconcileFromModel()
        ? this._reconcileGeoFromModel(headingDeg)
        : null
      if (reconciled) {
        this.currentGeoOrigin = reconciled
        this._syncManualFromGeo(reconciled)
        if (this._isBaseTarget()) {
          this.geoConfig = setGeoBase(this.geoConfig, reconciled)
        } else {
          if (!this.geoConfig) this.geoConfig = normalizeGeoConfig(reconciled)
          this.geoConfig = upsertModelGeo(this.geoConfig, this._selectedSourceId(), reconciled)
        }
        this._syncBaseFromConfig()
        if (this._isBaseTarget()) {
          this._applyConfig()
        } else {
          this._applyModelConfig(this._selectedSourceId(), reconciled)
        }
        this._refreshModelList()
      }
      this._syncToParent()
    },

    _isManualDirty() {
      const geo = this.currentGeoOrigin
      const g = this.manualGeo
      if (!isFiniteGeo(geo)) return isFiniteGeo(g)
      return Math.abs(Number(g.centralMeridianDeg) - Number(geo.centralMeridianDeg)) > 1e-9
        || Math.abs(Number(g.offsetX) - Number(geo.offsetX)) > 0.01
        || Math.abs(Number(g.offsetY) - Number(geo.offsetY)) > 0.01
        || Math.abs(Number(g.offsetZ) - Number(geo.offsetZ)) > 0.01
        || Math.abs((Number(g.headingDeg) || 0) - (Number(geo.headingDeg) || 0)) > 1e-3
    },

    // ====== 拖拽模式 ======

    toggleDrag() {
      if (this.dragging) {
        this._disableDragMode()
        this.dragging = false
        this.$emit('dragging-changed', false)
        return
      }
      if (!this._enableDragMode()) {
        this.dragging = false
        console.warn('请先加载地形与 GLB 模型')
        return
      }
      this.dragging = true
      this.$emit('dragging-changed', true)
      if (!this.geoBasisAvailable) {
        console.warn('未获取到地理参考（场景缺少 3D Tiles 地形），拖拽只会移动模型，无法换算配准参数')
      }
    },

    _enableDragMode() {
      const ctrl = this._ctrl
      if (!ctrl) return false

      const modelRoot = ctrl.gltfModelLoader?.root
      if (!modelRoot || modelRoot.children.length === 0) return false

      if (!this._gizmoControls || this._gizmoCtrl !== ctrl) {
        this._disposeGizmo()
        try {
          this._initDragGizmo(ctrl)
        } catch (err) {
          console.error('[拖拽] 手柄初始化失败:', err)
          return false
        }
      }

      const box = new THREE.Box3()
      for (const model of this._getTargetModels()) box.expandByObject(model)
      if (!box.isEmpty()) {
        this._gizmoProxy.position.copy(box.getCenter(new THREE.Vector3()))
      }

      const geo = this._resolveSelectedGeo()
      this.geoBasisAvailable = !!geo
      if (geo) {
        this.currentGeoOrigin = { ...geo }
        this._syncManualFromGeo(geo)
      }

      ctrl.gltfModelLoader?.setClickPickEnabled?.(false)

      this._gizmoControls.attach(this._gizmoProxy)
      this._gizmoRotate?.attach(this._gizmoProxy)
      return true
    },

    _disableDragMode() {
      this._gizmoControls?.detach()
      this._gizmoRotate?.detach()
      const controls = this._ctrl?.cameraManager?.controls
      if (controls) controls.enabled = true
      this._ctrl?.gltfModelLoader?.setClickPickEnabled?.(true)
      this.dragging = false
    },

    _initDragGizmo(ctrl) {
      const modelRoot = ctrl.gltfModelLoader.root
      const camera = ctrl.cameraManager.camera
      const domElement = ctrl.renderer.domElement

      const proxy = new THREE.Object3D()
      proxy.name = '__dragProxy__'
      ctrl.scene.add(proxy)

      const makeGizmo = (mode) => {
        const gizmo = new TransformControls(camera, domElement)
        gizmo.setMode(mode)
        gizmo.setSize(0.9)
        gizmo.setSpace('world')

        if (mode === 'rotate') {
          gizmo.showX = false
          gizmo.showZ = false
          gizmo.showE = false
          gizmo.showXYZE = false
        }

        const helper = gizmo.getHelper()
        helper.traverse((obj) => {
          obj.layers.set(2)
          obj.layers.enable(0)
          if (obj.isMesh || obj.isLine) {
            obj.userData.isControlHandle = true
            obj.castShadow = false
            obj.receiveShadow = false
          }
        })
        gizmo.getRaycaster?.()?.layers?.enableAll?.()
        ctrl.scene.add(helper)

        return gizmo
      }

      const gizmoMove = makeGizmo('translate')
      const gizmoRotate = makeGizmo('rotate')

      const bindDragging = (other) => (e) => {
        ctrl.cameraManager.controls.enabled = !e.value
        if (e.value) {
          other.enabled = false
        } else {
          setTimeout(() => { other.enabled = true }, 0)
        }
      }
      gizmoMove.addEventListener('dragging-changed', bindDragging(gizmoRotate))
      gizmoRotate.addEventListener('dragging-changed', bindDragging(gizmoMove))

      let dragState = null

      const syncPanel = (geo) => {
        this.currentGeoOrigin = { ...geo }
        this.manualGeo.offsetX = geo.offsetX
        this.manualGeo.offsetY = geo.offsetY
        this.manualGeo.offsetZ = geo.offsetZ
        this.manualGeo.headingDeg = geo.headingDeg ?? 0
      }

      const beginDrag = (kind) => {
        let startGeo = this._resolveSelectedGeo()
        if (!startGeo && isFiniteGeo(this.currentGeoOrigin)) {
          startGeo = { ...this.currentGeoOrigin }
        }

        const hasGeo = !!startGeo
        if (!startGeo) {
          startGeo = {
            centralMeridianDeg: isFiniteNumber(this.manualGeo.centralMeridianDeg)
              ? Number(this.manualGeo.centralMeridianDeg) : 0,
            offsetX: 0, offsetY: 0, offsetZ: 0,
            headingDeg: 0,
          }
          console.warn('[拖拽] 未获取到配准参数，仅移动模型')
        }

        const models = this._getTargetModels()
        const ecefToScene = ctrl.getEcefToSceneTransform?.()

        // 基准范围（多模型）下基准本身没有对应模型，方向角直接沿用 base，不从模型反算
        const useModelHeading = !(this.isMultiModel && this._isBaseTarget())
        const derivedHeading = hasGeo && ecefToScene && useModelHeading
          ? this._headingFromModel(models[0], ecefToScene, startGeo)
          : null
        if (derivedHeading != null) {
          startGeo = { ...startGeo, headingDeg: derivedHeading }
        }

        if (hasGeo) {
          this.currentGeoOrigin = { ...startGeo }
          this._syncManualFromGeo(startGeo)
        }

        const canBackSolve = hasGeo
          && models.every((m) => !m.userData?._usedFallbackEcef)
          && !!ecefToScene
        const startOriginScene = canBackSolve
          ? new THREE.Vector3().setFromMatrixPosition(
            createGeoReferenceMatrix(startGeo, ecefToScene),
          )
          : null

        dragState = {
          kind,
          proxyStartPos: proxy.position.clone(),
          proxyQuatStart: proxy.quaternion.clone(),
          pivot: proxy.position.clone(),
          startGeo,
          hasGeo,
          startHeading: Number(startGeo.headingDeg) || 0,
          startOriginScene,
          models,
          modelStartPositions: new Map(),
          modelStartQuats: new Map(),
        }
        for (const model of models) {
          dragState.modelStartPositions.set(model, model.position.clone())
          dragState.modelStartQuats.set(model, model.quaternion.clone())
        }
      }
      gizmoMove.addEventListener('mouseDown', () => beginDrag('translate'))
      gizmoRotate.addEventListener('mouseDown', () => beginDrag('rotate'))

      const onObjectChange = () => {
        if (!dragState) return

        if (dragState.kind === 'rotate') {
          const dq = proxy.quaternion.clone()
            .multiply(dragState.proxyQuatStart.clone().invert())
          const pivot = dragState.pivot

          for (const [model, startPos] of dragState.modelStartPositions) {
            model.position.copy(startPos).sub(pivot).applyQuaternion(dq).add(pivot)
            model.quaternion.copy(dragState.modelStartQuats.get(model)).premultiply(dq)
          }

          if (!dragState.hasGeo) return

          const phi = new THREE.Euler().setFromQuaternion(dq, 'YXZ').y
          const headingDeg = dragState.startHeading + THREE.MathUtils.radToDeg(phi)

          const originScene = dragState.startOriginScene && dragState.pivot.clone()
            .add(dragState.startOriginScene.clone().sub(dragState.pivot).applyQuaternion(dq))
          const next = (originScene
            && this._geoOriginAtScene(ctrl, originScene, dragState.startGeo))
            || { ...dragState.startGeo }
          next.headingDeg = headingDeg
          syncPanel(next)
          return
        }

        const delta = proxy.position.clone().sub(dragState.proxyStartPos)
        for (const [model, startPos] of dragState.modelStartPositions) {
          model.position.copy(startPos).add(delta)
        }

        if (!dragState.hasGeo) return

        const geo = dragState.startGeo
        const next = (dragState.startOriginScene
          && this._geoOriginAtScene(
            ctrl,
            dragState.startOriginScene.clone().add(delta),
            geo,
          ))
          || {
            ...geo,
            offsetX: geo.offsetX + delta.x,
            offsetY: geo.offsetY - delta.z,
            offsetZ: geo.offsetZ + delta.y,
          }
        syncPanel(next)
      }
      gizmoMove.addEventListener('objectChange', onObjectChange)
      gizmoRotate.addEventListener('objectChange', onObjectChange)

      const endDrag = () => {
        if (dragState?.hasGeo && this.currentGeoOrigin) {
          const headingDeg = ((Number(this.currentGeoOrigin.headingDeg) || 0) + 540) % 360 - 180
          this.currentGeoOrigin = { ...this.currentGeoOrigin, headingDeg }
          this.manualGeo.headingDeg = headingDeg

          if (this._shouldReconcileFromModel()) {
            const reconciled = this._reconcileGeoFromModel(headingDeg)
            if (reconciled) {
              this.currentGeoOrigin = reconciled
              this._syncManualFromGeo(reconciled)
            }
          }

          const geo = { ...this.currentGeoOrigin }
          if (this._isBaseTarget()) {
            this.geoConfig = setGeoBase(this.geoConfig, geo)
          } else {
            if (!this.geoConfig) this.geoConfig = normalizeGeoConfig(geo)
            this.geoConfig = upsertModelGeo(this.geoConfig, this._selectedSourceId(), geo)
          }
          this._syncBaseFromConfig()
          const sourceId = this._isBaseTarget() ? null : this._selectedSourceId()
          const applyTask = sourceId
            ? this._applyModelConfig(sourceId, geo)
            : this._applyConfig()
          applyTask.then(() => this._refreshModelList())
          this._syncToParent()
        }

        proxy.quaternion.identity()
        dragState = null
      }
      gizmoMove.addEventListener('mouseUp', endDrag)
      gizmoRotate.addEventListener('mouseUp', endDrag)

      this._gizmoControls = gizmoMove
      this._gizmoRotate = gizmoRotate
      this._gizmoProxy = proxy
      this._gizmoCtrl = ctrl
    },

    _disposeGizmo() {
      const dispose = (gizmo) => {
        if (!gizmo) return
        try {
          const helper = gizmo.getHelper?.()
          if (helper?.parent) helper.parent.remove(helper)
          gizmo.detach?.()
          gizmo.dispose?.()
        } catch (e) { /* ignore */ }
      }
      dispose(this._gizmoControls)
      dispose(this._gizmoRotate)
      if (this._gizmoProxy?.parent) this._gizmoProxy.parent.remove(this._gizmoProxy)
      this._gizmoControls = null
      this._gizmoRotate = null
      this._gizmoProxy = null
      this._gizmoCtrl = null
    },

    _reconcileGeoFromModel(headingDeg, model = this._getReconcileModel()) {
      const ctrl = this._ctrl
      const ecefToScene = ctrl?.getEcefToSceneTransform?.()
      if (!ecefToScene) return null
      if (!isFiniteGeo(this.currentGeoOrigin)) return null

      if (!model) return null

      model.updateMatrixWorld(true)
      const originScene = new THREE.Vector3().setFromMatrixPosition(model.matrixWorld)
      const geo = this._geoOriginAtScene(ctrl, originScene, this.currentGeoOrigin)
      if (!geo) return null

      const derived = this._headingFromModel(model, ecefToScene, geo)
      geo.headingDeg = derived != null ? derived : (Number(headingDeg) || 0)
      return geo
    },

    _headingFromModel(model, ecefToScene, baseGeo) {
      if (!model || !ecefToScene || !isFiniteGeo(baseGeo)) return null

      const zero = createGeoReferenceMatrix({
        centralMeridianDeg: Number(baseGeo.centralMeridianDeg),
        offsetX: Number(baseGeo.offsetX),
        offsetY: Number(baseGeo.offsetY),
        offsetZ: Number(baseGeo.offsetZ),
        headingDeg: 0,
      }, ecefToScene)

      const tmpP = new THREE.Vector3()
      const tmpS = new THREE.Vector3()
      const frameQ = new THREE.Quaternion()
      const modelQ = new THREE.Quaternion()
      zero.decompose(tmpP, frameQ, tmpS)
      model.updateMatrixWorld(true)
      model.matrixWorld.decompose(tmpP, modelQ, tmpS)

      const localQ = frameQ.clone().invert().multiply(modelQ)
      const euler = new THREE.Euler().setFromQuaternion(localQ, 'YXZ')
      const deg = THREE.MathUtils.radToDeg(euler.y)
      if (!Number.isFinite(deg)) return null
      return ((deg + 540) % 360) - 180
    },

    _geoOriginAtScene(ctrl, scenePos, baseGeo) {
      const ecefToScene = ctrl?.getEcefToSceneTransform?.()
      if (!ecefToScene || !baseGeo) return null

      const llh = scenePositionToLonLat(scenePos, ecefToScene)
      if (!llh) return null

      const { easting, northing } = gaussKrugerForward(
        llh.longitude,
        llh.latitude,
        Number(baseGeo.centralMeridianDeg),
      )
      return {
        ...baseGeo,
        offsetX: easting,
        offsetY: northing,
        offsetZ: llh.height,
      }
    },

    // ====== 偏移微调 ======

    applyDirection(dir) {
      const s = this.stepSize
      const map = {
        east: [s, 0, 0],
        west: [-s, 0, 0],
        north: [0, s, 0],
        south: [0, -s, 0],
        up: [0, 0, s],
        down: [0, 0, -s],
      }
      const [dx, dy, dz] = map[dir] || [0, 0, 0]
      this._applyOffset(dx, dy, dz)
    },

    _applyOffset(dx, dy, dz) {
      if (!isFiniteGeo(this.currentGeoOrigin)) {
        console.warn('请先设置配准参数')
        return
      }
      const ctrl = this._ctrl
      const models = this._getTargetModels()

      const delta = this._sceneDeltaFromGeoOffsets(ctrl, dx, dy, dz)
      for (const model of models) {
        model.position.add(delta)
      }
      if (this._gizmoProxy) {
        this._gizmoProxy.position.add(delta)
      }

      const reconciled = this._shouldReconcileFromModel()
        ? this._reconcileGeoFromModel(Number(this.currentGeoOrigin.headingDeg) || 0)
        : null
      const nextGeo = reconciled || {
        ...this.currentGeoOrigin,
        offsetX: Number(this.currentGeoOrigin.offsetX) + dx,
        offsetY: Number(this.currentGeoOrigin.offsetY) + dy,
        offsetZ: Number(this.currentGeoOrigin.offsetZ) + dz,
      }
      this.currentGeoOrigin = nextGeo
      this._syncManualFromGeo(nextGeo)
      if (this._isBaseTarget()) {
        this.geoConfig = setGeoBase(this.geoConfig, nextGeo)
      } else {
        if (!this.geoConfig) this.geoConfig = normalizeGeoConfig(nextGeo)
        this.geoConfig = upsertModelGeo(this.geoConfig, this._selectedSourceId(), nextGeo)
      }
      this._syncBaseFromConfig()
      const sourceId = this._isBaseTarget() ? null : this._selectedSourceId()
      const applyTask = sourceId
        ? this._applyModelConfig(sourceId, nextGeo)
        : this._applyConfig()
      applyTask.then(() => this._refreshModelList())
      this._syncToParent()
    },

    _sceneDeltaFromGeoOffsets(ctrl, dx, dy, dz) {
      const ecefToScene = ctrl?.getEcefToSceneTransform?.()
      const base = this.currentGeoOrigin
      if (!ecefToScene || !isFiniteGeo(base)) {
        return new THREE.Vector3(dx, dz, -dy)
      }
      const at = (offsetX, offsetY, offsetZ) => new THREE.Vector3()
        .setFromMatrixPosition(createGeoReferenceMatrix({
          ...base,
          offsetX,
          offsetY,
          offsetZ,
        }, ecefToScene))
      return at(
        Number(base.offsetX) + dx,
        Number(base.offsetY) + dy,
        Number(base.offsetZ) + dz,
      ).sub(at(Number(base.offsetX), Number(base.offsetY), Number(base.offsetZ)))
    },

    // ====== 内部工具 ======

    _syncToParent() {
      if (!isFiniteGeo(this.currentGeoOrigin)) return
      const payload = {
        centralMeridianDeg: this.currentGeoOrigin.centralMeridianDeg,
        offsetX: this.currentGeoOrigin.offsetX,
        offsetY: this.currentGeoOrigin.offsetY,
        offsetZ: this.currentGeoOrigin.offsetZ,
        headingDeg: this.currentGeoOrigin.headingDeg ?? 0,
      }
      const cfg = cloneGeoConfig(this.geoConfig)
      if (cfg) {
        // 同时输出 base/models 顶层字段：宿主把事件负载直接作为 geoInfoConfig 保存也能保留每模型条目
        payload.centralMeridianDeg = cfg.centralMeridianDeg
        payload.base = cfg.base
        payload.models = cfg.models
        payload.geoConfig = cfg
      }
      this.$emit('geo-change', payload)
    },

    _resolveInitialGeo(initialGeo) {
      const normalized = isFiniteGeo(initialGeo)
        ? {
          centralMeridianDeg: Number(initialGeo.centralMeridianDeg),
          offsetX: Number(initialGeo.offsetX),
          offsetY: Number(initialGeo.offsetY),
          offsetZ: Number(initialGeo.offsetZ),
          headingDeg: Number(initialGeo.headingDeg ?? 0),
        }
        : null

      const fromModel = this._readModelGeoOrigin(normalized || initialGeo)
      if (fromModel) {
        return {
          ...fromModel,
          headingDeg: fromModel.headingDeg ?? normalized?.headingDeg ?? 0,
        }
      }
      return normalized
    },

    _readModelGeoOrigin(fallbackGeo, model = this._getSelectedModel()) {
      const ctrl = this._ctrl
      if (!model) return null

      const cached = model.userData?.geoOrigin
      if (isFiniteGeo(cached)) {
        return {
          centralMeridianDeg: Number(cached.centralMeridianDeg),
          offsetX: Number(cached.offsetX),
          offsetY: Number(cached.offsetY),
          offsetZ: Number(cached.offsetZ),
          headingDeg: Number(cached.headingDeg ?? 0),
        }
      }

      const ecefToScene = ctrl?.getEcefToSceneTransform?.()
      if (!ecefToScene) return null

      model.updateMatrixWorld(true)
      const originScene = new THREE.Vector3().setFromMatrixPosition(model.matrixWorld)
      const llh = scenePositionToLonLat(originScene, ecefToScene)
      if (!llh) return null

      let meridian = fallbackGeo?.centralMeridianDeg ?? this.manualGeo.centralMeridianDeg
      if (!isFiniteNumber(meridian)) {
        meridian = Math.round(llh.longitude / 3) * 3
      }

      const { easting, northing } = gaussKrugerForward(
        llh.longitude,
        llh.latitude,
        Number(meridian),
      )
      const resolved = {
        centralMeridianDeg: Number(meridian),
        offsetX: easting,
        offsetY: northing,
        offsetZ: llh.height,
        headingDeg: Number(fallbackGeo?.headingDeg ?? 0),
      }

      const derived = this._headingFromModel(model, ecefToScene, resolved)
      if (derived != null) resolved.headingDeg = derived
      return resolved
    },

    _syncManualFromGeo(geo) {
      if (!geo) {
        this.manualGeo = emptyManualGeo()
        return
      }
      this.manualGeo = {
        centralMeridianDeg: geo.centralMeridianDeg ?? null,
        offsetX: geo.offsetX ?? null,
        offsetY: geo.offsetY ?? null,
        offsetZ: geo.offsetZ ?? null,
        headingDeg: geo.headingDeg ?? 0,
      }
    },

    _captureSnapshot() {
      this._snapshot = null
      const models = this._ctrl?.gltfModelLoader?.root?.children
      if (!models?.length) return
      this._snapshot = models.map((model) => ({
        model,
        position: model.position.clone(),
        quaternion: model.quaternion.clone(),
        scale: model.scale.clone(),
        geoOrigin: model.userData?.geoOrigin ? { ...model.userData.geoOrigin } : null,
        centerOffset: model.userData?._centerOffset?.clone?.() ?? null,
        usedFallbackEcef: !!model.userData?._usedFallbackEcef,
      }))
    },

    async _restoreSnapshot() {
      const snapshot = this._snapshot
      this._snapshot = null
      if (!snapshot?.length) return
      await Promise.resolve(this._applyPromise).catch(() => {})
      try {
        for (const item of snapshot) {
          const { model } = item
          if (!model) continue
          model.position.copy(item.position)
          model.quaternion.copy(item.quaternion)
          model.scale.copy(item.scale)
          if (item.geoOrigin) {
            model.userData.geoOrigin = { ...item.geoOrigin }
          } else if (model.userData) {
            delete model.userData.geoOrigin
          }
          if (model.userData) {
            if (item.centerOffset) {
              model.userData._centerOffset = item.centerOffset.clone()
            } else {
              delete model.userData._centerOffset
            }
            if (item.usedFallbackEcef) {
              model.userData._usedFallbackEcef = true
            } else {
              delete model.userData._usedFallbackEcef
            }
          }
          model.updateMatrixWorld(true)
        }
      } catch (e) {
        console.warn('[CalibrationPanel] 还原模型位姿失败', e)
      }
    },
  },
}
</script>

<style lang="scss" scoped>
.calibration-panel {
  font-size: 12px;

  .panel-body {
    padding: 4px 0 0;
  }
}

/* ── 配准对象 / 作用范围 / 参数来源 ── */
.cal-target-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.cal-target-label {
  flex-shrink: 0;
  font-size: 11px;
  color: #606266;
}

.cal-target-select {
  flex: 1;
  min-width: 0;
}

.cal-option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.cal-option-id {
  font-size: 10px;
  color: #a8abb2;
}

.cal-state-tag {
  flex-shrink: 0;
  font-size: 11px;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  border: 1px solid transparent;

  &.is-inherit {
    color: #909399;
    background: #f4f4f5;
    border-color: #e9e9eb;
  }

  &.is-delta {
    color: #e6a23c;
    background: #fdf6ec;
    border-color: #f5dab1;
  }

  &.is-absolute {
    color: #f56c6c;
    background: #fef0f0;
    border-color: #fbc4c4;
  }
}

.cal-empty {
  padding: 2px 0 8px;
  font-size: 11px;
  color: #909399;
}

.cal-mode-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.cal-mode-label {
  flex-shrink: 0;
  width: 56px;
  font-size: 11px;
  color: #606266;
}

.cal-segment {
  display: inline-flex;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  overflow: hidden;
}

.cal-seg-btn {
  padding: 4px 10px;
  border: none;
  background: #fff;
  color: #606266;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s ease;

  & + .cal-seg-btn {
    border-left: 1px solid #dcdfe6;
  }

  &:hover:not(:disabled) {
    color: #409eff;
  }

  &.active {
    background: #ecf5ff;
    color: #409eff;
    font-weight: 500;
  }

  &:disabled {
    color: #c0c4cc;
    cursor: not-allowed;
  }
}

.cal-mode-tip {
  font-size: 10px;
  color: #909399;
}

.cal-delta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  margin: 2px 0 6px;
  padding: 5px 8px;
  font-size: 11px;
  background: #f8f9fb;
  border: 1px dashed #e4e7ed;
  border-radius: 4px;
}

.cal-delta-label {
  color: #909399;
}

.cal-delta-item {
  color: #606266;
  font-family: Consolas, Monaco, monospace;
}

.cal-form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 8px;
}

.cal-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
  margin-bottom: 4px;
}

.cal-hint {
  font-size: 11px;
  color: #e6a23c;
  margin-bottom: 6px;
}

.cal-warning {
  font-size: 11px;
  line-height: 1.5;
  color: #f56c6c;
  background: #fef0f0;
  border-radius: 4px;
  padding: 6px 8px;
  margin-bottom: 6px;
}

.cal-unit {
  margin-left: 4px;
  font-size: 12px;
  color: #909399;
}

/* ── D-pad 偏移微调控制器 ── */
.cal-dpad-card {
  display: flex;
  align-items: stretch;
  gap: 12px;
  padding: 12px 14px;
  margin: 4px 0 10px;
  background: linear-gradient(135deg, #f8f9fb 0%, #f0f2f6 100%);
  border: 1px solid #e8eaef;
  border-radius: 10px;
  justify-content: center;
}

.cal-dpad-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.cal-dpad-label {
  font-size: 11px;
  font-weight: 400;
  color: #909399;
  letter-spacing: 1px;
  text-transform: uppercase;
}

.cal-dpad-divider {
  width: 1px;
  align-self: stretch;
  margin: 12px 0;
  background: #dde0e6;
}

.cal-dpad-ring {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 112px;
  height: 112px;
  border-radius: 50%;
  border: 1px solid #dcdfe6;
}

.cal-dpad {
  display: grid;
  grid-template-columns: repeat(3, 28px);
  grid-template-rows: repeat(3, 28px);
  gap: 2px;
}

.cal-dpad-center {
  grid-column: 2;
  grid-row: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: #e4e7ed;
  color: #c0c4cc;
  font-size: 13px;
  font-weight: 300;
  user-select: none;
}

.cal-dpad-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #dcdfe6;
  background: #fff;
  color: #606266;
  cursor: pointer;
  transition: all 0.18s ease;
  user-select: none;

  span {
    display: block;
    width: 0;
    height: 0;
    border-style: solid;
  }

  &:hover {
    background: #ecf5ff;
    border-color: #b3d8ff;
    box-shadow: 0 2px 6px rgba(64, 158, 255, 0.18);
  }

  &:active {
    background: #d9ecff;
    border-color: #79bbff;
    transform: scale(0.9);
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.08);
  }
}

.cal-dpad-n {
  grid-column: 2;
  grid-row: 1;
  border-radius: 10px 10px 2px 2px;

  span {
    border-width: 0 5px 7px 5px;
    border-color: transparent transparent #606266 transparent;
  }

  &:hover span { border-color: transparent transparent #409eff transparent; }
}

.cal-dpad-w {
  grid-column: 1;
  grid-row: 2;
  border-radius: 10px 2px 2px 10px;

  span {
    border-width: 5px 7px 5px 0;
    border-color: transparent #606266 transparent transparent;
  }

  &:hover span { border-color: transparent #409eff transparent transparent; }
}

.cal-dpad-e {
  grid-column: 3;
  grid-row: 2;
  border-radius: 2px 10px 10px 2px;

  span {
    border-width: 5px 0 5px 7px;
    border-color: transparent transparent transparent #606266;
  }

  &:hover span { border-color: transparent transparent transparent #409eff; }
}

.cal-dpad-s {
  grid-column: 2;
  grid-row: 3;
  border-radius: 2px 2px 10px 10px;

  span {
    border-width: 7px 5px 0 5px;
    border-color: #606266 transparent transparent transparent;
  }

  &:hover span { border-color: #409eff transparent transparent transparent; }
}

.cal-dpad-z {
  display: flex;
  flex-direction: column;
  gap: 8px;
  justify-content: center;
  flex: 1;
}

.cal-dpad-zbtn {
  width: 34px;
  height: 30px;
  border-radius: 6px;
}

.cal-dpad-up span {
  border-width: 0 5px 7px 5px;
  border-color: transparent transparent #606266 transparent;
}

.cal-dpad-up:hover span {
  border-color: transparent transparent #409eff transparent;
}

.cal-dpad-down span {
  border-width: 7px 5px 0 5px;
  border-color: #606266 transparent transparent transparent;
}

.cal-dpad-down:hover span {
  border-color: #409eff transparent transparent transparent;
}

:deep(.el-form-item) {
  margin-bottom: 4px;
}

:deep(.el-form-item__label) {
  font-size: 11px;
}

:deep(.el-input-number) {
  width: 130px;
}
</style>
