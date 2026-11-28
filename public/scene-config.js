/**
 * 场景配置（环境 + 相机 + 地理坐标）
 *
 * 使用方式：
 *   import sceneConfig from './bim-scene-config.js'
 *   bimControls.applyEnvConfig(sceneConfig.envConfig)
 *   bimControls.resetCamera(sceneConfig.cameraConfig)
 */
export default {

  /**
   * 环境配置（天空/HDR/光照/曝光）
   */
  envConfig: {
    // 启用 HDR 环境贴图
    envMapEnabled: true,

    // 环境光照
    envLight: {
      intensity: 0.3,          // IBL 环境光强度
      bgIntensity: 1.5,      // HDR 背景强度
      exposure: 1       // 全局曝光度
    },

    // 主方向光
    dirLight: {
      intensity: 1,       // 光照强度
      yaw: 45,              // 水平角度（度）
      pitch: 50,            // 俯仰角度（度）
      color: '#ffffff',     // 光照颜色
      shadow: {
        enabled: true,       // 启用阴影
        resolution: 4096,    // 阴影贴图分辨率
        range: 41,           // 阴影投射范围
        offsetX: 0,          // 阴影 X 偏移
        offsetY: 0,          // 阴影 Y 偏移
        bias: -0.001         // 阴影深度偏移
      },
    },
    // 后期泛光
    bloom: {
      enabled: false,       // 启用 Bloom
      strength: 0.001,    // Bloom 强度
      radius: 0,         // Bloom 扩散半径
      threshold: 0     // 亮度阈值（低于此值的像素不产生泛光）
    }
  },

  /**
   * 相机配置（初始位置/观察目标）
   *
   * 配置后场景加载完成时相机将定位到此处，不配置则自动聚焦到场景包围盒。
   */
  cameraConfig: {
    // 相机位置（场景坐标系）
    position: { x: 0, y: 3000, z: 4000 },
    // 相机观察目标点（OrbitControls target）
    target: { x: 0, y: 0, z: 0 },
  },
}
