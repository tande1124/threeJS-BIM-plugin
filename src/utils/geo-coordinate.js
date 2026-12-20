import * as THREE from 'three'

// ========== WGS84 椭球体常量 ==========

/** WGS84 椭球体长半轴（赤道半径），单位：米 */
const WGS84_A = 6378137.0
/** WGS84 椭球体扁率 */
const WGS84_F = 1 / 298.257223563
/** WGS84 第一偏心率平方 e² = f × (2 - f) */
const WGS84_E2 = WGS84_F * (2 - WGS84_F)

// ========== 场景变换参考 ==========

/**
 * 根据 tileset.json 的 root.transform 矩阵创建场景变换参考对象
 *
 * 3D Tiles 的 root.transform 是一个 4×4 矩阵，定义了从瓦片局部空间到
 * ECEF 坐标系的变换。因此需要使用它的逆矩阵完成 ECEF → 场景局部坐标转换。
 *
 * @param {number[]} [transform] - tileset.json 中 root.transform 的 16 个元素数组（列主序）
 * @returns {{ matrix: THREE.Matrix4, inverseMatrix: THREE.Matrix4 }}
 */
export function createSceneTransformReference(transform) {
  const matrix = new THREE.Matrix4()

  if (Array.isArray(transform) && transform.length === 16) {
    matrix.fromArray(transform)
  } else {
    matrix.identity()
  }

  const ecefToSceneMatrix = matrix.clone().invert()

  return {
    matrix: ecefToSceneMatrix,
    inverseMatrix: matrix,
  }
}

// ========== 经纬度 → ECEF 转换 ==========

/**
 * 将经纬度（WGS84）转换为 ECEF 地心地固坐标
 *
 * ECEF（Earth-Centered, Earth-Fixed）是以地球质心为原点的笛卡尔坐标系：
 * - X 轴指向本初子午线与赤道的交点
 * - Y 轴指向东经 90° 与赤道的交点
 * - Z 轴指向北极
 *
 * @param {number} longitude - 经度（度）
 * @param {number} latitude - 纬度（度）
 * @param {number} [height=0] - 椭球体高度（米）
 * @returns {THREE.Vector3} ECEF 坐标向量，单位：米
 */
export function lonLatHeightToEcef(longitude, latitude, height = 0) {
  const longitudeRad = THREE.MathUtils.degToRad(longitude)
  const latitudeRad = THREE.MathUtils.degToRad(latitude)
  const sinLatitude = Math.sin(latitudeRad)
  const cosLatitude = Math.cos(latitudeRad)
  const cosLongitude = Math.cos(longitudeRad)
  const sinLongitude = Math.sin(longitudeRad)

  // 卯酉圈曲率半径（prime vertical radius of curvature）
  const primeVerticalRadius = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLatitude * sinLatitude)

  const x = (primeVerticalRadius + height) * cosLatitude * cosLongitude
  const y = (primeVerticalRadius + height) * cosLatitude * sinLongitude
  const z = (primeVerticalRadius * (1 - WGS84_E2) + height) * sinLatitude

  return new THREE.Vector3(x, y, z)
}

/**
 * 解析标签位置：优先使用场景坐标 x/y/z，缺失时按经纬度高程换算。
 * 两者同时提供时 x/y/z 优先，不再做 ECEF → 场景换算。
 *
 * @param {{ x?: number, y?: number, z?: number, longitude?: number, latitude?: number, altitude?: number }} item
 * @param {THREE.Matrix4|null} ecefToScene - ECEF → 场景变换
 * @returns {THREE.Vector3|null} 场景坐标；经纬度分支且无变换时返回 null
 */
export function resolveLabelPosition(item, ecefToScene) {
  if (Number.isFinite(item.x) && Number.isFinite(item.y) && Number.isFinite(item.z)) {
    return new THREE.Vector3(item.x, item.y, item.z)
  }
  if (!ecefToScene) return null
  return lonLatHeightToEcef(item.longitude, item.latitude, item.altitude ?? 0)
    .applyMatrix4(ecefToScene)
}

/**
 * 将 ECEF 地心地固坐标反算为经纬度 + 椭球体高（Bowring 迭代法）。
 *
 * 与 lonLatHeightToEcef 互逆，精度收敛至亚毫米级（通常 2-3 次迭代）。
 *
 * @param {THREE.Vector3} ecef - ECEF 坐标向量（单位：米）
 * @returns {{ longitude: number, latitude: number, height: number }}
 *   longitude/latitude 单位：度，height 单位：米
 */
export function ecefToLonLatHeight(ecef) {
  const x = ecef.x
  const y = ecef.y
  const z = ecef.z

  const p = Math.sqrt(x * x + y * y) // 赤道平面投影距离
  const longitude = Math.atan2(y, x)

  // Bowring 迭代：初始估计纬度 → 收敛至亚毫米精度
  let latitude = Math.atan2(z, p * (1 - WGS84_E2)) // 初始值（球面近似）
  for (let i = 0; i < 5; i++) {
    const sinLat = Math.sin(latitude)
    const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat)
    latitude = Math.atan2(z + WGS84_E2 * N * sinLat, p)
  }

  const sinLat = Math.sin(latitude)
  const cosLat = Math.cos(latitude)
  const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat)

  // 椭球体高：赤道附近用 p/cosLat 更稳定，极地用 z/sinLat
  const height = Math.abs(cosLat) > 1e-10
    ? p / cosLat - N
    : Math.abs(z) / Math.abs(sinLat) - N * (1 - WGS84_E2)

  return {
    longitude: THREE.MathUtils.radToDeg(longitude),
    latitude: THREE.MathUtils.radToDeg(latitude),
    height,
  }
}

/**
 * 根据参考经纬度构建 ECEF → 场景局部坐标的变换矩阵（兜底方案）。
 *
 * 当没有 3D Tiles 提供变换矩阵时，以指定经纬度为原点构建局部切平面坐标系：
 * X=东，Y=上，Z=南（右手系）。
 *
 * @param {number} longitude - 参考经度（度）
 * @param {number} latitude - 参考纬度（度）
 * @param {number} [altitude=0] - 参考高程（米）
 * @returns {THREE.Matrix4}
 */
export function createEcefToSceneFallback(longitude, latitude, altitude = 0) {
  const originEcef = lonLatHeightToEcef(longitude, latitude, altitude)
  const lonRad = THREE.MathUtils.degToRad(longitude)
  const latRad = THREE.MathUtils.degToRad(latitude)

  // ENU 基向量（ECEF 系）
  const east = new THREE.Vector3(-Math.sin(lonRad), Math.cos(lonRad), 0)
  const north = new THREE.Vector3(
    -Math.sin(latRad) * Math.cos(lonRad),
    -Math.sin(latRad) * Math.sin(lonRad),
    Math.cos(latRad),
  )
  const up = new THREE.Vector3(
    Math.cos(latRad) * Math.cos(lonRad),
    Math.cos(latRad) * Math.sin(lonRad),
    Math.sin(latRad),
  )

  // 场景坐标系：X=东，Y=上，Z=南（右手系）
  const south = north.clone().negate()
  const matrix = new THREE.Matrix4().makeBasis(east, up, south)
  matrix.setPosition(originEcef)
  matrix.invert()

  return matrix
}

/**
 * 从 geoOrigin 参数构建 ECEF → 场景变换矩阵（兆底方案）。
 *
 * 通过 CGCS2000 投影坐标反算原点经纬度，再构建 ENU 切平面坐标系。
 * 当没有 3D Tiles 提供变换矩阵时使用。
 *
 * @param {Object} geoOrigin - geoOrigin 配置对象
 * @param {number} geoOrigin.centralMeridianDeg - 中央子午线经度（度）
 * @param {number} geoOrigin.offsetX - 模型原点投影东坐标（米）
 * @param {number} geoOrigin.offsetY - 模型原点投影北坐标（米）
 * @param {number} [geoOrigin.offsetZ=0] - 模型原点高程（米）
 * @returns {THREE.Matrix4}
 */
export function createEcefToSceneFromGeoInfo(geoOrigin) {
  const { longitude, latitude } = gaussKrugerInverse(
    geoOrigin.offsetX,
    geoOrigin.offsetY,
    geoOrigin.centralMeridianDeg,
  )
  return createEcefToSceneFallback(longitude, latitude, geoOrigin.offsetZ ?? 0)
}

// ========== ECEF → 场景局部坐标 ==========

/**
 * 将场景局部坐标反算为 ECEF 地心地固坐标。
 *
 * 与 ecefToScenePosition 互逆：使用 ecefToScene 矩阵的逆矩阵。
 *
 * @param {THREE.Vector3} scenePos - 场景局部空间坐标
 * @param {THREE.Matrix4} ecefToSceneMatrix - ECEF → 场景变换矩阵
 * @returns {THREE.Vector3} ECEF 坐标向量
 */
export function sceneToEcefPosition(scenePos, ecefToSceneMatrix) {
  const inverseMatrix = ecefToSceneMatrix.clone().invert()
  return scenePos.clone().applyMatrix4(inverseMatrix)
}

/**
 * 将场景世界坐标直接转换为经纬度 + 椭球体高。
 *
 * 组合 sceneToEcefPosition + ecefToLonLatHeight 的便捷方法。
 *
 * @param {THREE.Vector3} scenePos - 场景局部空间坐标（如 pick 返回的 worldPosition）
 * @param {THREE.Matrix4} ecefToSceneMatrix - ECEF → 场景变换矩阵
 * @returns {{ longitude: number, latitude: number, height: number }}
 */
export function scenePositionToLonLat(scenePos, ecefToSceneMatrix) {
  const ecef = sceneToEcefPosition(scenePos, ecefToSceneMatrix)
  return ecefToLonLatHeight(ecef)
}

/**
 * 将 ECEF 坐标转换为场景局部空间坐标
 *
 * @param {THREE.Vector3} ecef - ECEF 坐标向量
 * @param {{ matrix: THREE.Matrix4 }} reference - 场景变换参考对象
 * @returns {THREE.Vector3} 场景局部空间中的坐标向量
 */
export function ecefToScenePosition(ecef, reference) {
  return ecef.clone().applyMatrix4(reference.matrix)
}

/**
 * 将 ECEF 坐标系中的方向转换到场景局部坐标系。
 *
 * @param {THREE.Vector3} direction
 * @param {THREE.Matrix4} ecefToSceneMatrix
 * @returns {THREE.Vector3}
 */
export function ecefDirectionToScene(direction, ecefToSceneMatrix) {
  return direction.clone().transformDirection(ecefToSceneMatrix)
}

/**
 * 获取 WGS84 椭球面在指定经纬度处的外法线方向（ECEF 坐标系）。
 *
 * @param {number} longitude
 * @param {number} latitude
 * @returns {THREE.Vector3}
 */
export function lonLatToEcefUp(longitude, latitude) {
  const longitudeRad = THREE.MathUtils.degToRad(longitude)
  const latitudeRad = THREE.MathUtils.degToRad(latitude)
  const cosLatitude = Math.cos(latitudeRad)

  return new THREE.Vector3(
    cosLatitude * Math.cos(longitudeRad),
    cosLatitude * Math.sin(longitudeRad),
    Math.sin(latitudeRad),
  ).normalize()
}

// ========== 经纬度 → 场景局部坐标（组合转换）==========

/**
 * 将经纬度坐标直接转换为场景局部空间坐标
 *
 * @param {{ longitude: number, latitude: number, height?: number }} coordinate
 * @param {{ matrix: THREE.Matrix4 }} reference
 * @returns {THREE.Vector3}
 */
export function lonLatToScenePosition(coordinate, reference) {
  const ecef = lonLatHeightToEcef(coordinate.longitude, coordinate.latitude, coordinate.height ?? 0)
  return ecefToScenePosition(ecef, reference)
}

// ========== CGCS2000 高斯-克吕格投影 ==========

/**
 * 高斯-克吕格投影反算：CGCS2000（GRS80 椭球）平面坐标 → 经纬度（度）。
 *
 * @param {number} easting - 东坐标（米，含 500000 假东）
 * @param {number} northing - 北坐标（米）
 * @param {number} centralMeridianDeg - 中央子午线经度（度）
 * @returns {{ longitude: number, latitude: number }}
 */
export function gaussKrugerInverse(easting, northing, centralMeridianDeg) {
  const a = 6378137 // CGCS2000 / GRS80 长半轴
  const f = 1 / 298.257222101 // GRS80 扁率
  const e2 = f * (2 - f)
  const e4 = e2 * e2
  const e6 = e2 * e2 * e2
  const ep2 = e2 / (1 - e2)

  const x = easting - 500000 // 假东 500000
  const y = northing // 假北 0
  const k0 = 1

  // 底点纬度（footprint latitude）
  const m = y / k0
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2))
  const mu = m / (a * (1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256))
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu)

  const sinPhi1 = Math.sin(phi1)
  const cosPhi1 = Math.cos(phi1)
  const tanPhi1 = Math.tan(phi1)
  const c1 = ep2 * cosPhi1 * cosPhi1
  const t1 = tanPhi1 * tanPhi1
  const n1 = a / Math.sqrt(1 - e2 * sinPhi1 * sinPhi1)
  const r1 = (a * (1 - e2)) / (1 - e2 * sinPhi1 * sinPhi1) ** 1.5
  const d = x / (n1 * k0)

  const latitude =
    phi1 -
    ((n1 * tanPhi1) / r1) *
      (d ** 2 / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * d ** 6) / 720)

  const longitude =
    THREE.MathUtils.degToRad(centralMeridianDeg) +
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * d ** 5) / 120) /
      cosPhi1

  return {
    longitude: THREE.MathUtils.radToDeg(longitude),
    latitude: THREE.MathUtils.radToDeg(latitude),
  }
}

/**
 * 高斯-克吕格投影正算：CGCS2000（GRS80 椭球）经纬度 → 平面坐标（含 500000 假东）。
 *
 * @param {number} longitude - 经度（度）
 * @param {number} latitude - 纬度（度）
 * @param {number} centralMeridianDeg - 中央子午线经度（度）
 * @returns {{ easting: number, northing: number }}
 */
export function gaussKrugerForward(longitude, latitude, centralMeridianDeg) {
  const a = 6378137
  const f = 1 / 298.257222101
  const e2 = f * (2 - f)
  const e4 = e2 * e2
  const e6 = e2 * e2 * e2
  const ep2 = e2 / (1 - e2)

  const lon0 = THREE.MathUtils.degToRad(centralMeridianDeg)
  const lon = THREE.MathUtils.degToRad(longitude)
  const lat = THREE.MathUtils.degToRad(latitude)

  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const tanLat = Math.tan(lat)
  const n = a / Math.sqrt(1 - e2 * sinLat * sinLat)
  const t = tanLat * tanLat
  const c = ep2 * cosLat * cosLat
  const dl = lon - lon0
  const aCoeff = dl * cosLat

  // 子午线弧长
  const m =
    a *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * lat -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * lat) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * lat) -
      ((35 * e6) / 3072) * Math.sin(6 * lat))

  const easting =
    500000 +
    n *
      (aCoeff +
        ((1 - t + c) * aCoeff ** 3) / 6 +
        ((5 - 18 * t + t * t + 72 * c - 58 * ep2) * aCoeff ** 5) / 120)
  const northing =
    m +
    n *
      tanLat *
      (aCoeff ** 2 / 2 +
        ((5 - t + 9 * c + 4 * c * c) * aCoeff ** 4) / 24 +
        ((61 - 58 * t + t * t + 600 * c - 330 * ep2) * aCoeff ** 6) / 720)

  return { easting, northing }
}

// ========== 模型地理配准（georeferencing）==========

/**
 * 方向角 → 模型局部旋转矩阵（绕模型自身竖直轴 = 局部 +Y）。
 *
 * 前提：局部基必须是**右手系** (东, 上, 南)，行列式 +1。
 *
 * 这一点是硬约束，不能为了"让 Z 指向北"而改动：
 * 若基矩阵行列式为 -1，整个配准矩阵就是**反向变换**，模型会被镜像
 * （分解后 scale = [-1, 1, 1]），而拖拽出来的姿态是正常旋转（det=+1），
 * 两者永远不可能重合 —— 表现为"回填参数后模型左右完全反了"，
 * 而且任何 5 个参数都复现不出来，因为参数里没有镜像这个自由度。
 *
 * 若确实需要把 Z 轴定义成北，正确做法是镜像**模型自身**（加载时对 wrapper
 * 做 scale.z = -1 之类），而不是镜像世界映射。
 *
 * @param {number} [headingDeg=0] - 方向角（度）
 * @returns {THREE.Matrix4}
 */
export function createHeadingMatrix(headingDeg) {
  const deg = Number(headingDeg)
  return new THREE.Matrix4().makeRotationY(
    THREE.MathUtils.degToRad(Number.isFinite(deg) ? deg : 0),
  )
}

/**
 * 构建「GLB 局部坐标 → 场景局部坐标」的地理配准矩阵。
 *
 * 约定（本项目已确认）：模型 x→东、y→高程、z→南，右手系（det = +1）。
 *
 * 模型位置与朝向完全由 centralMeridianDeg + offsetX/Y/Z + headingDeg 决定：
 *   matrix = ecefToScene · T(原点 ECEF) · Basis(东, 上, 南) · Ry(headingDeg)
 * 与模型当前位姿无关，因此同一组参数重复应用结果相同（幂等），
 * 「拖拽得到参数 → 保存 → 重开场景回填」可以精确复现。
 *
 * @param {Object} params - 地理配准参数
 * @param {number} params.centralMeridianDeg - 高斯-克吕格中央子午线经度（度）
 * @param {number} params.offsetX - 模型原点对应的平面东坐标（米）
 * @param {number} params.offsetY - 模型原点对应的平面北坐标（米）
 * @param {number} params.offsetZ - 模型原点对应的高程（米）
 * @param {number} [params.headingDeg=0] - 绕模型自身竖直轴的方向角（度）
 * @param {THREE.Matrix4} ecefToScene - 场景变换矩阵（ECEF → 场景局部坐标）
 * @returns {THREE.Matrix4}
 */
export function createGeoReferenceMatrix(params, ecefToScene) {
  const { longitude, latitude } = gaussKrugerInverse(
    params.offsetX,
    params.offsetY,
    params.centralMeridianDeg,
  )
  const originEcef = lonLatHeightToEcef(longitude, latitude, params.offsetZ)

  // ENU 基向量（ECEF 系）
  const lonRad = THREE.MathUtils.degToRad(longitude)
  const latRad = THREE.MathUtils.degToRad(latitude)
  const east = new THREE.Vector3(-Math.sin(lonRad), Math.cos(lonRad), 0)
  const north = new THREE.Vector3(
    -Math.sin(latRad) * Math.cos(lonRad),
    -Math.sin(latRad) * Math.sin(lonRad),
    Math.cos(latRad),
  )
  const up = new THREE.Vector3(
    Math.cos(latRad) * Math.cos(lonRad),
    Math.cos(latRad) * Math.sin(lonRad),
    Math.sin(latRad),
  )

  // GLB 局部 (x, y, z) → ECEF：列 = [东, 上, 南]，右手系（东 × 上 = 南，det = +1）
  const south = north.clone().negate()
  const localToEcef = new THREE.Matrix4().makeBasis(east, up, south)

  // 方向角：绕模型自身竖直轴旋转（符号约定见 createHeadingMatrix）
  localToEcef.multiply(createHeadingMatrix(params.headingDeg))

  localToEcef.setPosition(originEcef)

  return new THREE.Matrix4().multiplyMatrices(ecefToScene, localToEcef)
}

/**
 * 用已知公共点反算地理配准参数（ECEF 系最小二乘）。
 *
 * 配准参数是完整的绝对定位参数：centralMeridianDeg / offsetX / offsetY / offsetZ，
 * 通过 createGeoReferenceMatrix 的约定（局部 x=东、y=上、z=南）把模型放到场景里。
 * 输入控制点坐标即可反算出这四个参数，应用后模型严格落在控制点上。
 *
 * 注意：不能直接按格网公式 offsetX = E - x、offsetY = N + z 求平均 ——
 * 真实配准是按「原点处的 ENU 基」映射局部坐标的，模型原点与构件相距较远时，
 * 格网方向与 ENU 方向差一个子午线收敛角，会带来十几米的系统偏差。
 * 这里直接用 createGeoReferenceMatrix 的真实映射做 Gauss-Newton 平差。
 *
 * @param {Array<{ local: {x:number,y:number,z:number}, real: {longitude:number,latitude:number,height:number} }>} anchors
 *   公共点列表，local = 模型局部坐标，real = 真实经纬度 + 高程
 * @param {number} centralMeridianDeg - 高斯-克吕格中央子午线（度）
 * @returns {Object & { residuals: Array<{dx:number,dy:number,dz:number}> }}
 *   可直接用于 createGeoReferenceMatrix 的配准参数，附加各点残差（东/北/高，米）
 */
export function calibrateGeoReferenceFromMultipleAnchors(
  anchors,
  centralMeridianDeg,
) {
  if (!Array.isArray(anchors) || anchors.length < 1) {
    throw new Error('至少需要 1 个公共点')
  }

  // 初值：格网公式（与真实解只差子午线收敛角引起的十几米，足够收敛）
  let sumOX = 0, sumOY = 0, sumOZ = 0
  for (const { local, real } of anchors) {
    const { easting, northing } = gaussKrugerForward(
      real.longitude,
      real.latitude,
      centralMeridianDeg,
    )
    sumOX += easting - local.x
    // 局部 z 指向南：点的北坐标 = offsetY - z，故初值取 N + z
    sumOY += northing + local.z
    sumOZ += real.height - local.y
  }
  const n = anchors.length
  const params = {
    centralMeridianDeg,
    offsetX: sumOX / n,
    offsetY: sumOY / n,
    offsetZ: sumOZ / n,
  }

  const targets = anchors.map(({ real }) =>
    lonLatHeightToEcef(real.longitude, real.latitude, real.height),
  )
  const identity = new THREE.Matrix4()

  // 局部坐标 → ECEF 预测
  const predict = (p, local) =>
    new THREE.Vector3(local.x, local.y, local.z).applyMatrix4(
      createGeoReferenceMatrix(p, identity),
    )

  // 残差向量：每个公共点 3 个分量（ECEF x/y/z）
  const residualVector = (p) => {
    const r = []
    anchors.forEach(({ local }, i) => {
      const q = predict(p, local)
      r.push(q.x - targets[i].x, q.y - targets[i].y, q.z - targets[i].z)
    })
    return r
  }

  const keys = ['offsetX', 'offsetY', 'offsetZ']
  const eps = 1e-3
  for (let iter = 0; iter < 50; iter++) {
    const r = residualVector(params)

    // 数值雅可比（3 列）
    const cols = keys.map((key) => {
      const p2 = { ...params, [key]: params[key] + eps }
      const r2 = residualVector(p2)
      return r2.map((v, i) => (v - r[i]) / eps)
    })

    // 法方程 JᵀJ·Δ = -Jᵀr
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    const b = [0, 0, 0]
    for (let i = 0; i < r.length; i++) {
      for (let j = 0; j < 3; j++) {
        b[j] -= cols[j][i] * r[i]
        for (let k = 0; k < 3; k++) A[j][k] += cols[j][i] * cols[k][i]
      }
    }
    const det3 = (m) =>
      m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
      m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
      m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    const det = det3(A)
    if (Math.abs(det) < 1e-12) break // 退化（如全部公共点重合），保留初值
    const delta = [0, 1, 2].map((c) => {
      const m = A.map((row, ri) => row.map((v, ci) => (ci === c ? b[ri] : v)))
      return det3(m) / det
    })
    params.offsetX += delta[0]
    params.offsetY += delta[1]
    params.offsetZ += delta[2]
    if (Math.hypot(delta[0], delta[1], delta[2]) < 1e-6) break
  }

  // 各点残差投影到该点 ENU，得到东/北/高偏差
  const residuals = anchors.map(({ local, real }, i) => {
    const r = predict(params, local).sub(targets[i])
    const lon = THREE.MathUtils.degToRad(real.longitude)
    const lat = THREE.MathUtils.degToRad(real.latitude)
    const cosLon = Math.cos(lon), sinLon = Math.sin(lon)
    const cosLat = Math.cos(lat), sinLat = Math.sin(lat)
    return {
      dx: -sinLon * r.x + cosLon * r.y,
      dy: -sinLat * cosLon * r.x - sinLat * sinLon * r.y + cosLat * r.z,
      dz: cosLat * cosLon * r.x + cosLat * sinLon * r.y + sinLat * r.z,
    }
  })

  return {
    centralMeridianDeg,
    offsetX: params.offsetX,
    offsetY: params.offsetY,
    offsetZ: params.offsetZ,
    residuals,
  }
}
