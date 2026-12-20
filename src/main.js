import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'

import App from './App.vue'
import router from './router'
import './styles/index.scss'
import { patchRequestFor3dTiles } from './utils/patch'

// 拦截 fetch/XHR，为 gis 请求自动追加 token（独立项目中默认取空 token）
patchRequestFor3dTiles()

const app = createApp(App)

app.use(ElementPlus)
app.use(router)

// 注册所有 Element Plus 图标
for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component)
}

app.mount('#app')
