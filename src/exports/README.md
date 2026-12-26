# InsBimPlusViewer 外部 API 文档

在 InsBimPlusViewer 组件外部操作 3D 场景的工具类，通过 NPM 包引入即可使用。

## 引入方式

```js
import { bimControls } from '@ins/vam2-plugin-bim'
```

> 需在 `<InsBimPlusViewer>` 组件的 `@ready` 事件触发后才能调用，此时查看器实例已注册。

## 多实例支持

支持同一页面多个 `<InsBimPlusViewer>` 实例。所有方法**最后一个参数**为 `viewerId`（可选）：

- **单实例**：省略 `viewerId`，自动操作第一个注册的实例
- **多实例**：传入目标 viewer 的 `viewerId`，精确操作指定实例

```js
// 单实例用法
bimControls.highlightPart('Wall_001')

// 多实例用法
bimControls.highlightPart('Wall_001', 'ins-bim-viewer-twin')
```

```html
<InsBimPlusViewer ref="viewerA" />
<InsBimPlusViewer ref="viewerB" :viewerId="'ins-bim-viewer-twin'" />
```

---

## 组件事件

`<InsBimPlusViewer>` 组件通过 Vue 事件向外通知状态变化：

| 事件 | payload | 触发时机 |
|------|---------|----------|
| `ready` | `BimViewerController` | 场景初始化完成（DOM 挂载 + 渲染循环启动），可查看器实例 |
| `gltf-pick` | `Object \| null` | 点击 GLB 模型部件时触发；点击空白处 payload 为 `null` |
| `label-click` | `Object` | 点击标签时触发（3D 标签或文本标签），含 `{ id, name, ... }` |
| `label-dblclick` | `Object` | 双击标签时触发（3D 标签或文本标签），payload 与 `label-click` 一致 |
| `model-loaded` | `{ id, url }` | 单个 GLB 模型加载完成 |
| `error` | `{ type, error, id?, url? }` | 加载失败时触发，`type` 为 `'tileset'` 或 `'gltf'` |

**gltf-pick 的 info 字段：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `object` | `THREE.Object3D` | 被点击的网格对象 |
| `name` | `string` | 网格名称 |
| `path` | `string` | 层级路径（如 `Root/Building/Wall_001`） |
| `worldPosition` | `THREE.Vector3` | 点击点世界坐标 |
| `localPosition` | `THREE.Vector3` | 点击点局部坐标 |
| `screenPosition` | `{x, y}` | 点击点屏幕坐标（像素） |
| `model` | `THREE.Group` | 所属模型根节点 |

```vue
<InsBimPlusViewer
    @ready="onReady"
    @gltf-pick="onPick"
    @label-click="onLabelClick"
    @label-dblclick="onLabelDblClick"
    @model-loaded="onModelLoaded"
    @error="onError"
/>
```

```js
methods: {
    onReady(controller) {
        // controller 为底层 BimViewerController 实例
        // 也可直接使用 bimControls 操作
    },
    onPick(info) {
        if (!info) return // 点击了空白处
        console.log(`点击了部件: ${info.name} (${info.path})`)
        console.log('世界坐标:', info.worldPosition)
    },
    onLabelClick(info) {
        console.log(`点击了标签: ${info.name} (ID: ${info.id})`)
    },
    onLabelDblClick(info) {
        console.log(`双击了标签: ${info.name} (ID: ${info.id})`)
    },
    onModelLoaded({ id, url }) {
        console.log(`模型加载完成: ${id}`)
    },
    onError({ type, error, id, url }) {
        console.warn(`${type} 加载失败:`, error)
    },
}
```

---

## 数据加载

### `loadTilesets(sources, viewerId?)`

加载 3D Tiles 地形数据。

| 参数 | 类型 | 说明 |
|------|------|------|
| `sources` | `Array<{id, url, name?, visible?}>` | 地形数据源列表 |

**sources 字段说明：**

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `id` | `string` | — | 数据源唯一标识 |
| `url` | `string` | — | tileset.json 地址 |
| `name` | `string` | `id` | 显示名称 |
| `visible` | `boolean` | `true` | 加载后是否可见（`null`/`undefined` 视为 `true`） |

```js
bimControls.loadTilesets([
    { id: 'rm-tileset', name: 'RM地形', url: 'http://server/data/3dtiles/rm/tileset.json' },
    { id: 'bg-tileset', name: '背景地形', url: 'http://server/data/3dtiles/bg/tileset.json', visible: false },
])
```

---

### `loadGltfModels(sources, geoOrigin?, viewerId?, callbacks?)`

依次加载 GLTF/GLB 模型。若之前调用过 `applyMaterialConfig`，会自动将材质配置应用到新加载的模型；配置中引用材质库 ID 时会先确保材质库加载完成（纯 `#rrggbb` 色值配置不会触发材质库请求）。

| 参数 | 类型 | 说明 |
|------|------|------|
| `sources` | `Array<{id, url, name?, visible?}>` | 模型数据源列表 |
| `geoOrigin` | `Object` | 可选，地理配准原点（对应 `sceneConfig.geoOrigin`），不传则不做地理配准 |
| `viewerId` | `string` | 可选，多实例时指定查看器 |
| `callbacks` | `{ onModelLoaded?, onError? }` | 可选，单个模型加载成功/失败回调 |

**sources 字段说明：**

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `id` | `string` | — | 数据源唯一标识 |
| `url` | `string` | — | GLB/GLTF 文件地址 |
| `name` | `string` | — | 显示名称（用于模型树和路径展示） |
| `visible` | `boolean` | `true` | 加载后是否可见（`null`/`undefined` 视为 `true`） |

**geoOrigin 字段说明：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `centralMeridianDeg` | `number` | 高斯-克吕格中央子午线经度（度） |
| `offsetX` | `number` | 模型原点投影东坐标（米） |
| `offsetY` | `number` | 模型原点投影北坐标（米） |
| `offsetZ` | `number` | 模型原点高程（米），默认 `0` |

```js
// 不传 geoOrigin（无地理配准）
bimControls.loadGltfModels([
    { id: 'rm-glb', name: 'RM模型', url: 'http://server/data/gltf/rm/RM_.glb' },
    { id: 'rm-model', name: '隧道模型', url: 'http://server/data/gltf/rm/model.glb', visible: false },
])

// 传入 geoOrigin（加载时即完成地理配准）
bimControls.loadGltfModels(
    [{ id: 'rm-glb', name: 'RM模型', url: 'http://server/data/gltf/rm/RM_.glb' }],
    { centralMeridianDeg: 99, offsetX: 436200, offsetY: 3282400, offsetZ: 2000 }
)
```

---

### `renderLabels(config, viewerId?)`

加载并渲染 3D 标签，完成后自动飞行到标签位置。

配置分三层：`type`（图层组 ID）、`opts`（组级共享视觉参数）、`list`（逐标签数据）。
一个 `type` 就是一组同类标签：图标模板、贴图、动画等全部共享。
同组干净条目（不带 `opts`/`model`）数量 ≥ 50 时自动走 InstancedMesh 实例化渲染，
draw call 与标签数量无关；小批量或带逐条目配置的条目走实体路径，保留全部配置能力。

| 参数 | 类型 | 说明 |
|------|------|------|
| `config.type` | `string` | 图层组 ID（实例化桶键，`setLabelVisible` 的控制键） |
| `config.opts` | `Object` | 组级共享视觉参数，见下表 |
| `config.list` | `Array` | 标签列表，见下表 |

**list 项字段说明：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `number \| string` | 是 | 标签唯一 ID |
| `name` | `string` | 是 | 标签名称（显示在名称牌上） |
| `x` | `number` | 否 | 场景 X 坐标（米）。`x/y/z` 同时为数字时优先使用，跳过经纬度换算 |
| `y` | `number` | 否 | 场景 Y 坐标（米） |
| `z` | `number` | 否 | 场景 Z 坐标（米） |
| `longitude` | `number` | 否* | 经度（未提供 `x/y/z` 时必填） |
| `latitude` | `number` | 否* | 纬度（未提供 `x/y/z` 时必填） |
| `altitude` | `number` | 否 | 高程（米），默认 0 |
| `status` | `string` | 否 | 标签状态：`'online'`（默认）/ `'offline'`（图标置灰）。运行时可用 `setLabelStatus` 切换 |
| `image` | `string` | 否 | 逐条目贴图 ID 或路径，**仅当组级 `texture`/`image` 均为空时生效**。同图条目自动归入同一实例桶，实例化收益保留 |
| `model` | `string` | 否 | 逃生舱：该条目用不同图标模型（走实体路径） |
| `opts` | `Object` | 否 | 逃生舱：该条目覆盖组级配置（走实体路径） |

> 定位优先级：条目同时提供 `x/y/z` 与经纬度时，以 `x/y/z` 场景坐标为准（不再做 ECEF → 场景换算）；
> 只提供部分轴或未提供 `x/y/z` 时，回退到 `longitude/latitude/altitude` 换算。

**opts 字段说明（组级共享，按重要程度排列）：**

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `model` | `string` | `''`（即 `L06`） | 图标模型 ID（如 `L05`）或文件路径。见 `label-assets.js` |
| `texture` | `string` | `''` | 贴图 ID（如 `T0538`）或文件路径。见 `label-assets.js` |
| `image` | `string` | `''` | `texture` 的别名，`texture` 为空时生效 |
| `ringColor` | `string` | `'#fff'` | 圆环/涟漪/名称牌主题色，CSS 颜色值 |
| `scale` | `number` | `200` | 整体缩放 |
| `labelHeight` | `number` | `0.2` | 图标离地高度 |
| `emissiveBoost` | `number` | `0.5` | 自发光增亮强度，不改变图标颜色仅提升亮度（0=关闭，建议 0.2~0.5） |
| `showName` | `boolean` | `true` | 是否显示名称牌 |
| `nameTagStyle` | `string` | `'stacked'` | 名称牌样式：`bubble` / `glow` / `plaque` / `stacked` |
| `nameTagHeight` | `number` | `1.5` | 名称牌偏移距离 |
| `nameTagScale` | `number` | `1` | 名称牌大小 |
| `nameTagOrientation` | `string` | `'vertical'` | 名称牌方向：`vertical` / `horizontal` |
| `nameTagRot` | `number` | `0` | 名称牌旋转角度（度） |
| `nameTagFontSize` | `number` | `44` | 名称牌字号（px） |
| `nameTagPadding` | `number[]` | `[15, 26]` | 内边距 `[上下, 左右]`（px），也兼容单个数字（四边相同） |
| `nameTagBgColor` | `string \| string[]` | 按样式内置 | 背景色：字符串=纯色，`[顶色, 底色]`=纵向渐变。内置值：`glow` 深蓝黑、`plaque` 深色渐变、`bubble` 半透明深蓝 |
| `nameTagBorderColor` | `string` | 同 `ringColor` | 边框颜色（`plaque` 同时作用于金属边框） |
| `nameTagBorderWidth` | `number` | `glow` 2.5 / `plaque` 3 / `bubble` 0 | 边框宽度，显式传 `0` 表示无边框 |
| `nameTagTextColor` | `string` | `glow` 取 `ringColor`，其余 `#ffffff` | 文字颜色（`stacked` 同时作用于字面颜色，侧壁取 `nameTagBorderColor`） |
| `animEnabled` | `boolean` | `false` | 动画开关 |
| `animationType` | `string` | `'bounce'` | 动画类型：`bounce` / `rotate` / `both` / `none` |
| `rippleEnabled` | `boolean` | `true` | 底部涟漪开关 |
| `rotation` | `number` | `0` | 整体 Y 轴旋转角度（度） |

```js
bimControls.renderLabels({
    type: 'camera',
    // 组级共享：整组同款图标/贴图/动画（实例化的前提）
    opts: {
        model: 'L05',
        texture: 'T0513',
        ringColor: '#88ddff',
        animationType: 'both',
        animEnabled: true,
        scale: 200,
        labelHeight: 0.3,
        rippleEnabled: true,
        showName: true,
        nameTagStyle: 'glow',
        nameTagHeight: 1.3,
        nameTagScale: 1.5,
        rotation: 0,
    },
    // 逐标签：只有位置/名称/状态
    list: [
        { id: 1, name: '料仓场地', longitude: 98.348505, latitude: 29.633465, altitude: 2711.1 },
        { id: 2, name: '边坡', longitude: 98.345574, latitude: 29.650348, altitude: 2829.9,
          status: 'offline' },   // 离线置灰
        // 逃生舱：个别异类条目带自己的 opts/model，走实体路径
        { id: 3, name: '防爆球机', longitude: 98.351632, latitude: 29.618925, altitude: 2632.9,
          opts: { texture: 'T0514', scale: 300 } },
        // 直接用场景坐标定位（x/y/z 同时为数字时优先，忽略经纬度）
        { id: 4, name: '监控点', x: 1250.5, y: 86.2, z: -430.8 },
    ],
})
```

> 兼容性：旧的逐条目 `item.opts` / `item.model` 写法继续可用（整组走实体路径），
> 迁移到组级 `opts` 后大批量标签自动获得实例化加速。

### 模型资源表

| ID | Key | 名称 | 模型文件 |
|----|-----|------|----------|
| `L01` | `label_a` | 标签 A | `label_a.glb` |
| `L02` | `label_b` | 标签 B | `label_b.glb` |
| `L03` | `label_c` | 标签 C | `label_c.glb` |
| `L04` | `label_d` | 标签 D | `label_d.glb` |
| `L05` | `label_e` | 标签 E | `label_e.glb` |
| `L06` | `label_e2` | 标签 E2 | `label_e2.glb`（默认模型） |

### L05 / L06 贴图资源表

> L06（label_e2）复用 L05 的贴图资源。配置中使用 `texture: 'T05xx'` 即可。

| ID | 预览 | 名称 | 文件 | 分类 |
|----|------|------|------|------|
| `T0501` | <img src="../../public/cdn/assets/model/image/security_computer.jpg" width="48"> | 安防计算机 | `security_computer.jpg` | 设备/服务器 |
| `T0502` | <img src="../../public/cdn/assets/model/image/helmet_tag.jpg" width="48"> | 安全帽型定位标签 | `helmet_tag.jpg` | 定位/标签 |
| `T0503` | <img src="../../public/cdn/assets/model/image/veh_speed.jpg" width="48"> | 车辆测速一体机 | `veh_speed.jpg` | 车辆 |
| `T0504` | <img src="../../public/cdn/assets/model/image/gate_fence.jpg" width="48"> | 车辆道闸（栅栏型） | `gate_fence.jpg` | 道闸/门禁 |
| `T0505` | <img src="../../public/cdn/assets/model/image/gate_straight.jpg" width="48"> | 车辆道闸（直杆型） | `gate_straight.jpg` | 道闸/门禁 |
| `T0506` | <img src="../../public/cdn/assets/model/image/veh_mon.jpg" width="48"> | 车辆监控主体 | `veh_mon.jpg` | 车辆 |
| `T0507` | <img src="../../public/cdn/assets/model/image/veh_pos.jpg" width="48"> | 车载定位终端 | `veh_pos.jpg` | 定位/标签 |
| `T0508` | <img src="../../public/cdn/assets/model/image/settle_ring.jpg" width="48"> | 沉降环 | `settle_ring.jpg` | 工程/安全 |
| `T0509` | <img src="../../public/cdn/assets/model/image/road_warn.jpg" width="48"> | 道路预警机 | `road_warn.jpg` | 工程/安全 |
| `T0510` | <img src="../../public/cdn/assets/model/image/hang_tag.jpg" width="48"> | 吊牌型定位标签 | `hang_tag.jpg` | 定位/标签 |
| `T0511` | <img src="../../public/cdn/assets/model/image/loc_base.jpg" width="48"> | 定位基站 | `loc_base.jpg` | 定位/标签 |
| `T0512` | <img src="../../public/cdn/assets/model/image/ind_veh.jpg" width="48"> | 工业车辆 | `ind_veh.jpg` | 车辆 |
| `T0513` | <img src="../../public/cdn/assets/model/image/cam_bullet.jpg" width="48"> | 固定枪机 | `cam_bullet.jpg` | 摄像头 |
| `T0514` | <img src="../../public/cdn/assets/model/image/cam_expl_dome.jpg" width="48"> | 固定球型摄像头（防爆） | `cam_expl_dome.jpg` | 摄像头 |
| `T0515` | <img src="../../public/cdn/assets/model/image/cam_smart_dome.jpg" width="48"> | 固定智能球型摄像头 | `cam_smart_dome.jpg` | 摄像头 |
| `T0516` | <img src="../../public/cdn/assets/model/image/mgmt_staff.jpg" width="48"> | 管理人员 | `mgmt_staff.jpg` | 人员 |
| `T0517` | <img src="../../public/cdn/assets/model/image/led_screen.jpg" width="48"> | 户外LED大屏 | `led_screen.jpg` | 设备/服务器 |
| `T0518` | <img src="../../public/cdn/assets/model/image/env_mon.jpg" width="48"> | 环境监控 | `env_mon.jpg` | 监测/环境 |
| `T0519` | <img src="../../public/cdn/assets/model/image/concrete_veh.jpg" width="48"> | 混凝土车辆 | `concrete_veh.jpg` | 车辆 |
| `T0520` | <img src="../../public/cdn/assets/model/image/mon_point.jpg" width="48"> | 监测点 | `mon_point.jpg` | 监测/环境 |
| `T0521` | <img src="../../public/cdn/assets/model/image/control_host.jpg" width="48"> | 控制主机 | `control_host.jpg` | 设备/服务器 |
| `T0522` | <img src="../../public/cdn/assets/model/image/flow_meter.jpg" width="48"> | 流量计 | `flow_meter.jpg` | 监测/环境 |
| `T0523` | <img src="../../public/cdn/assets/model/image/ord_veh.jpg" width="48"> | 普通车辆 | `ord_veh.jpg` | 车辆 |
| `T0524` | <img src="../../public/cdn/assets/model/image/crane.jpg" width="48"> | 起重机 | `crane.jpg` | 工程/安全 |
| `T0525` | <img src="../../public/cdn/assets/model/image/weather_mon.jpg" width="48"> | 气象监测 | `weather_mon.jpg` | 监测/环境 |
| `T0526` | <img src="../../public/cdn/assets/model/image/tri_gate.jpg" width="48"> | 三辊闸 | `tri_gate.jpg` | 道闸/门禁 |
| `T0527` | <img src="../../public/cdn/assets/model/image/video_storage.jpg" width="48"> | 视频监控存储设备 | `video_storage.jpg` | 设备/服务器 |
| `T0528` | <img src="../../public/cdn/assets/model/image/video_server.jpg" width="48"> | 视频平台管理服务器 | `video_server.jpg` | 设备/服务器 |
| `T0529` | <img src="../../public/cdn/assets/model/image/comm_terminal.jpg" width="48"> | 收扩机（通讯终端） | `comm_terminal.jpg` | 设备/服务器 |
| `T0530` | <img src="../../public/cdn/assets/model/image/t_crane.jpg" width="48"> | 塔吊 | `t_crane.jpg` | 工程/安全 |
| `T0531` | <img src="../../public/cdn/assets/model/image/gen_veh.jpg" width="48"> | 通用车辆 | `gen_veh.jpg` | 车辆 |
| `T0532` | <img src="../../public/cdn/assets/model/image/soil_gauge.jpg" width="48"> | 土体位移计 | `soil_gauge.jpg` | 监测/环境 |
| `T0533` | <img src="../../public/cdn/assets/model/image/haz_chem.jpg" width="48"> | 危化品 | `haz_chem.jpg` | 工程/安全 |
| `T0534` | <img src="../../public/cdn/assets/model/image/wireless_bridge.jpg" width="48"> | 无线网桥 | `wireless_bridge.jpg` | 设备/服务器 |
| `T0535` | <img src="../../public/cdn/assets/model/image/pressure_vessel.jpg" width="48"> | 压力容器 | `pressure_vessel.jpg` | 工程/安全 |
| `T0536` | <img src="../../public/cdn/assets/model/image/dust_mon.jpg" width="48"> | 扬尘监测 | `dust_mon.jpg` | 监测/环境 |
| `T0537` | <img src="../../public/cdn/assets/model/image/flap_gate.jpg" width="48"> | 翼闸（左中右） | `flap_gate.jpg` | 道闸/门禁 |
| `T0538` | <img src="../../public/cdn/assets/model/image/cam_dome.jpg" width="48"> | 智能轻便型便携球机 | `cam_dome.jpg` | 摄像头 |
| `T0539` | <img src="../../public/cdn/assets/model/image/ai_server.jpg" width="48"> | 智能巡检AI服务器 | `ai_server.jpg` | 设备/服务器 |
| `T0540` | <img src="../../public/cdn/assets/model/image/sewage.jpg" width="48"> | 污水 | `sewage.jpg` | 监测/环境 |
| `T0541` | <img src="../../public/cdn/assets/model/image/dust_noise.jpg" width="48"> | 扬尘噪声 | `dust_noise.jpg` | 监测/环境 |

> 图片文件位于 `public/cdn/assets/model/image/` 目录下。

---

## 配置管理（整体替换）

### `applyEnvConfig(config, viewerId?)`

应用环境配置（天空/HDR/光照/曝光），覆盖当前所有环境参数。

| 参数 | 类型 | 说明 |
|------|------|------|
| `config` | `Object` | 配置对象 |

```js
import sceneConfig from './config/bim-scene-config.js'
bimControls.applyEnvConfig(sceneConfig.envConfig)
```

---

### `applyMaterialConfig(config, viewerId?)`

应用材质映射配置，并重新应用到所有已加载的 GLB 模型。后续调用 `loadGltfModels` 时也会自动应用此配置。

| 参数 | 类型 | 说明 |
|------|------|------|
| `config` | `Array` | 配置数组 |

```js
import materialConfig from './config/material-config.js'
bimControls.applyMaterialConfig(materialConfig)
```

> 条目除 `matKey` 外，也可用 `color` 字段直接指定自定义色值，两者等价；色值支持 `#rrggbbaa` 透明度：
>
> ```js
> [
>   { modelId: 'rm', meshName: 'Wall_001', matKey: '#ff0000' },
>   { modelId: 'rm', meshName: 'Wall_002', color: '#00ff00' },
> ]
> ```
>
> 6 位色值继承全局模型透明度；8 位色值（含 `#rrggbbff`）表示该部件显式指定透明度，不受全局透明度影响。
>
> 仅包含自定义色值时不会请求材质库文件。

---

### `applyCameraConfig(cfg, viewerId?)`

设置相机位置和观察目标。缺省项保持当前值。

| 参数 | 类型 | 说明 |
|------|------|------|
| `cfg` | `Object` | `{ position?: {x,y,z}, target?: {x,y,z} }` |

```js
bimControls.applyCameraConfig({
    position: { x: 100, y: 200, z: 300 },
    target: { x: 0, y: 0, z: 0 },
})
```

---

### `getCameraInfo(viewerId?)`

获取当前相机位置和观察目标，返回格式与 `biz-config.js` 的 `camera` 配置一致，可直接用于 `applyCameraConfig`。

| 参数 | 类型 | 说明 |
|------|------|------|
| **返回** | `Object \| null` | `{ position: {x,y,z}, target: {x,y,z} }` |

```js
const info = bimControls.getCameraInfo()
console.log(info)
// { position: { x: 0, y: 3000, z: 4000 }, target: { x: 0, y: 0, z: 0 } }

// 保存当前视角，稍后恢复
const savedView = bimControls.getCameraInfo()
// ... 操作后恢复
bimControls.applyCameraConfig(savedView)
```

---

### `resetCamera(cameraConfig?, duration?, viewerId?)`

回归视角。传入 cameraConfig 时平滑飞行到指定位置，否则优先读取 `biz-config.js` 配置，均无配置时自动聚焦到已加载场景的包围盒中心。

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `cameraConfig` | `Object` | — | 相机配置（可选） |
| `cameraConfig.position` | `{ x, y, z }` | — | 相机位置 |
| `cameraConfig.target` | `{ x, y, z }` | — | 观察目标点 |
| `duration` | `number` | `3000` | 飞行动画时长（毫秒） |

```js
// 回归初始视角（默认 3 秒平滑飞行）
bimControls.resetCamera()

// 飞行到指定位置
bimControls.resetCamera({
    position: { x: -4166, y: 2500, z: 5035 },
    target: { x: 0, y: 0, z: 0 },
})

// 自定义飞行时长
bimControls.resetCamera(null, 1000)
```

---

## 运行时细粒度调参

### `setEnvParam(key, value, viewerId?)`

修改单个环境参数并立即生效。`key` 支持点分路径。

| 参数 | 类型 | 说明 |
|------|------|------|
| `key` | `string` | 点分路径（如 `'envLight.exposure'`） |
| `value` | `any` | 参数值 |

**支持的 key：**

| key | 说明 | 取值范围 |
|-----|------|----------|
| `dirLight.intensity` | 主方向光强度 | 0~10 |
| `dirLight.yaw` | 主方向光水平角度 | 0~360 度 |
| `dirLight.pitch` | 主方向光俯仰角度 | 0~90 度 |
| `dirLight.color` | 主方向光颜色 | CSS 颜色值 |
| `dirLight.shadow.enabled` | 阴影开关 | true/false |
| `dirLight.shadow.resolution` | 阴影贴图分辨率 | 512/1024/2048/4096 |
| `dirLight.shadow.range` | 阴影相机范围 | 数值（米），默认 62 |
| `dirLight.shadow.offsetX` | 阴影 X 偏移 | 数值 |
| `dirLight.shadow.offsetY` | 阴影 Y 偏移 | 数值 |
| `dirLight.shadow.bias` | 阴影偏移修正 | 数值，默认 -0.001 |
| `envLight.intensity` | IBL 环境光强度 | 0~5 |
| `envLight.bgIntensity` | 背景强度 | 0~5 |
| `envLight.exposure` | 色调映射曝光 | 0.1~5 |
| `envMapEnabled` | 环境贴图/背景显隐 | true/false |
| `bloom.enabled` | 后期泛光开关 | true/false |
| `bloom.strength` | 泛光强度 | 0~5，默认 0.001 |
| `bloom.radius` | 泛光扩散半径 | 0~2，默认 0 |
| `bloom.threshold` | 泛光亮度过滤阈值 | 0~1，默认 0 |

```js
// 微调曝光
bimControls.setEnvParam('envLight.exposure', 2.0)

// 调整光照方向和强度
bimControls.setEnvParam('dirLight.intensity', 3.0)
bimControls.setEnvParam('dirLight.yaw', 120)

// 关闭环境贴图
bimControls.setEnvParam('envMapEnabled', false)
```

> **规则**：`applyEnvConfig` 会覆盖所有参数重建基准；`setEnvParam` 是在当前基准上局部修改。两者可交替使用。

---

### `getEnvConfig(viewerId?)`

返回当前环境配置对象（只读快照），可用于读取当前参数值。

```js
const cfg = bimControls.getEnvConfig()
console.log(cfg.envLight.exposure) // 1.3
```

---

## 部件操作

### `getModelTreeById(id, viewerId?)`

通过来源 ID 获取模型结构树，返回递归树形数据。

| 参数 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 模型来源 ID（对应 `gltfSources[].id`） |
| **返回** | `Object \| null` | 树结构数据，含 `id`、`name`、`type`、`children` 字段 |

```js
const tree = bimControls.getModelTreeById('rm-model')
if (tree) {
    console.log(tree.name)   // '隧道模型'
    console.log(tree.children) // 子节点数组
}
```

---

### `findPartByName(name, viewerId?)`

按名称查找部件，返回结构化信息（与 `gltf-pick` 事件 info 格式一致）。

| 参数 | 类型 | 说明 |
|------|------|------|
| `name` | `string` | 部件名称 |
| **返回** | `Object \| null` | `{ object, name, path, worldPosition, localPosition, screenPosition, model }` |

```js
const info = bimControls.findPartByName('Wall_001')
if (info) {
    console.log(info.worldPosition)
}
```

---

### `setPartMaterial(name, matKey, viewerId?)`

按部件名称修改材质。传入空字符串或 falsy 值时重置回 GLB 原始材质（同时移除线框覆盖层）。

| 参数 | 类型 | 说明 |
|------|------|------|
| `name` | `string` | 网格名称 |
| `matKey` | `string \| THREE.Material` | 材质库 ID（如 `'m5'`）、自定义色值（如 `'#ff0000'`、带透明度的 `'#ff000080'`）、线框材质 ID（如 `'m58'`）或 THREE.Material 实例；falsy 值重置为原始材质 |
| **返回** | `boolean` | 是否成功 |

```js
// 使用材质库 ID
bimControls.setPartMaterial('Wall_001', 'm5')

// 使用自定义色值（无需加载材质库）
bimControls.setPartMaterial('Wall_001', '#ff0000')

// 使用线框材质
bimControls.setPartMaterial('Wall_001', 'm58')

// 使用自定义材质
const mat = new THREE.MeshStandardMaterial({ color: 0xff0000 })
bimControls.setPartMaterial('Wall_001', mat)

// 重置回原始材质
bimControls.setPartMaterial('Wall_001', '')
```

> 共享材质库由模块自动预加载；若启动瞬间仍提示未加载，请确认 `material-library.json` 已部署且地址可访问。

---

### `setModelsOpacity(opacity, viewerId?)`

设置所有已加载 GLB 模型的透明度，`1` 恢复材质原始透明度。只作用于 GLB 模型，不影响 3D Tiles、GeoJSON 等图层；后续加载模型或切换部件材质时会自动沿用当前透明度。

材质自身带透明度的构件（玻璃、半透明材质、带 alpha 的自定义色值）以及**贴图材质**都**不受全局值影响**，始终保持自身外观。因此可以把整体设为 `0` 隐藏所有普通构件，再单独给需要展示的构件应用半透明材质或贴图材质。

| 参数 | 类型 | 说明 |
|------|------|------|
| `opacity` | `number` | 0~1，超出范围自动夹紧 |
| **返回** | `boolean` | 是否成功 |

```js
// 半透明
bimControls.setModelsOpacity(0.5)

// 恢复
bimControls.setModelsOpacity(1)
```

---

### `getModelsOpacity(viewerId?)`

获取所有 GLB 模型当前的全局透明度，未设置时返回 `1`。

```js
const opacity = bimControls.getModelsOpacity()
```

---

### `highlightPart(name, viewerId?)`

按名称高亮部件（半透明 + 轮廓线）并飞行聚焦。

| 参数 | 类型 | 说明 |
|------|------|------|
| `name` | `string` | 部件名称 |
| **返回** | `Object \| false` | 部件信息或 false |

```js
const info = bimControls.highlightPart('Roof_001')
```

---

### `setPartVisible(name, visible, viewerId?)`

按名称设置部件显隐。

| 参数 | 类型 | 说明 |
|------|------|------|
| `name` | `string` | 部件名称 |
| `visible` | `boolean` | 是否可见 |
| **返回** | `boolean` | 是否成功 |

```js
bimControls.setPartVisible('Wall_001', false)
bimControls.setPartVisible('Wall_001', true)
```

---

### `clearHighlight(viewerId?)`

清除当前高亮状态。

```js
bimControls.clearHighlight()
```

---

## 标注管理

### `addAnnotation(position, element, vueApp?, viewerId?)`

在 3D 世界坐标处添加 HTML 标注。

| 参数 | 类型 | 说明 |
|------|------|------|
| `position` | `THREE.Vector3` | 世界坐标 |
| `element` | `HTMLElement` | DOM 元素 |
| `vueApp` | `Object` | 可选，关联的 Vue app 实例，清理时自动 unmount |

```js
import { createApp } from 'vue'
import PartInfoLabel from './PartInfoLabel.vue'

const el = document.createElement('div')
const app = createApp(PartInfoLabel, { name: '部件A', path: '/root/wall' })
app.mount(el)

bimControls.addAnnotation(info.worldPosition, el, app)
```

---

### `clearAnnotations(viewerId?)`

清除所有 HTML 标注（自动 unmount 关联的 Vue 组件）。

```js
bimControls.clearAnnotations()
```

---

## 图层控制

### `controlEnvEnabled(enabled, viewerId?)`

控制环境贴图是否启用。

| 参数 | 类型 | 说明 |
|------|------|------|
| `enabled` | `boolean` | 是否启用环境贴图 |

```js
bimControls.controlEnvEnabled(false)
```

---

### `setModelVisible(id, visible, type?, viewerId?)`

根据来源 ID 设置模型显隐，支持 3D Tiles 和 GLB/GLTF。

| 参数 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 数据源 ID（加载时传入的 `id`） |
| `visible` | `boolean` | 是否可见 |
| `type` | `'3dtiles' \| 'glb' \| 'gltf'` | 可选，模型类型；省略时同时在两端查找 |
| **返回** | `boolean` | 是否成功设置 |

```js
// 控制 3D Tiles 显隐
bimControls.setModelVisible('rm-tileset', false, '3dtiles')

// 控制 GLB 模型显隐
bimControls.setModelVisible('rm-glb', false, 'glb')

// 不指定类型，自动在两端查找
bimControls.setModelVisible('rm-glb', true)
```

---

### `setModelVisibleByType(type, visible, viewerId?)`

按类型批量设置所有模型的显隐。

| 参数 | 类型 | 说明 |
|------|------|------|
| `type` | `'3dtiles' \| 'glb' \| 'gltf'` | 模型类型 |
| `visible` | `boolean` | 是否可见 |
| `viewerId` | `string` | 可选，查看器 ID |

```js
// 隐藏所有地形
bimControls.setModelVisibleByType('3dtiles', false)

// 隐藏所有 GLB 模型
bimControls.setModelVisibleByType('glb', false)

// 显示所有 GLB 模型
bimControls.setModelVisibleByType('gltf', true)
```

---

### `getModelsInfoByType(type, viewerId?)`

按类型获取已加载模型的基本信息，按加载顺序返回。

| 参数 | 类型 | 说明 |
|------|------|------|
| `type` | `'3dtiles' \| 'glb' \| 'gltf'` | 模型类型 |
| `viewerId` | `string` | 可选，查看器 ID |
| **返回** | `Array<Object>` | 模型信息列表；无模型或类型不支持时返回 `[]` |

返回项字段：

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 数据源 ID（加载时传入的 `id`） |
| `name` | `string` | 显示名称，缺省回退到 `id` |
| `visible` | `boolean` | 当前显隐 |
| `opacity` | `number` | 当前透明度，`1` 为不透明 |
| `type` | `'3dtiles' \| 'glb'` | 实际模型类型 |

```js
const tiles = bimControls.getModelsInfoByType('3dtiles')
const glbs = bimControls.getModelsInfoByType('glb')
```

> 透明度为当前全局设置：3D Tiles 共用 `setTilesOpacity`，GLB 共用 `setModelsOpacity`，因此同类型模型返回的 `opacity` 相同。自带透明度的材质（玻璃/半透明/alpha 色值）不受全局值影响，该字段不代表这些构件的实际透明度。

---

### `setTilesOpacity(opacity, viewerId?)`

设置所有地形瓦片的透明度。半透明时自动关闭 `depthWrite` 以避免渲染异常，新加载的瓦片也会自动同步当前透明度设置。

| 参数 | 类型 | 说明 |
|------|------|------|
| `opacity` | `number` | 透明度，0~1（1 = 不透明，0 = 完全透明） |
| `viewerId` | `string` | 可选，查看器 ID |

```js
// 地形半透明
bimControls.setTilesOpacity(0.5)

// 恢复不透明
bimControls.setTilesOpacity(1)
```

---

### `removeModel(id, type?, viewerId?, clearCache?)`

根据来源 ID 移除模型，释放相关资源。

| 参数 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 数据源 ID（加载时传入的 `id`） |
| `type` | `'3dtiles' \| 'glb' \| 'gltf'` | 可选，模型类型；省略时同时尝试移除 3DTiles 和 GLB |
| `viewerId` | `string` | 可选，查看器 ID |
| `clearCache` | `boolean` | 可选，默认 `true`；是否同步清理该模型在材质配置缓存中的条目（移除 3D Tiles 时不生效） |
| **返回** | `boolean` | 是否成功移除 |

```js
// 移除指定类型的模型
bimControls.removeModel('rm-tileset', '3dtiles')
bimControls.removeModel('rm-glb', 'glb')

// 不指定类型，自动在两端查找
bimControls.removeModel('rm-glb')

// 保留该模型的材质配置，便于重新加载后继续沿用
bimControls.removeModel('rm-glb', 'glb', undefined, false)
```

---

### `getDualPass(viewerId?)`

获取当前双透视模式状态。

| 参数 | 类型 | 说明 |
|------|------|------|
| `viewerId` | `string` | 可选，查看器 ID |
| **返回** | `boolean` | 当前是否启用双透视 |

```js
const enabled = bimControls.getDualPass()
```

---

### `setDualPass(enabled, viewerId?)`

切换双相机透视渲染模式。ON 时 GLB 透明叠加在 3D Tiles 外壳上，OFF 时单层渲染。

| 参数 | 类型 | 说明 |
|------|------|------|
| `enabled` | `boolean` | 是否启用双透视 |

```js
bimControls.setDualPass(true)
```

---

### `setLabelVisible(type, visible, viewerId?)`

切换标签图层的显隐。

| 参数 | 类型 | 说明 |
|------|------|------|
| `type` | `string` | 图层组 ID（对应标签配置中的 `type` 字段） |
| `visible` | `boolean` | 是否可见 |

```js
bimControls.setLabelVisible('label', false)
```

---

### `setLabelStatus(id, status, viewerId?)`

运行时切换标签状态（如设备上下线）。`'offline'` 时图标贴图与自发光置灰、
圆环/涟漪变灰；`'online'` 恢复。实体路径与实例化路径均即时生效。

| 参数 | 类型 | 说明 |
|------|------|------|
| `id` | `number \| string` | 标签 ID（renderLabels 配置中 list 项的 id） |
| `status` | `string` | `'online'` / `'offline'` |
| **返回** | `boolean` | 是否找到并更新 |

```js
// 设备离线 → 图标置灰
bimControls.setLabelStatus(2, 'offline')

// 设备恢复 → 还原
bimControls.setLabelStatus(2, 'online')
```

---

### `toggleLightHelper(show, viewerId?)`

显示/隐藏灯光方向辅助线（可拖拽调整光照方向）。

| 参数 | 类型 | 说明 |
|------|------|------|
| `show` | `boolean` | 是否显示辅助线 |

```js
bimControls.toggleLightHelper(true)
bimControls.toggleLightHelper(false)
```

---

### `refreshSceneShadows(viewerId?)`

刷新场景阴影设置。遍历场景所有 mesh 设置 `castShadow` / `receiveShadow`，并重新适配阴影相机范围。模型加载后会自动调用，一般无需手动触发。

```js
// 动态添加模型后手动刷新
bimControls.refreshSceneShadows()
```

---

### `flyToModel(id, duration?, type?, viewerId?)`

根据来源 ID 飞行定位到指定模型。

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `id` | `string` | — | 数据源 ID（加载时传入的 `id`） |
| `duration` | `number` | `3000` | 飞行动画时长（毫秒） |
| `type` | `'3dtiles' \| 'glb' \| 'gltf'` | — | 可选，模型类型；省略时先在 GLB 中查找，再在 3DTiles 中查找 |
| **返回** | `boolean` | — | 是否成功飞行 |

```js
// 飞行到 3D Tiles
bimControls.flyToModel('rm-tileset', 2000, '3dtiles')

// 飞行到 GLB 模型
bimControls.flyToModel('rm-glb', 2000, 'glb')

// 不指定类型，自动查找
bimControls.flyToModel('rm-model')
```

---

### `flyToLabel(id, duration?, viewerId?)`

根据标签 ID 飞行定位到对应 3D 标签。

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `id` | `number \| string` | — | 标签 ID |
| `duration` | `number` | `3000` | 飞行动画时长（毫秒） |

```js
bimControls.flyToLabel(1, 2000)
```

---

### `setGltfGeoOrigin(newGeoInfo, viewerId?)`

动态更新 GLB 模型的配准配置（无需重新加载模型）。

支持两种入参：

- **多模型配置**（`base` + 每模型增量/独立条目）：按模型 `sourceId` 解析各自的绝对参数后分别应用；
- **扁平参数**（`centralMeridianDeg` + `offsetX/Y/Z` + `headingDeg`）：整体视为 `base`，所有模型共用同一套参数（兼容旧配置）。

配准参数是完整的绝对定位参数，直接应用配准矩阵：模型位置与朝向完全由
`centralMeridianDeg`、`offsetX`、`offsetY`、`offsetZ`、`headingDeg` 五个值决定，
与模型当前状态无关（先复位位姿再套矩阵），重复调用幂等。仅影响 GLB 模型，3D Tiles 不受影响。

**多模型配置结构（geoInfoConfig）：**

```json
{
  "centralMeridianDeg": 114,
  "base": { "offsetX": 512345.678, "offsetY": 3245678.901, "offsetZ": 23.45, "headingDeg": 12.5 },
  "models": {
    "bim-tunnel": { "dOffsetX": -12.345, "dOffsetY": 4.567, "dOffsetZ": 0.2, "dHeadingDeg": 1.5 },
    "bim-bridge": {
      "mode": "absolute",
      "centralMeridianDeg": 117,
      "offsetX": 512878.2, "offsetY": 3246011.7, "offsetZ": 31.0, "headingDeg": -8.0
    }
  }
}
```

- 没有 `models` 条目的模型直接继承 `base`（同源模型完全共用一套参数）；
- 有 `dOffset*` / `dHeadingDeg` 的条目存相对 `base` 的增量；
- `mode: "absolute"` 存独立绝对参数，用于中央经线不同的特殊模型；
- 中央经线全局共用一份，仅 `absolute` 条目可自带；
- 旧版扁平对象自动迁移为 `base`，`models` 为空。

| 参数 | 类型 | 说明 |
|------|------|------|
| `newGeoInfo` | `Object` | 多模型配准配置或扁平绝对参数 |
| **返回** | `Promise<boolean>` | 是否成功更新 |

**v1 扁平字段说明（等价于仅设置 base）：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `centralMeridianDeg` | `number` | 高斯-克吕格中央子午线经度（度） |
| `offsetX` | `number` | 模型原点投影东坐标（米） |
| `offsetY` | `number` | 模型原点投影北坐标（米） |
| `offsetZ` | `number` | 模型原点高程（米），默认 `0` |
| `headingDeg` | `number` | 绕模型自身竖直轴的方向角（度），默认 `0` |

> 模型局部轴约定：x→东、y→高程、z→南（右手系）。方向角绕局部 +Y 旋转，
> 与配准面板反算出的 `headingDeg` 同号，可直接回填。

```js
// 所有模型共用一套参数（扁平写法仍兼容）
await bimControls.setGltfGeoOrigin({
    centralMeridianDeg: 99,
    offsetX: 436200,
    offsetY: 3282400,
    offsetZ: 2000,
    headingDeg: 25.957,
})

// 多模型：base + 每模型增量
await bimControls.setGltfGeoOrigin({
    centralMeridianDeg: 99,
    base: { offsetX: 436200, offsetY: 3282400, offsetZ: 2000, headingDeg: 25.957 },
    models: {
        'tunnel-01': { dOffsetX: -12.3, dOffsetY: 4.5, dOffsetZ: 0.2, dHeadingDeg: 1.5 },
    },
})
```

**配准自检**：每次应用后会在控制台打印一行 `[GltfModelLoader] 配准自检`，
包含模型实际落点经纬度、场景原点（地形中心）经纬度、两者距离、以及
ΔE/ΔN/ΔH 和「请求/实测」方向角。

- `ΔE/ΔN/ΔH ≈ 0` 且方向角一致 → 矩阵链路正常；
- `离地形中心` 几十公里 → 这组 `offsetX/offsetY/centralMeridianDeg` 不是这块地形的坐标；
- 方向角对不上 → 局部基的左手系符号被改过（见 `createHeadingMatrix` 注释）。

---

### `setModelGeoOrigin(sourceId, geoInfo, viewerId?)`

只更新指定模型的配准参数：把该模型写入配置的 `models[sourceId]`
（与 base 一致时自动删除条目改为继承基准，中央经线不同则存 `absolute`），
并只重新定位该模型，其他模型不受影响。

```js
await bimControls.setModelGeoOrigin('tunnel-01', {
    centralMeridianDeg: 99,
    offsetX: 436187.7,
    offsetY: 3282404.5,
    offsetZ: 2000.2,
    headingDeg: 27.457,
})
```

---

### `getGeoConfig(viewerId?)`

获取当前 viewer 的配准配置副本（含 `base` 与 `models`）。

```js
const config = bimControls.getGeoConfig()
```

---

### `clearGeoConfig(viewerId?)`

清空指定 viewer（或全部）的配准配置缓存，并重置 `window._geoInfoConfig`。
切换场景时由 `loadSceneByCode` 自动调用，避免沿用上一个场景的坐标。

---

### `getGltfGeoOrigin(viewerId?)` / `getModelGeoOrigin(sourceId, viewerId?)`

从模型**当前世界位姿**反算配准参数（不是读缓存），返回结构同 v1 扁平参数，
另附 `longitude/latitude/scenePosition`。用于核对「保存的值」和「实际落点」是否一致。

```js
const actual = bimControls.getGltfGeoOrigin()
console.log(actual) // { centralMeridianDeg, offsetX, offsetY, offsetZ, headingDeg, longitude, latitude, ... }

const tunnelGeo = bimControls.getModelGeoOrigin('tunnel-01')
```

---

## 生命周期

### `dispose(viewerId?)`

释放 `bimControls` 内部缓存的 GPU 资源（材质配置器缓存、纹理等）。传入 `viewerId` 时只释放指定查看器的缓存，省略时释放所有。查看器销毁时自动调用，也可提前手动调用。

```js
// 释放指定查看器的缓存
bimControls.dispose('ins-bim-viewer-twin')

// 释放所有缓存
bimControls.dispose()
```

---

## 完整示例

```vue
<template>
    <VamPage size="fill" pure>
        <InsBimPlusViewer
            @ready="onReady"
            @gltf-pick="onPick"
            @label-click="onLabelClick"
            @label-dblclick="onLabelDblClick"
            @model-loaded="onModelLoaded"
            @error="onError"
        />
    </VamPage>
</template>

<script>
import { bimControls } from '@ins/vam2-plugin-bim'  // 也可以直接用controller

export default {
    data() {
        return {
            tilesetSources: [
                { id: 'rm-tileset', url: 'http://server/data/3dtiles/rm/tileset.json' },
            ],
            gltfSources: [
                { id: 'rm-glb', url: 'http://server/data/gltf/rm/RM_.glb' },
            ],
            controler: null  // 底层查看器
        }
    },
    methods: {
        /**
         * 场景初始化完成回调
         * @param {BimViewerController} controller - 底层查看器实例
         */
        async onReady(controller) {
            this.controler = controler

            // 1. 加载环境配置（天空/HDR/光照/曝光）
            import sceneConfig from './config/bim-scene-config.js'
            await bimControls.applyEnvConfig(sceneConfig.envConfig)

            // 2. 加载材质配置（自动应用到后续加载的模型）
            import materialConfig from './config/material-config.js'
            bimControls.applyMaterialConfig(materialConfig)

            // 3. 加载 3D Tiles 地形
            await bimControls.loadTilesets(this.tilesetSources)

            // 4. 加载 GLB 模型（自动应用已设置的材质配置）
            // geoOrigin 可从 sceneConfig 读取，不传则不做地理配准
            await bimControls.loadGltfModels(this.gltfSources, sceneConfig.geoOrigin)

            // 5. 渲染 3D 标签
            bimControls.renderLabels({ type: 'label', list: [...] })

            // 6. 运行时调参（可在任意时刻调用）
            bimControls.setEnvParam('envLight.exposure', 1.5)
        },

        /**
         * 点击 GLB 模型部件回调
         * @param {Object|null} info - 点击信息，点击空白处时为 null
         */
        onPick(info) {
            if (!info) return
            // 高亮部件并飞行聚焦
            bimControls.highlightPart(info.name)
        },

        /**
         * 点击 3D 标签回调
         * @param {Object} info - 标签信息，含 { id, name, ... }
         */
        onLabelClick(info) {
            // 飞行定位到标签
            bimControls.flyToLabel(info.id)
        },

        /**
         * 双击标签回调（3D 标签或文本标签）
         * @param {Object} info - 标签信息，含 { id, name, position, ... }
         */
        onLabelDblClick(info) {
            console.log('双击标签', info)
        },

        /**
         * 单个 GLB 模型加载完成回调
         * @param {Object} payload - { id: 模型ID, url: 模型路径 }
         */
        onModelLoaded({ id, url }) {
            console.log(`模型加载完成: ${id} (${url})`)
        },

        /**
         * 加载失败回调
         * @param {Object} payload - { type: 'tileset'|'gltf', error, id?, url? }
         */
        onError({ type, error, id, url }) {
            console.warn(`[${type}] 加载失败:`, id, url, error)
        },
    },
}
</script>
```
