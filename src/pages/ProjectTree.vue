<template>
    <div class="project-tree">
        <el-tree ref="treeRef" :data="treeData" :props="treeProps" node-key="id" highlight-current default-expand-all
            :expand-on-click-node="false" @node-click="onNodeClick">
            <template #default="{ node, data }">
                <span class="tree-node">
                    <span class="node-label">{{ data.name }}</span>
                    <span v-if="data.children?.length" class="child-count">
                        ({{ data.children.length }})
                    </span>
                </span>
            </template>
        </el-tree>
    </div>
</template>

<script>
import { defineComponent } from 'vue'
import { overlayControls } from '../exports/overlayControls';
import { bimControls } from '../exports/bimControls';

export default defineComponent({
    name: 'ProjectTree',
    emits: ['select'],
    data() {
        return {
            treeProps: {
                children: 'children',
                label: 'name',
            },
            treeData: [
                {
                    id: '0',
                    name: '两河口',
                    children: [
                        {
                            id: '0-1', name: '道路', layer: 'road',
                            children: [
                                { id: '0-1-1', name: '1#公路' },
                                { id: '0-1-2', name: '2#公路' },
                            ],
                        },
                        { id: '0-2', name: '营地' },
                        {
                            id: '0-3', name: '施工设施', layer: 'construction',
                            children: [
                                { id: '0-3-1', name: '左下沟渣场' },
                                { id: '0-3-2', name: '炸药库' },
                            ],
                        },
                        {
                            id: '0-4', name: '视频监控', layer: 'camera',
                            children: [
                                { id: '0-4-1', name: '边坡' },
                                { id: '0-4-2', name: '上水库' },
                            ],
                        },
                        {
                            id: '0-5', name: '安全监管', layer: 'security',
                            children: [
                                { id: '0-5-1', name: '油料库' },
                            ],
                        },
                        {
                            id: '0-6', name: '工程部位', layer: 'text',
                            children: [
                                { id: '0-6-1', name: '引水隧洞' },
                                { id: '0-6-2', name: '上库进出水口' },
                                { id: '0-6-3', name: '地下厂房' },
                                { id: '0-6-4', name: '下库进出水口' },
                                { id: '0-6-5', name: '导流洞' },
                            ],
                        },
                    ],
                },
            ],
        }
    },
    methods: {
        /**
         * 外部调用：根据 id 选中树节点并展开父级
         */
        selectNode(id) {
            const tree = this.$refs.treeRef
            if (!tree) return
            tree.setCurrentKey(id)
            // 展开所有父级节点
            let node = tree.getNode(id)
            while (node?.parent && node.parent.level > 0) {
                node.parent.expanded = true
                node = node.parent
            }
        },
        onNodeClick(data, node) {
            overlayControls.clearGeoFeatureHighlight()
            overlayControls.clearLabelHighlight()
            overlayControls.clearAnnotations()

            if (data.children?.length > 0) {
                bimControls.resetCamera()
                return
            }
            // 从当前节点向上查找最近的 layer
            let layer = data.layer
            let n = node
            while (!layer && n?.parent) {
                layer = n.parent.data?.layer
                n = n.parent
            }
            if (!layer) return
            switch (layer) {
                case 'camera':
                case 'security':
                    overlayControls.flyToLabel(data.id)
                    break
                case 'construction':
                case 'road':
                    overlayControls.highlightGeoFeature(layer, data.name)
                    break
                case 'text':
                    overlayControls.flyToTextLabel(data.id)
                    break
                default:
                    break
            }
        },
    },
})
</script>

<style scoped>
.project-tree {
    font-size: 12px;
}

.tree-node {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 1;
    overflow: hidden;
}

.node-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.child-count {
    color: #909399;
    font-size: 11px;
    flex-shrink: 0;
}
</style>
