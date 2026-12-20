<template>
    <div class="bim-plus-container">
        <!-- 场景A -->
        <!-- <InsBimPlusViewer class="bim-viewer" ref="bimViewer" :sceneCode="code" @model-loaded="onModelLoaded"
            @error="onError" @gltf-pick="onPartClick" @label-click="onLabelClick"
            @label-dblclick="onLabelDblClick" /> -->
        <!-- 场景B -->
        <InsBimPlusViewer class="bim-viewer" ref="bimViewer" :viewerId="'ins-bim-viewer-twin'"
            @ready="(ctrl) => onReady(ctrl, 'bimViewer')" @gltf-pick="onPartClick" @label-click="onLabelClick" />
        <div class="toolbar">
            <div class="toolbar-group">
                <el-button type="primary" size="small" @click="loadTilesets">加载地形</el-button>
                <el-button type="primary" size="small" @click="loadBIM">加载bim</el-button>
                <el-button type="primary" size="small" @click="loadBIMOverlay">叠加载bim</el-button>
                <el-button type="primary" size="small" @click="loadLabels">加载标签</el-button>
                <el-button type="primary" size="small" plain @click="loadGeoJSON">施工布置图</el-button>
            </div>
            <div class="toolbar-group">
                <el-button type="warning" size="small" @click="openConfigPanel">参数设置</el-button>
                <el-button type="warning" size="small" @click="setSceneCoordinate">场景配准</el-button>
            </div>
            <div class="toolbar-group">
              
                <el-button type="danger" size="small" @click="setOrbitConstraint">锁定视角</el-button>
                <el-button type="success" size="small" @click="resetView">回归视角</el-button>
                <el-button type="success" size="small" @click="flyToTileset">定位地形</el-button>
            </div>
            <div class="toolbar-group">
                <el-button type="success" size="small" @click="flyToModel">定位模型</el-button>
                <el-button type="success" size="small" @click="getModelInfo">模型信息</el-button>
                <el-button type="danger" size="small" @click="deleteModel">删除模型</el-button>
            </div>
              <div class="toolbar-group">
                分解
                <el-slider v-model="decomposeModel" :min="0" :max="1" :step="0.1" :show-tooltip="false"
                    style="width: 120px" />
            </div>
        </div>

        <div v-show="showProjectTree" class="project-tree-panel">
            <div class="panel-header">
                <span>工程列表</span>
                <el-button type="info" link @click="showProjectTree = false">关闭</el-button>
            </div>
            <div class="panel-body">
                <ProjectTree ref="projectTreeRef" />
            </div>
        </div>

        <div v-if="showModelTree" class="model-tree-panel">
            <div class="panel-header">
                <span>模型结构</span>
                <el-button type="info" link @click="showModelTree = false">关闭</el-button>
            </div>
            <div class="panel-body">
                <ModelTree :node="modelTreeData" :bimViewer="$refs.bimViewer" @part-click="onTreePartClick" />
            </div>
        </div>
        <EnvConfigPanel ref="configPanel" @close="onConfigPanelClose" @geo-change="onCalibrationGeoChange"
            @dragging-changed="onCalibrationDraggingChanged" />
        <MaterialPanel ref="materialPanel" :visible="showMaterialPanel" :part-names="materialPartNames"
            :selected-name="materialSelectedName" :model-id="gltfSources[0]?.id || ''"
            :model-name="gltfSources[0]?.name || ''" viewer-id="ins-bim-viewer-twin" @close="showMaterialPanel = false"
            @material-save="onMaterialSave" />
    </div>
</template>

<script>
import { createApp } from "vue";
import * as THREE from 'three';
import InsBimPlusViewer from "../components/InsBimViewer/index.vue";
import PartInfoLabel from "./PartInfoLabel.vue";
import ModelTree from "./ModelTree.vue";
import ProjectTree from "./ProjectTree.vue";
import EnvConfigPanel from "./EnvConfigPanel.vue";
import MaterialPanel from "./MaterialPanel.vue";
import InsBimPlusViewer from "../components/InsBimViewer/index.vue";
import {
    scenePositionToLonLat,
    gaussKrugerForward,
} from '../utils/geo-coordinate';
import { bimControls } from '../exports/bimControls'
import { overlayControls } from '../exports/overlayControls'
import sceneConfig from '../config/scene-config'


export default {
    components: {
        InsBimPlusViewer,
        ModelTree,
        ProjectTree,
        EnvConfigPanel,
        MaterialPanel,
    },
    data() {
        return {
            code: "",
            tilesetSources: [
                // {
                //     id: "bd-tileset",
                //     name: "bd地形",
                //     visible: true,
                //     url: 'http://192.168.8.77:8081/System/unigisserver/dataserver/BDa_MAIN_3DTILES/tileset.json',
                // },
                // {
                //     id: "rm-tileset",
                //     name: "RM地形",
                //     visible: true,
                //     url: 'http://192.168.8.77:3000/data/3dtiles/rm/tileset.json',
                // },
                //  {
                //     id: "jfs-tileset",
                //     name: "JFS地形",
                //     visible: true,
                //     url: 'http://192.168.8.77:3000/data/3dtiles/jfs/tileset.json',
                // },
                {
                    id: "gx-tileset",
                    name: "GX地形",
                    visible: true,
                    url: 'http://192.168.8.77:8081/System/unigisserver/dataserver/gx/20260929/tileset.json',
                },
                {
                    id: "rm-tileset",
                    name: "RM地形",
                    visible: true,
                    url: 'http://192.168.1.30:3000/data/3dtiles/rm/tileset.json',
                },
            ],
            gltfSources: [
                // {
                //     id: "bd",
                //     name: "BD模型",
                //     visible: true,
                //     url: "http://192.168.8.77:3000/data/gltf/bd.glb",
                // },
                // {
                //     id: "rm",
                //     name: "rm模型",
                //     visible: true,
                //     url: "http://192.168.8.77:3000/data/gltf/rm/RM_.glb",
                // }
                // {
                //     id: "jfs",
                //     name: "JFS模型",
                //     visible: true,
                //     url: "http://192.168.8.77:3000/data/gltf/jfs/jfs.glb",
                // },
                {
                    id: "gx",
                    name: "GX模型",
                    visible: true,
                    url: "http://192.168.8.77:3000/data/gltf/road.glb",
                },
                {
                    id: "RM_",
                    name: "RM模型",
                    visible: true,
                    url: "http://192.168.1.30:3000/data/gltf/rm/RM_.glb",
                }

            ],
            envConfig: sceneConfig?.envConfig,
            modelTreeData: null, // 模型树数据
            showModelTree: false, // 是否显示模型树面板
            showProjectTree: false, // 是否显示工程列表面板
            showConfigPanel: false,
            showMaterialPanel: false, // 是否显示部件材质面板
            materialPartNames: [], // 材质编辑目标部件名称
            materialSelectedName: '', // 材质编辑当前选中部件
            materialState: [], // 材质编辑结果（供宿主持久化）

            originGeoOrigin: null,
            isLocked: false,
            decomposeModel: 0, // 指定 GLB 模型的拆解系数（0~1）
        };
    },
    created() { },
    watch: {
        // 拖动滑块实时调整指定 GLB 模型的拆解距离
        decomposeModel(val) {
            const id = this.gltfSources[0]?.id;
            if (!id || !this.$refs.bimViewer) return;
            this.$refs.bimViewer.decomposeModel(id, val);
        },
    },
    methods: {
        // 场景就绪后，给触发的那个 viewer 应用环境配置
        async onReady(controller, refName) {
            const v = this.$refs.bimViewer;
            if (!v) return;
            v.applyEnvConfig(this.envConfig);
        },
        onModelLoaded() {
            // 模型加载/重载后按当前滑块值恢复拆解状态
            const id = this.gltfSources[0]?.id;
            if (id && this.decomposeModel > 0 && this.$refs.bimViewer) {
                this.$refs.bimViewer.decomposeModel(id, this.decomposeModel);
            }
        },
        onError({ type, error }) { },
        onPartClick(info) {
            if (!info?.object) return;
            // 配准拖拽模式：转发拾取给配准面板（用于移动控制柄）
            if (this.showConfigPanel) {
                const configPanel = this.$refs.configPanel;
                const calPanel = configPanel?.$refs.calibrationPanelRef;
                if (calPanel?.visible && calPanel?.dragging) {
                    configPanel.handleGltfPick(info);
                    return;
                }
            }
            // 创建 DOM 容器，挂载 Vue 组件，添加到 3D 场景
            const el = document.createElement("div");
            const app = createApp(PartInfoLabel, {
                name: info.name,
                path: info.path,
            });
            app.mount(el);

            if (this.$refs.bimViewer) {
                const pos = info.worldPosition.clone()
                // pos.z += 0  // 抬高值，可根据需要调整
                // pos.y += 50  // 抬高值，可根据需要调整
                this.$refs.bimViewer.addAnnotation(pos, el, app);
            }
        },

        onLabelClick(info) {
            if (!info) return;
            // // 配准拖拽中不响应标签点击
            // const calPanel = this.$refs.configPanel?.$refs.calibrationPanelRef;
            // if (calPanel?.dragging) return;
            // const el = document.createElement("div");
            // const app = createApp(PartInfoLabel, {
            //     name: info.name,
            //     path: '-',
            // });
            // app.mount(el);

            // if (this.$refs.bimViewer) {
            //     const pos = info.position?.clone()
            //     pos.z += 0  // 抬高值，可根据需要调整
            //     pos.y += 100  // 抬高值，可根据需要调整
            //     this.$refs.bimViewer.addAnnotation(pos, el, app);
            // }

            if (info.type === 'text-label') {
                overlayControls.flyToTextLabel(info.id);
            } else {
                overlayControls.flyToLabel(info.id);
            }

            // 同步 ProjectTree 节点选中
            this.$refs.projectTreeRef?.selectNode(info.id);
        },

        onLabelDblClick(info) {
            if (!info) return;
            console.log('文本标签双击', info);
        },

        async loadTilesets() {
            if (!this.$refs.bimViewer) return;
            this.$refs.bimViewer.showLoading('正加载地形…');
            await this.$refs.bimViewer.loadTilesets(this.tilesetSources);
            this.$refs.bimViewer.hideLoading();
        },
        async loadBIM() {
            if (!this.$refs.bimViewer) return;
            this.$refs.bimViewer.showLoading('正加载模型…');
            await this.$refs.bimViewer.loadGltfModels(this.gltfSources);
            this.$refs.bimViewer.hideLoading();
        },
        async loadBIMOverlay() {
            if (!this.$refs.bimViewer) return;
            this.$refs.bimViewer.showLoading('正加载模型…');
            await this.$refs.bimViewer.loadGltfModels([{
                id: "RM_1",
                name: "RM模型",
                url: "http://192.168.8.77:3000/data/gltf/rm/RM(1).glb",
            }]);
            this.$refs.bimViewer.hideLoading();
        },

        async deleteModel() {
            if (!this.$refs.bimViewer) return;
            this.$refs.bimViewer.removeModel("rm-tileset");
        },


        async loadLabels() {
            if (!this.$refs.bimViewer) return;
            this.$refs.bimViewer.showLoading('正加载标签…');

            let params = {
                ringColor: "#fff", // 圆环/涟漪/名称牌主题色
                animationType: "both", // 动画类型：bounce / rotate / both / none
                animEnabled: false, // 是否启用动画
                scale: 150, // 整体缩放，BIM 场景较大建议 30-80
                labelHeight: 0, // 图标离地高度
                rippleEnabled: false, // 底部涟漪开关（原 ripple）
                showName: true, // 是否显示名称牌
                nameTagStyle: 'bubble',
                nameTagFontSize: 40,
                nameTagPadding: [20, 30],
                nameTagBgColor: ['#003C96', '#007AFF'],
                nameTagBorderColor: '#fff',
                nameTagBorderWidth: 1,
                nameTagTextColor: '#fff',
                emissiveBoost: 0.3,

                nameTagHeight: 1.3, // 名称牌偏移距离
                nameTagScale: 0.8, // 名称牌大小
                nameTagRot: 0, // 名称牌旋转角度（度）
                nameTagOrientation: "vertical", // 名称牌方向：vertical / horizontal
                rotation: 0, // 整体 Y 轴旋转角度（度）
                autoFlyOnClick: false,
                pointerEvents: true,  // 阻止鼠标事件穿透，避免同时点击到模型
            }
            const cameraConfig = {
                type: "camera",
                opts: {
                    ...params,
                    texture: "T0513"
                },
                list: [
                    {
                        id: "0-4-1",
                        name: "边坡",
                        longitude: 101.01858324,
                        latitude: 30.17634514,
                        altitude: 2735.38
                    },
                    {
                        id: "0-4-2",
                        name: "上水库",
                        longitude: 101.01076382,
                        latitude: 30.19444741,
                        altitude: 2858.25,
                        status: "offline",
                    },
                     {
                        id: "0-4-3",
                        name: "监控点",
                        x: -2.272,
                        y: -7.649,
                        z: -295.279
                    },
                ]
            }


            await this.$refs.bimViewer.renderLabels(cameraConfig);

            const securityConfig = {
                type: "security",
                opts: {
                    model: "L01",
                    ...params,
                    // image: "./img/label/haz_chem.jpg", // 图标图片 URL
                },
                list: [
                    {
                        id: "0-5-1",
                        name: "油料库",
                        longitude: 101.01705205,
                        latitude: 30.16408194,
                        altitude: 2662.40
                    }
                ]
            }
            await this.$refs.bimViewer.renderLabels(securityConfig);
            this.$refs.bimViewer.hideLoading();
        },

        async loadGeoJSON() {
            this.showProjectTree = !this.showProjectTree;
            this.$refs.bimViewer.showLoading('正加载工程数据…');
            // 道路
            const roadJsonUrl = "http://192.168.8.77:3000/data/geojson/lhk/road.geojson";
            const roadjson = await fetch(roadJsonUrl).then(res => res.json());
            this.$refs.bimViewer.renderGeoJSON('road', roadjson, {
                color: '#F0FF06',
                fillOpacity: 1,
                lineWidth: 2,
                clampToGround: false,
                showLabels: true,
                height: 4000,
                labelMaxDistance: 1000
            });


            // 施工布置图
            const constructionJsonUrl = "http://192.168.8.77:3000/data/geojson/lhk/construction.geojson";
            const constructionjson = await fetch(constructionJsonUrl).then(res => res.json());
            this.$refs.bimViewer.renderGeoJSON('construction', constructionjson, {
                color: '#06FFF9',
                fillOpacity: 0.4,
                lineWidth: 2,
                clampToGround: false,
                showLabels: true,
                height: 4000,
                labelMaxDistance: 2000
            });


            // 工程部位
            const textConfig = {
                type: "text-label",
                list: [
                    {
                        id: "0-6-1",
                        name: "上库进出水口",
                        longitude: 101.0253667,
                        latitude: 30.202309,
                        altitude: 2878.2,
                        labelMaxDistance: 9000
                    },
                    {
                        id: "0-6-2",
                        name: "下库进出水口",
                        longitude: 101.018237,
                        latitude: 30.174921,
                        altitude: 2599.9,
                        labelMaxDistance: 9000
                    },
                    {
                        id: "0-6-3",
                        name: "引水隧洞",
                        longitude: 101.019801,
                        latitude: 30.191269,
                        altitude: 3088.6,
                        labelMaxDistance: 9000
                    },
                    {
                        id: "0-6-4",
                        name: "地下厂房",
                        longitude: 101.016063,
                        latitude: 30.179327,
                        altitude: 2742.9,
                        labelMaxDistance: 9000
                    },
                    {
                        id: "0-6-5",
                        name: "导流洞",
                        longitude: 101.016471,
                        latitude: 30.166884,
                        altitude: 2609.6,
                        labelMaxDistance: 9000
                    }
                ]
            }

            await overlayControls.renderTextLabels(textConfig);
            setTimeout(() => {
                this.$refs.bimViewer.hideLoading();
            }, 1000);
        },


        // 获取模型信息
        getModelInfo() {
            const id = this.gltfSources[0]?.id;
            if (!id || !this.$refs.bimViewer) return;
            this.modelTreeData = this.$refs.bimViewer.getModelTreeById(id);
            this.showModelTree = !!this.modelTreeData;
        },
        // 飞行到地形
        flyToTileset() {
            if (!this.$refs.bimViewer) return;
            this.$refs.bimViewer.flyToModel("rm-tileset");
        },
        // 飞行到模型
        flyToModel() {
            const id = this.gltfSources[0]?.id;
            if (!id || !this.$refs.bimViewer) return;
            this.$refs.bimViewer.flyToModel(id, 3000, "glb");
        },
        // 锁定视角
        setOrbitConstraint() {
            bimControls.setOrbitConstraint(true)
        },
        // 重置视图
        async resetView() {
            this.isLocked = !this.isLocked;
            await bimControls.setOrbitConstraint(false)
            if (!this.$refs.bimViewer) return;

            const view = window._cameraConfig || {
                position: { x: -4166.70, y: 2500.09, z: 5035.86 },
                target: { x: 0.00, y: 0.00, z: 0.00 }
            }
            this.$refs.bimViewer.resetCamera(view);
        },

        // 设置场景坐标系
        async setSceneCoordinate() {
            if (!this.$refs.bimViewer) return;

            // if (this.originGeoOrigin) {
            //     await this.$refs.bimViewer.setGltfGeoOrigin(this.originGeoOrigin);
            //     this._syncCalPanelFromModel();
            //     return;
            // }
            await this.$refs.bimViewer.setGltfGeoOrigin({
                // 班达 
                // centralMeridianDeg: 99,
                // offsetX: 393162.27,
                // offsetY: 3344235.58,
                // offsetZ: 3205.13,
                // headingDeg: -153.197,

                // 如美
                // centralMeridianDeg: 99,
                // offsetX: 435987.63 ,
                // offsetY:  3282163.54,
                // offsetZ: 2910.14,
                // headingDeg: 0,

                // 九峰山
                // centralMeridianDeg: 114,
                // offsetX: 468342.16,
                // offsetY:3943053.25,
                // offsetZ: 868.96,
                // headingDeg: -7.488,

                // 古贤
                centralMeridianDeg: 111,
                offsetX: 452632.23,
                offsetY: 4011734.15,
                offsetZ: 689.43,
                headingDeg: 0.929

            });
            // this._syncCalPanelFromModel();
        },

        /** 打开参数设置面板 */
        openConfigPanel(defaultTab) {
            this.showConfigPanel = !this.showConfigPanel;
            if (this.showConfigPanel) this.showMaterialPanel = false;
            if (this.showConfigPanel) {
                this.$nextTick(() => {
                    const panel = this.$refs.configPanel;
                    if (panel) {
                        const ctrl = this.$refs.bimViewer?.controller;
                        const geo = this._readModelGeoOrigin(ctrl);
                        panel.show(this.$refs.bimViewer, { defaultTab, geoOrigin: geo });
                    }
                });
            }
        },
        // 配准参数面板关闭
        onConfigPanelClose() {
            this.showConfigPanel = false;
        },

        /** 模型树点击节点：按部件名称设置材质编辑目标并打开面板 */
        onTreePartClick({ name }) {
            if (!name) return;
            this.materialPartNames = [name];
            this.materialSelectedName = name;
            this.showMaterialPanel = true;
            this.showConfigPanel = false;
        },
        /** 材质变更结果（供宿主持久化 materialConfig） */
        onMaterialSave(stateArray) {
            this.materialState = stateArray;
        },

        // 配准参数变更
        onCalibrationGeoChange(geo) {
            // 配准参数实时同步（可用于持久化）
        },
        // 拖拽状态变更

        onCalibrationDraggingChanged(active) {
            // 拖拽状态变更
        },

        /**
         * 读取模型当前的配准参数。
         * 优先用加载/应用时缓存到 userData.geoOrigin 的值；
         * 没有缓存时从模型根节点的世界位置反算。
         */
        _readModelGeoOrigin(ctrl) {
            const model = ctrl?.gltfModelLoader?.root?.children?.[0];
            if (!model) return null;

            const cached = model.userData?.geoOrigin;
            if (cached) return { ...cached };

            // 没有缓存时从模型世界位姿反算（必须用高斯的正算给出真实的东/北坐标，
            // 不能填 0 —— offsetX=0 意味着假东 900000 往西 500 km，模型会飞出地形）
            const derived = ctrl?.gltfModelLoader?.readGeoOrigin?.(model);
            if (derived) {
                return {
                    centralMeridianDeg: derived.centralMeridianDeg,
                    offsetX: derived.offsetX,
                    offsetY: derived.offsetY,
                    offsetZ: derived.offsetZ,
                    headingDeg: derived.headingDeg,
                };
            }

            const ecefToScene = ctrl.getEcefToSceneTransform?.();
            if (!ecefToScene) return null;

            model.updateMatrixWorld(true);
            const originScene = new THREE.Vector3().setFromMatrixPosition(model.matrixWorld);
            const llh = scenePositionToLonLat(originScene, ecefToScene);
            if (!llh) return null;

            const centralMeridianDeg = Math.round(llh.longitude / 3) * 3;
            const { easting, northing } = gaussKrugerForward(
                llh.longitude,
                llh.latitude,
                centralMeridianDeg,
            );
            return {
                centralMeridianDeg,
                offsetX: easting,
                offsetY: northing,
                offsetZ: llh.height,
                headingDeg: 0,
            };
        },

        /** 将模型当前配准参数同步到 CalibrationPanel */
        _syncCalPanelFromModel() {
            const panel = this.$refs.configPanel?.$refs.calibrationPanelRef;
            const ctrl = this.$refs.bimViewer?.controller;
            if (!panel || !ctrl) return;
            const geo = this._readModelGeoOrigin(ctrl);
            if (geo) panel.currentGeoOrigin = { ...geo };
        }
    },
};
</script>

<style lang="scss">
html,
body,
#app {
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    overflow: hidden;
}

.bim-plus-container {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
}

.bim-plus-container>.bim-viewer {
    flex: 1;
    min-width: 0;
    height: 100%;
     background: linear-gradient(180deg, #0B1F31 0%, #045080 100%) !important;
}

.toolbar {
    position: absolute;
    top: 10px;
    left: 10px;
    display: flex;
    gap: 16px;
    padding: 8px 12px;
    background: rgba(255, 255, 255, 0.9);
    border-radius: 6px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    z-index: 100;
    align-items: center;
}

.toolbar-group {
    display: flex;
    gap: 12px;
    align-items: center;
}

.toolbar-group+.toolbar-group {
    padding-left: 16px;
    border-left: 1px solid #dcdfe6;
}

.project-tree-panel {
    position: absolute;
    top: 60px;
    left: 10px;
    width: 260px;
    max-height: calc(100% - 80px);
    background: rgba(255, 255, 255, 0.95);
    border-radius: 6px;
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.15);
    display: flex;
    flex-direction: column;
    z-index: 100;
}

.project-tree-panel .panel-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 8px 12px;
    border-bottom: 1px solid #ebeef5;
    font-size: 14px;
    font-weight: 500;
}

.project-tree-panel .panel-body {
    flex: 1;
    overflow: auto;
    padding: 8px;
}

.model-tree-panel {
    position: absolute;
    top: 70px;
    left: 10px;
    width: 300px;
    max-height: calc(100% - 80px);
    background: rgba(255, 255, 255, 0.95);
    border-radius: 6px;
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.15);
    display: flex;
    flex-direction: column;
    z-index: 100;
}

.model-tree-panel .panel-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 8px 12px;
    border-bottom: 1px solid #ebeef5;
    font-size: 14px;
    font-weight: 500;
}

.model-tree-panel .panel-body {
    flex: 1;
    overflow: auto;
    padding: 8px;
}
</style>
