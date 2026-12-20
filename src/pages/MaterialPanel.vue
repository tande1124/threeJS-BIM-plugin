<!-- 材质编辑面板：按模型部件名称选择并应用材质库中的材质 -->
<template>
  <div v-if="visible" class="material-panel">
    <div class="panel-header">
      <span class="panel-title">材质编辑</span>
      <span class="part-name" :title="partLabel">{{ partLabel }}</span>
      <span v-if="currentMatKey" class="current-key">{{ currentMatKey }}</span>
      <el-button type="info" link size="small" :disabled="!activeNames.length" @click="resetMaterial">
        重置
      </el-button>
      <el-button type="info" link @click="$emit('close')">
        <el-icon><Close /></el-icon>
      </el-button>
    </div>

    <div class="panel-body">
      <div v-if="!libraryLoaded" class="panel-tip">材质库未加载</div>

      <template v-else>
        <div v-for="cat in categories" :key="cat.key" class="mat-category">
          <div class="category-title">{{ cat.label }}</div>
          <div class="mat-grid">
            <div
              v-for="item in cat.items"
              :key="item.id"
              class="mat-swatch"
              :class="{ active: item.id === currentMatKey }"
              :title="`${item.name}（${item.id}）`"
              @click="applyMaterial(item.id)"
            >
              <div
                class="swatch-color"
                :class="`swatch-${cat.key}`"
                :style="swatchStyle(item)"
              ></div>
              <div class="swatch-label">{{ item.name }}</div>
              <div class="swatch-id">{{ item.id }}</div>
            </div>
          </div>
          <!-- 纯色分类：自定义颜色 + 独立透明度 -->
          <div v-if="cat.key === 'solid'" class="mat-custom-row">
            <el-color-picker v-model="customColor" size="small" :teleported="false" @change="applyCustomColor" />
            <span class="custom-label">自定义</span>
            <el-slider v-model="customOpacity" style="flex: 1; margin: 0 8px;" :min="0" :max="100" :step="1" @change="applyCustomColor" />
            <span class="custom-value">{{ customOpacity }}%</span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<script>
import { defineComponent } from 'vue'
import { Close } from '@element-plus/icons-vue'
import { bimControls } from '../exports/bimControls'
import { isHexColor } from '../core/loaders/MaterialConfigurator'

/** 分类展示标签（配置只存数据，标签固定在组件内） */
const CATEGORY_LABELS = {
  solid: '纯色',
  tex: '贴图',
  metal: '金属',
  trans: '半透明',
  glass: '玻璃',
  wireframe: '线框',
  other: '其它',
}

/** 材质资源默认根路径，与 MaterialConfigurator 保持一致 */
const DEFAULT_LIBRARY_BASE = './cdn/assets'

/** 材质库固定地址（宿主按此路径部署） */
const LIBRARY_URL = `${DEFAULT_LIBRARY_BASE}/material-library.json`

/** 统一成 6 位小写色值，供色板与 matKey 拼接 */
function normalizeColor6(value) {
  const color = String(value || '').trim().toLowerCase()
  if (/^#[0-9a-f]{3}$/.test(color)) {
    return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`
  }
  if (/^#[0-9a-f]{6}$/.test(color)) return color
  if (/^#[0-9a-f]{8}$/.test(color)) return color.slice(0, 7)
  return '#cccccc'
}

/** 模块级缓存，避免面板反复打开时重复请求 */
let libraryPromise = null
function fetchMaterialLibrary() {
  if (!libraryPromise) {
    libraryPromise = fetch(LIBRARY_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json()
      })
      .catch((error) => {
        console.warn('[MaterialPanel] 材质库加载失败', LIBRARY_URL, error)
        libraryPromise = null
        return null
      })
  }
  return libraryPromise
}

export default defineComponent({
  name: 'MaterialPanel',
  components: { Close },
  props: {
    /** 面板显隐 */
    visible: { type: Boolean, default: false },
    /** 外部选中的部件名称列表（模型树点击传入） */
    partNames: { type: Array, default: () => [] },
    /** 当前选中节点名称（用于展示） */
    selectedName: { type: String, default: '' },
    /** 当前模型 ID / 名称，用于 material-save 事件记录 */
    modelId: { type: String, default: '' },
    modelName: { type: String, default: '' },
    /** 目标 viewer，多实例时必须指定 */
    viewerId: { type: String, default: undefined },
  },
  emits: ['close', 'material-save'],
  data() {
    return {
      currentMatKey: '',
      customColor: '#cccccc',
      customOpacity: 100,
      categories: [],
      libraryLoaded: false,
      materialState: {}, // meshName → matKey
    }
  },
  computed: {
    /** 实际编辑目标：外部（模型树）选中的部件 */
    activeNames() {
      return this.partNames.filter(Boolean)
    },
    partLabel() {
      const names = this.activeNames
      if (!names.length) return '未选择部件'
      if (names.length === 1) return names[0]
      return `${names[0]} 等 ${names.length} 个部件`
    },
  },
  watch: {
    visible(val) {
      if (val) this.onOpen()
    },
    partNames() {
      // 切换模型树节点时同步当前材质
      this.$nextTick(() => this.syncCurrentMatKey())
    },
  },
  methods: {
    async onOpen() {
      await this.loadLibrary()
      this.syncCurrentMatKey()
    },
    async loadLibrary() {
      const lib = await fetchMaterialLibrary()
      this.libraryLoaded = !!lib
      this.buildCategories(lib)
    },
    buildCategories(lib) {
      if (!lib) {
        this.categories = []
        return
      }
      const source = lib.categories && typeof lib.categories === 'object' ? lib.categories : lib
      this.categories = Object.keys(CATEGORY_LABELS)
        .filter((key) => Array.isArray(source[key]) && source[key].length)
        .map((key) => ({ key, label: CATEGORY_LABELS[key], items: source[key] }))
    },
    /** 解析纹理预览地址（与 MaterialConfigurator 的路径规则一致） */
    resolveTextureUrl(url) {
      if (!url) return ''
      if (/^(?:[a-z][a-z0-9+.-]*:|\/|\.\.?\/)/i.test(url)) return url
      return `${DEFAULT_LIBRARY_BASE}/${url.replace(/^\/+/, '')}`
    },
    swatchStyle(item) {
      const texture = this.resolveTextureUrl(item.textureDataURL)
      if (texture) {
        return {
          backgroundColor: item.color || '#cccccc',
          backgroundImage: `url("${texture}")`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
        }
      }
      return { '--mat-color': item.color || '#cccccc' }
    },
    /** 读取目标部件当前的材质 ID，用于高亮当前选项 */
    syncCurrentMatKey() {
      const name = this.activeNames[0]
      if (!name) {
        this.currentMatKey = ''
        return
      }
      const info = bimControls.findPartByName(name, this.viewerId)
      const object = info?.object
      let matKey = ''
      object?.traverse?.((obj) => {
        if (!matKey && obj.isMesh && obj.userData?._matKey) matKey = obj.userData._matKey
      })
      const resolved = matKey || this.materialState[name] || ''
      this.currentMatKey = resolved
      // 当前是自定义色值时，同步回色板（8 位色值同时还原透明度）
      if (isHexColor(resolved)) {
        this.customColor = normalizeColor6(resolved)
        this.customOpacity = resolved.length === 9
          ? Math.round((parseInt(resolved.slice(7, 9), 16) / 255) * 100)
          : 100
      }
    },
    /** 应用自定义颜色与独立透明度（8 位色值显式覆盖整体透明度） */
    applyCustomColor() {
      const percent = Math.min(100, Math.max(0, Number(this.customOpacity) || 0))
      const alpha = Math.round((percent / 100) * 255)
      const matKey = `${normalizeColor6(this.customColor)}${alpha.toString(16).padStart(2, '0')}`
      this.applyMaterial(matKey)
    },
    async applyMaterial(matKey) {
      const names = this.activeNames
      if (!names.length) {
        this.$message.warning('请先在模型树中选择模型部件')
        return
      }
      // 自定义色值不依赖材质库
      if (!isHexColor(matKey) && !this.libraryLoaded) {
        this.$message.error('材质库未加载，无法应用材质')
        return
      }

      bimControls.clearHighlight?.()
      let ok = true
      for (const name of names) {
        if (bimControls.setPartMaterial(name, matKey, this.viewerId)) {
          this.materialState[name] = matKey
        } else {
          ok = false
        }
      }

      if (ok) {
        this.currentMatKey = matKey
        this.saveCurrentMaterial()
        this.$message.success('已应用材质')
      } else {
        this.$message.warning('部分部件应用失败，请检查部件名称是否正确')
      }
    },
    resetMaterial() {
      const names = this.activeNames
      if (!names.length) return

      bimControls.clearHighlight?.()
      let ok = true
      for (const name of names) {
        if (bimControls.setPartMaterial(name, '', this.viewerId)) {
          delete this.materialState[name]
        } else {
          ok = false
        }
      }

      if (ok) {
        this.currentMatKey = ''
        this.saveCurrentMaterial()
        this.$message.success('材质已重置')
      } else {
        this.$message.warning('重置失败，请检查部件名称是否正确')
      }
    },
    /** 输出材质状态，供宿主持久化 */
    saveCurrentMaterial() {
      const stateArray = Object.entries(this.materialState)
        .filter(([, matKey]) => matKey)
        .map(([meshName, matKey]) => ({
          modelId: this.modelId,
          modelName: this.modelName,
          meshName,
          matKey,
        }))
      this.$emit('material-save', stateArray)
    },
  },
})
</script>

<style lang="scss" scoped>
.material-panel {
  position: absolute;
  top: 65px;
  right: 20px;
  z-index: 101;
  display: flex;
  flex-direction: column;
  width: 340px;
  max-height: calc(100% - 110px);
  background: #fff;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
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
      font-weight: 500;
      color: #303133;
      flex-shrink: 0;
    }

    .part-name {
      flex: 1;
      min-width: 0;
      padding: 2px 8px;
      color: #409eff;
      background: #ecf5ff;
      border-radius: 10px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .current-key {
      flex-shrink: 0;
      color: #909399;
      font-size: 11px;
    }
  }

  .panel-body {
    flex: 1;
    overflow-y: auto;
    padding: 8px 10px;
  }

  .panel-tip {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 24px 0;
    color: #909399;
  }
}

.mat-category {
  margin-bottom: 12px;

  &:last-child {
    margin-bottom: 0;
  }

  .category-title {
    padding: 4px 0;
    margin-bottom: 6px;
    color: #303133;
    font-size: 13px;
    font-weight: 600;
    border-bottom: 1px solid #ebeef5;
  }
}

.mat-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}

.mat-custom-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  padding: 4px 6px;
  border: 1px dashed #dcdfe6;
  border-radius: 4px;

  .custom-label {
    flex-shrink: 0;
    color: #606266;
    font-size: 11px;
  }

  .custom-value {
    flex-shrink: 0;
    width: 32px;
    color: #909399;
    font-size: 11px;
    text-align: right;
  }
}

.mat-swatch {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 4px;
  border: 1px solid #e8e8e8;
  border-radius: 4px;
  cursor: pointer;
  transition: border-color 0.2s, box-shadow 0.2s;

  &:hover {
    border-color: #b3d8ff;
    box-shadow: 0 1px 4px rgba(64, 158, 255, 0.15);
  }

  &.active {
    border-color: #409eff;
    box-shadow: 0 0 0 2px rgba(64, 158, 255, 0.25);
  }

  .swatch-color {
    position: relative;
    width: 40px;
    height: 40px;
    overflow: hidden;
    border: 1px solid #dcdfe6;
    border-radius: 3px;
    background-color: var(--mat-color, transparent);
    background-repeat: no-repeat;
  }

  // 半透明：棋盘格
  .swatch-trans {
    background: var(--mat-color, #ccc);

    &::before {
      content: '';
      position: absolute;
      inset: 0;
      background-image:
        linear-gradient(45deg, rgba(255, 255, 255, 0.35) 25%, transparent 25%, transparent 75%, rgba(255, 255, 255, 0.35) 75%),
        linear-gradient(45deg, rgba(255, 255, 255, 0.35) 25%, transparent 25%, transparent 75%, rgba(255, 255, 255, 0.35) 75%);
      background-size: 10px 10px;
      background-position: 0 0, 5px 5px;
    }
  }

  // 玻璃：光泽渐变 + 高光
  .swatch-glass {
    background: var(--mat-color, #ccc);

    &::before {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(135deg,
        rgba(255, 255, 255, 0.7) 0%,
        rgba(255, 255, 255, 0.2) 40%,
        transparent 60%,
        rgba(0, 0, 0, 0.05) 100%);
    }

    &::after {
      content: '';
      position: absolute;
      top: 3px;
      left: 3px;
      width: 10px;
      height: 6px;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.8);
      filter: blur(2px);
    }
  }

  // 金属：斜向高光
  .swatch-metal {
    background-color: var(--mat-color, #ccc);

    &::before {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(135deg,
        rgba(255, 255, 255, 0) 0%,
        rgba(255, 255, 255, 0) 35%,
        rgba(255, 255, 255, 0.45) 48%,
        rgba(255, 255, 255, 0.55) 52%,
        rgba(255, 255, 255, 0) 65%,
        rgba(255, 255, 255, 0) 100%);
    }
  }

  // 线框 / 其它线框：网格线
  .swatch-wireframe,
  .swatch-other {
    background: #1a1a2e;

    &::before {
      content: '';
      position: absolute;
      inset: 0;
      background-image:
        linear-gradient(var(--mat-color, #0ff) 1px, transparent 1px),
        linear-gradient(90deg, var(--mat-color, #0ff) 1px, transparent 1px);
      background-size: 8px 8px;
      opacity: 0.8;
    }
  }

  .swatch-label {
    max-width: 100%;
    margin-top: 3px;
    overflow: hidden;
    color: #606266;
    font-size: 11px;
    line-height: 1.2;
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .swatch-id {
    color: #c0c4cc;
    font-size: 10px;
  }
}
</style>
