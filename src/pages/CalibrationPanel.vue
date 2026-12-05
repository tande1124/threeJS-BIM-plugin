<!-- BIM 位置配准面板（嵌入 EnvConfigPanel「地图配准」tab 使用：参数输入 / 拖拽 / 微调） -->
<template>
  <div  class="calibration-panel">
    <div class="panel-body">
      <el-form :model="manualGeo" label-width="80px" size="small" @submit.prevent>
        <div class="cal-form-grid">
          <el-form-item label="中央经线">
            <el-input-number v-model="manualGeo.centralMeridianDeg" :step="1" :precision="0"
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
        <div class="cal-actions" style="justify-content: flex-end;">
          <el-button type="primary" size="small" plain @click="applyManualGeo">应用</el-button>
        </div>
        <el-form-item label="控制柄">
          <el-checkbox :model-value="dragging" @change="toggleDrag" />
        </el-form-item>
        <div v-if="dragging" class="cal-hint">
          提示：拖动箭头平移模型，拖动 Y 轴旋转环绕竖直轴转动模型；松开后偏移量与方向角自动同步。点击模型任意位置可移动控制柄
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
    }
  },
  created() {
    this._ctrl = null
    this._gizmoControls = null
    this._gizmoRotate = null
    this._gizmoProxy = null
    this._gizmoCtrl = null
    this._snapshot = null
    this._applyPromise = null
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
      this._applyPromise = null
      this.dragging = false
      this.currentGeoOrigin = null
      this.manualGeo = emptyManualGeo()

      try { this._disableDragMode() } catch (e) { /* ignore */ }
      if (this._gizmoCtrl && this._gizmoCtrl !== this._ctrl) {
        this._disposeGizmo()
      }

      this._captureSnapshot()
      const resolved = this._resolveInitialGeo(initialGeo)
      this.currentGeoOrigin = resolved ? { ...resolved } : null
      this.geoBasisAvailable = !!resolved
      this._syncManualFromGeo(this.currentGeoOrigin)
      this.visible = true
    },

    /** 强制关闭（父组件关闭参数面板时调用）：退出拖拽并还原模型位姿 */
    forceClose() {
      try { this._disableDragMode() } catch (e) { /* ignore */ }
      const wasDragging = this.dragging
      this.dragging = false
      if (wasDragging) this.$emit('dragging-changed', false)
      this._restoreSnapshot().catch(() => {})
    },

    /** 接受当前配准结果（父组件保存成功后调用）：退出拖拽并放弃快照还原 */
    accept() {
      try { this._disableDragMode() } catch (e) { /* ignore */ }
      const wasDragging = this.dragging
      this.dragging = false
      if (wasDragging) this.$emit('dragging-changed', false)
      this._snapshot = null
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
      const models = ctrl?.gltfModelLoader?.root?.children ?? []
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
      const base = this._reconcileGeoFromModel(currentHeadingDeg) || this.currentGeoOrigin

      // 参数与模型当前位置一致时跳过绝对定位
      const same = isFiniteGeo(base)
        && Math.abs(target.centralMeridianDeg - Number(base.centralMeridianDeg)) < 1e-9
        && Math.abs(target.offsetX - Number(base.offsetX)) < 0.01
        && Math.abs(target.offsetY - Number(base.offsetY)) < 0.01
        && Math.abs(target.offsetZ - Number(base.offsetZ)) < 0.01
        && Math.abs(headingDeg - (Number(base.headingDeg) || 0)) < 1e-3
      if (same) {
        this.currentGeoOrigin = target
        this._syncToParent()
        return
      }

      if (ctrl?.getEcefToSceneTransform?.()) {
        this.currentGeoOrigin = target
        this._applyToViewer(target)
      } else {
        if (isFiniteGeo(base)) {
          const delta = new THREE.Vector3(
            target.offsetX - Number(base.offsetX),
            target.offsetZ - Number(base.offsetZ),
            -(target.offsetY - Number(base.offsetY)),
          )
          for (const model of models) model.position.add(delta)
        }
        this.currentGeoOrigin = target
        for (const model of models) model.userData.geoOrigin = { ...target }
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
      const reconciled = this._reconcileGeoFromModel(headingDeg)
      if (reconciled) {
        this.currentGeoOrigin = reconciled
        this._syncManualFromGeo(reconciled)
        const models = this._ctrl?.gltfModelLoader?.root?.children ?? []
        for (const model of models) {
          model.userData.geoOrigin = { ...reconciled }
        }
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

      const box = new THREE.Box3().setFromObject(modelRoot)
      if (!box.isEmpty()) {
        this._gizmoProxy.position.copy(box.getCenter(new THREE.Vector3()))
      }

      const geo = this._readModelGeoOrigin(this.currentGeoOrigin || this.manualGeo)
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
        let startGeo = this._readModelGeoOrigin(this.currentGeoOrigin || this.manualGeo)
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

        const models = Array.from(modelRoot.children)
        const ecefToScene = ctrl.getEcefToSceneTransform?.()

        const derivedHeading = hasGeo && ecefToScene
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
          && !models[0]?.userData?._usedFallbackEcef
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

          const reconciled = this._reconcileGeoFromModel(headingDeg)
          if (reconciled) {
            this.currentGeoOrigin = reconciled
            this._syncManualFromGeo(reconciled)
          } 

          for (const model of modelRoot.children) {
            model.userData.geoOrigin = { ...this.currentGeoOrigin }
          }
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

    _reconcileGeoFromModel(headingDeg) {
      const ctrl = this._ctrl
      const ecefToScene = ctrl?.getEcefToSceneTransform?.()
      if (!ecefToScene) return null
      if (!isFiniteGeo(this.currentGeoOrigin)) return null

      const model = ctrl.gltfModelLoader?.root?.children?.[0]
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
      const models = ctrl?.gltfModelLoader?.root?.children ?? []

      const delta = this._sceneDeltaFromGeoOffsets(ctrl, dx, dy, dz)
      for (const model of models) {
        model.position.add(delta)
      }
      if (this._gizmoProxy) {
        this._gizmoProxy.position.add(delta)
      }

      const reconciled = this._reconcileGeoFromModel(
        Number(this.currentGeoOrigin.headingDeg) || 0,
      )
      const nextGeo = reconciled || {
        ...this.currentGeoOrigin,
        offsetX: Number(this.currentGeoOrigin.offsetX) + dx,
        offsetY: Number(this.currentGeoOrigin.offsetY) + dy,
        offsetZ: Number(this.currentGeoOrigin.offsetZ) + dz,
      }
      this.currentGeoOrigin = nextGeo
      this._syncManualFromGeo(nextGeo)
      for (const model of models) {
        model.userData.geoOrigin = { ...nextGeo }
      }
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
      this.$emit('geo-change', {
        centralMeridianDeg: this.currentGeoOrigin.centralMeridianDeg,
        offsetX: this.currentGeoOrigin.offsetX,
        offsetY: this.currentGeoOrigin.offsetY,
        offsetZ: this.currentGeoOrigin.offsetZ,
        headingDeg: this.currentGeoOrigin.headingDeg ?? 0,
      })
    },

    _applyToViewer(geo) {
      const result = bimControls.setGltfGeoOrigin?.({ ...geo })
      this._applyPromise = Promise.resolve(result)
        .catch((err) => {
          console.error('[CalibrationPanel] 应用配准参数失败', err)
        })
      return this._applyPromise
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

    _readModelGeoOrigin(fallbackGeo) {
      const ctrl = this._ctrl
      const model = ctrl?.gltfModelLoader?.root?.children?.[0]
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

.cal-form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 8px;
}

.cal-actions {
  display: flex;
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
