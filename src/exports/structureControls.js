/**
 * 基于 PBS Structure 的模型控制功能
 *
 * 提供按 structure 控制模型颜色、镂空、填充、显隐等功能。
 * 与 bimControls 不同，这些功能基于 structure 数据中的 ModelInfo 进行控制。
 *
 * 使用方式：
 *   import { structureControls } from '@ins/vam2-plugin-bim'
 *   // 按 StructureId
 *   structureControls.setColorByStructureId('some-id', 0xff0000)      // 设置为红色
 *   structureControls.hideByStructureId('some-id')                    // 隐藏
 *   structureControls.showByStructureId('some-id')                    // 显示
 *   // 按 StructureCode
 *   structureControls.setColorByStructureCode('some-code', 0xff0000)  // 设置为红色
 *   structureControls.hideByStructureCode('some-code')                // 隐藏
 *   structureControls.showByStructureCode('some-code')                  // 显示
 */

import * as THREE from 'three'
import { getViewer } from './internal/viewerRegistry'

/** 缓存原始材质，用于清除颜色时恢复 */
const _originalMaterials = new WeakMap()

/**
 * 获取指定 viewer 的 structureMap
 * @param {string} [viewerId]
 * @returns {Object|null}
 */
function _getStructureMap(viewerId) {
  const viewer = getViewer(viewerId)
  if (!viewer) {
    console.warn('[structureControls] 未找到 viewer 实例:', viewerId)
    return null
  }
  return viewer.structureMap ?? null
}

/**
 * 获取指定 viewer 的 structureCodeMap
 * @param {string} [viewerId]
 * @returns {Object|null}
 */
function _getStructureCodeMap(viewerId) {
  const viewer = getViewer(viewerId)
  if (!viewer) {
    console.warn('[structureControls] 未找到 viewer 实例:', viewerId)
    return null
  }
  return viewer.structureCodeMap ?? null
}

/**
 * 获取 structure 对应的 Three.js 对象
 * @param {Object} structure - PBS 结构对象
 * @returns {THREE.Object3D|null}
 */
function _getStructureObject(structure) {
  if (!structure) return null
  // 优先使用已缓存的 ModelInfo
  if (structure.ModelInfo?.object) {
    return structure.ModelInfo.object
  }
  return null
}

/**
 * 遍历 structure 及其子结构
 * @param {Object} structure - PBS 结构对象
 * @param {Function} callback - 回调函数，接收每个 structure
 */
function _traverseStructure(structure, callback) {
  if (!structure || typeof callback !== 'function') return
  callback(structure)
  if (structure.Children && structure.Children.length > 0) {
    for (const child of structure.Children) {
      _traverseStructure(child, callback)
    }
  }
}

/**
 * 获取指定 structure 及其所有子结构
 * @param {Object} structure - PBS 结构对象
 * @returns {Array<Object>} - structure 数组
 */
function _getStructureAndChildren(structure) {
  const result = []
  _traverseStructure(structure, (s) => result.push(s))
  return result
}

/**
 * 缓存对象原始材质
 * @param {THREE.Object3D} object
 */
function _cacheOriginalMaterial(object) {
  object.traverse((child) => {
    if (child.isMesh && child.material) {
      if (!_originalMaterials.has(child)) {
        _originalMaterials.set(child, child.material.clone())
      }
    }
  })
}

// ==================== 颜色设置 ====================

/**
 * 设置对象颜色
 * @param {THREE.Object3D} object - Three.js 对象
 * @param {number|string|THREE.Color} color - 颜色值
 * @param {number} [opacity=1] - 透明度
 */
function _setObjectColor(object, color, opacity = 1) {
  if (!object) return
  const targetColor = new THREE.Color(color)
  object.traverse((child) => {
    if (child.isMesh && child.material) {
      _cacheOriginalMaterial(object)
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      materials.forEach((mat) => {
        if (mat.color) {
          mat.color.set(targetColor)
        }
        if (mat.opacity !== undefined) {
          mat.opacity = opacity
        }
        if (mat.transparent !== undefined && opacity < 1) {
          mat.transparent = true
        }
        mat.needsUpdate = true
      })
    }
  })
}

/**
 * 按 structure 设置颜色
 * @param {Object} structure - PBS 结构对象
 * @param {number|string|THREE.Color} color - 颜色值
 * @param {number} [opacity=1] - 透明度
 */
export function setColorByStructure(structure, color, opacity = 1) {
  const object = _getStructureObject(structure)
  if (!object) {
    console.warn('[structureControls] 未找到 structure 对应的模型对象:', structure?.StructureId)
    return false
  }
  _setObjectColor(object, color, opacity)
  return true
}

/**
 * 按 structureId 设置颜色
 * @param {string} structureId - PBS 结构 ID
 * @param {number|string|THREE.Color} color - 颜色值
 * @param {string} [viewerId] - 查看器 ID
 * @param {number} [opacity=1] - 透明度
 */
export function setColorByStructureId(structureId, color, viewerId, opacity = 1) {
  const structureMap = _getStructureMap(viewerId)
  if (!structureMap || !structureId) return false
  const structure = structureMap[structureId]
  if (!structure) {
    console.warn('[structureControls] structureMap 中未找到:', structureId)
    return false
  }
  return setColorByStructure(structure, color, opacity)
}

/**
 * 按 structureCode 设置颜色
 * @param {string} structureCode - PBS 结构 Code
 * @param {number|string|THREE.Color} color - 颜色值
 * @param {string} [viewerId] - 查看器 ID
 * @param {number} [opacity=1] - 透明度
 */
export function setColorByStructureCode(structureCode, color, viewerId, opacity = 1) {
  const structureCodeMap = _getStructureCodeMap(viewerId)
  if (!structureCodeMap || !structureCode) return false
  const structure = structureCodeMap[structureCode]
  if (!structure) {
    console.warn('[structureControls] structureCodeMap 中未找到:', structureCode)
    return false
  }
  return setColorByStructure(structure, color, opacity)
}

/**
 * 按 structure 清除颜色（恢复原始材质）
 * @param {Object} structure - PBS 结构对象
 */
export function clearColorByStructure(structure) {
  const object = _getStructureObject(structure)
  if (!object) return false
  object.traverse((child) => {
    if (child.isMesh && _originalMaterials.has(child)) {
      const originalMat = _originalMaterials.get(child)
      if (Array.isArray(child.material)) {
        child.material.forEach((mat) => mat.dispose?.())
      } else {
        child.material?.dispose?.()
      }
      child.material = originalMat.clone()
    }
  })
  return true
}

/**
 * 按 structureId 清除颜色
 * @param {string} structureId - PBS 结构 ID
 * @param {string} [viewerId] - 查看器 ID
 */
export function clearColorByStructureId(structureId, viewerId) {
  const structureMap = _getStructureMap(viewerId)
  if (!structureMap || !structureId) return false
  const structure = structureMap[structureId]
  if (!structure) return false
  return clearColorByStructure(structure)
}

/**
 * 按 structureCode 清除颜色
 * @param {string} structureCode - PBS 结构 Code
 * @param {string} [viewerId] - 查看器 ID
 */
export function clearColorByStructureCode(structureCode, viewerId) {
  const structureCodeMap = _getStructureCodeMap(viewerId)
  if (!structureCodeMap || !structureCode) return false
  const structure = structureCodeMap[structureCode]
  if (!structure) return false
  return clearColorByStructure(structure)
}

// ==================== 镂空/填充 ====================

/**
 * 按 structure 镂空（隐藏对象）
 * @param {Object} structure - PBS 结构对象
 */
export function hollowByStructure(structure) {
  const object = _getStructureObject(structure)
  if (!object) return false
  object.visible = false
  return true
}

/**
 * 按 structureId 镂空
 * @param {string} structureId - PBS 结构 ID
 * @param {string} [viewerId] - 查看器 ID
 */
export function hollowByStructureId(structureId, viewerId) {
  const structureMap = _getStructureMap(viewerId)
  if (!structureMap || !structureId) return false
  const structure = structureMap[structureId]
  if (!structure) {
    console.warn('[structureControls] hollowByStructureId 未找到:', structureId)
    return false
  }
  return hollowByStructure(structure)
}

/**
 * 按 structureCode 镂空
 * @param {string} structureCode - PBS 结构 Code
 * @param {string} [viewerId] - 查看器 ID
 */
export function hollowByStructureCode(structureCode, viewerId) {
  const structureCodeMap = _getStructureCodeMap(viewerId)
  if (!structureCodeMap || !structureCode) return false
  const structure = structureCodeMap[structureCode]
  if (!structure) {
    console.warn('[structureControls] hollowByStructureCode 未找到:', structureCode)
    return false
  }
  return hollowByStructure(structure)
}

/**
 * 按 structure 填充（显示对象）
 * @param {Object} structure - PBS 结构对象
 */
export function fillModelByStructure(structure) {
  const object = _getStructureObject(structure)
  if (!object) return false
  object.visible = true
  return true
}

/**
 * 按 structureId 填充
 * @param {string} structureId - PBS 结构 ID
 * @param {string} [viewerId] - 查看器 ID
 */
export function fillModelByStructureId(structureId, viewerId) {
  const structureMap = _getStructureMap(viewerId)
  if (!structureMap || !structureId) return false
  const structure = structureMap[structureId]
  if (!structure) {
    console.warn('[structureControls] fillModelByStructureId 未找到:', structureId)
    return false
  }
  return fillModelByStructure(structure)
}

/**
 * 按 structureCode 填充
 * @param {string} structureCode - PBS 结构 Code
 * @param {string} [viewerId] - 查看器 ID
 */
export function fillModelByStructureCode(structureCode, viewerId) {
  const structureCodeMap = _getStructureCodeMap(viewerId)
  if (!structureCodeMap || !structureCode) return false
  const structure = structureCodeMap[structureCode]
  if (!structure) {
    console.warn('[structureControls] fillModelByStructureCode 未找到:', structureCode)
    return false
  }
  return fillModelByStructure(structure)
}

// ==================== 显隐控制 ====================

/**
 * 按 structure 隐藏
 * @param {Object} structure - PBS 结构对象
 */
export function hideByStructure(structure) {
  const object = _getStructureObject(structure)
  if (!object) return false
  object.visible = false
  return true
}

/**
 * 按 structure 显示
 * @param {Object} structure - PBS 结构对象
 */
export function showByStructure(structure) {
  const object = _getStructureObject(structure)
  if (!object) return false
  object.visible = true
  return true
}

/**
 * 按 structureId 隐藏
 * @param {string} structureId - PBS 结构 ID
 * @param {string} [viewerId] - 查看器 ID
 */
export function hideByStructureId(structureId, viewerId) {
  const structureMap = _getStructureMap(viewerId)
  if (!structureMap || !structureId) return false
  const structure = structureMap[structureId]
  if (!structure) {
    console.warn('[structureControls] hideByStructureId 未找到:', structureId)
    return false
  }
  return hideByStructure(structure)
}

/**
 * 按 structureCode 隐藏
 * @param {string} structureCode - PBS 结构 Code
 * @param {string} [viewerId] - 查看器 ID
 */
export function hideByStructureCode(structureCode, viewerId) {
  const structureCodeMap = _getStructureCodeMap(viewerId)
  if (!structureCodeMap || !structureCode) return false
  const structure = structureCodeMap[structureCode]
  if (!structure) {
    console.warn('[structureControls] hideByStructureCode 未找到:', structureCode)
    return false
  }
  return hideByStructure(structure)
}

/**
 * 按 structureId 显示
 * @param {string} structureId - PBS 结构 ID
 * @param {string} [viewerId] - 查看器 ID
 */
export function showByStructureId(structureId, viewerId) {
  const structureMap = _getStructureMap(viewerId)
  if (!structureMap || !structureId) return false
  const structure = structureMap[structureId]
  if (!structure) {
    console.warn('[structureControls] showByStructureId 未找到:', structureId)
    return false
  }
  return showByStructure(structure)
}

/**
 * 按 structureCode 显示
 * @param {string} structureCode - PBS 结构 Code
 * @param {string} [viewerId] - 查看器 ID
 */
export function showByStructureCode(structureCode, viewerId) {
  const structureCodeMap = _getStructureCodeMap(viewerId)
  if (!structureCodeMap || !structureCode) return false
  const structure = structureCodeMap[structureCode]
  if (!structure) {
    console.warn('[structureControls] showByStructureCode 未找到:', structureCode)
    return false
  }
  return showByStructure(structure)
}

// ==================== 批量操作 ====================

/**
 * 批量设置颜色（按 StructureId）
 * @param {Array<string>} structureIds - structure ID 列表
 * @param {number|string|THREE.Color} color - 颜色值
 * @param {string} [viewerId] - 查看器 ID
 * @param {number} [opacity=1] - 透明度
 */
export function setColorByStructureIdBatch(structureIds, color, viewerId, opacity = 1) {
  if (!Array.isArray(structureIds)) return false
  let success = true
  for (const id of structureIds) {
    const result = setColorByStructureId(id, color, viewerId, opacity)
    if (!result) success = false
  }
  return success
}

/**
 * 批量设置颜色（按 StructureCode）
 * @param {Array<string>} structureCodes - structure Code 列表
 * @param {number|string|THREE.Color} color - 颜色值
 * @param {string} [viewerId] - 查看器 ID
 * @param {number} [opacity=1] - 透明度
 */
export function setColorByStructureCodeBatch(structureCodes, color, viewerId, opacity = 1) {
  if (!Array.isArray(structureCodes)) return false
  let success = true
  for (const code of structureCodes) {
    const result = setColorByStructureCode(code, color, viewerId, opacity)
    if (!result) success = false
  }
  return success
}

/**
 * 批量镂空（按 StructureId）
 * @param {Array<string>} structureIds - structure ID 列表
 * @param {string} [viewerId] - 查看器 ID
 */
export function hollowByStructureIdBatch(structureIds, viewerId) {
  if (!Array.isArray(structureIds)) return false
  let success = true
  for (const id of structureIds) {
    if (!hollowByStructureId(id, viewerId)) success = false
  }
  return success
}

/**
 * 批量镂空（按 StructureCode）
 * @param {Array<string>} structureCodes - structure Code 列表
 * @param {string} [viewerId] - 查看器 ID
 */
export function hollowByStructureCodeBatch(structureCodes, viewerId) {
  if (!Array.isArray(structureCodes)) return false
  let success = true
  for (const code of structureCodes) {
    if (!hollowByStructureCode(code, viewerId)) success = false
  }
  return success
}

/**
 * 批量填充（按 StructureId）
 * @param {Array<string>} structureIds - structure ID 列表
 * @param {string} [viewerId] - 查看器 ID
 */
export function fillModelByStructureIdBatch(structureIds, viewerId) {
  if (!Array.isArray(structureIds)) return false
  let success = true
  for (const id of structureIds) {
    if (!fillModelByStructureId(id, viewerId)) success = false
  }
  return success
}

/**
 * 批量填充（按 StructureCode）
 * @param {Array<string>} structureCodes - structure Code 列表
 * @param {string} [viewerId] - 查看器 ID
 */
export function fillModelByStructureCodeBatch(structureCodes, viewerId) {
  if (!Array.isArray(structureCodes)) return false
  let success = true
  for (const code of structureCodes) {
    if (!fillModelByStructureCode(code, viewerId)) success = false
  }
  return success
}

/**
 * 批量隐藏（按 StructureId）
 * @param {Array<string>} structureIds - structure ID 列表
 * @param {string} [viewerId] - 查看器 ID
 */
export function hideByStructureIdBatch(structureIds, viewerId) {
  if (!Array.isArray(structureIds)) return false
  let success = true
  for (const id of structureIds) {
    if (!hideByStructureId(id, viewerId)) success = false
  }
  return success
}

/**
 * 批量隐藏（按 StructureCode）
 * @param {Array<string>} structureCodes - structure Code 列表
 * @param {string} [viewerId] - 查看器 ID
 */
export function hideByStructureCodeBatch(structureCodes, viewerId) {
  if (!Array.isArray(structureCodes)) return false
  let success = true
  for (const code of structureCodes) {
    if (!hideByStructureCode(code, viewerId)) success = false
  }
  return success
}

/**
 * 批量显示（按 StructureId）
 * @param {Array<string>} structureIds - structure ID 列表
 * @param {string} [viewerId] - 查看器 ID
 */
export function showByStructureIdBatch(structureIds, viewerId) {
  if (!Array.isArray(structureIds)) return false
  let success = true
  for (const id of structureIds) {
    if (!showByStructureId(id, viewerId)) success = false
  }
  return success
}

/**
 * 批量显示（按 StructureCode）
 * @param {Array<string>} structureCodes - structure Code 列表
 * @param {string} [viewerId] - 查看器 ID
 */
export function showByStructureCodeBatch(structureCodes, viewerId) {
  if (!Array.isArray(structureCodes)) return false
  let success = true
  for (const code of structureCodes) {
    if (!showByStructureCode(code, viewerId)) success = false
  }
  return success
}

// ==================== 导出对象（兼容 bimControls 使用方式） ====================

export const structureControls = {
  // 颜色（按 StructureId）
  setColorByStructure,
  setColorByStructureId,
  clearColorByStructure,
  clearColorByStructureId,
  setColorByStructureIdBatch,
  // 颜色（按 StructureCode）
  setColorByStructureCode,
  clearColorByStructureCode,
  setColorByStructureCodeBatch,
  // 镂空（按 StructureId）
  hollowByStructure,
  hollowByStructureId,
  hollowByStructureIdBatch,
  // 镂空（按 StructureCode）
  hollowByStructureCode,
  hollowByStructureCodeBatch,
  // 填充（按 StructureId）
  fillModelByStructure,
  fillModelByStructureId,
  fillModelByStructureIdBatch,
  // 填充（按 StructureCode）
  fillModelByStructureCode,
  fillModelByStructureCodeBatch,
  // 显隐（按 StructureId）
  hideByStructure,
  hideByStructureId,
  hideByStructureIdBatch,
  showByStructure,
  showByStructureId,
  showByStructureIdBatch,
  // 显隐（按 StructureCode）
  hideByStructureCode,
  hideByStructureCodeBatch,
  showByStructureCode,
  showByStructureCodeBatch,
}
