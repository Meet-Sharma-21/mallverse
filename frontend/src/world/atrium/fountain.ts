import {
  BufferGeometry, CatmullRomCurve3, CylinderGeometry, DoubleSide, Float32BufferAttribute,
  Group, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshPhysicalMaterial,
  MeshStandardMaterial, Quaternion, RingGeometry, ShaderMaterial, TorusGeometry,
  TubeGeometry, Vector2, Vector3, type Texture,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createAtriumMaterial, type Finish } from './materials'

export type FountainResult = {
  group: Group
  update: (elapsedSeconds: number) => void
  dispose: () => void
}

function makeLathe(points: readonly [number, number][], segments: number, uvScale = 1) {
  const vecs = points.map(([r, y]) => new Vector2(r, y))
  const geo = new LatheGeometry(vecs, segments)
  geo.computeVertexNormals()

  const pos = geo.getAttribute('position')
  const norm = geo.getAttribute('normal')
  const uv = geo.getAttribute('uv')
  const vDist = [0]
  let rSum = 0
  for (let i = 0; i < points.length; i++) {
    rSum += points[i][0]
    if (i > 0) {
      const dr = points[i][0] - points[i - 1][0]
      const dy = points[i][1] - points[i - 1][1]
      vDist.push(vDist[i - 1] + Math.hypot(dr, dy))
    }
  }
  const rAvg = Math.max(0.25, rSum / points.length)
  // Snap circumferential UV repeats to an integer so marble veins wrap seamlessly across theta = 0 / 2pi.
  const turns = Math.max(1, Math.round((Math.PI * 2 * rAvg) / uvScale))
  const stride = points.length
  for (let s = 0; s <= segments; s++) {
    const frac = s / segments
    for (let p = 0; p < stride; p++) {
      const idx = s * stride + p
      if (idx >= pos.count) continue
      uv.setXY(idx, frac * turns, vDist[p] / uvScale)
    }
  }
  // Average normals along the closed seam (s = 0 and s = segments) to eliminate any lighting crease.
  for (let p = 0; p < stride; p++) {
    const i0 = p
    const i1 = segments * stride + p
    if (i1 < norm.count) {
      const nx = norm.getX(i0) + norm.getX(i1)
      const ny = norm.getY(i0) + norm.getY(i1)
      const nz = norm.getZ(i0) + norm.getZ(i1)
      const len = Math.hypot(nx, ny, nz) || 1
      norm.setXYZ(i0, nx / len, ny / len, nz / len)
      norm.setXYZ(i1, nx / len, ny / len, nz / len)
    }
  }
  norm.needsUpdate = true
  uv.needsUpdate = true
  return geo
}

function makeSubmergedRingGeo(rInner: number, rOuter: number, segments: number, uvScale = 2.6) {
  const geo = new RingGeometry(rInner, rOuter, segments, 1)
  geo.rotateX(-Math.PI / 2)
  const pos = geo.getAttribute('position')
  const uv = geo.getAttribute('uv')
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) / uvScale, pos.getZ(i) / uvScale)
  }
  uv.needsUpdate = true
  return geo
}

function createAnimatedWaterMaterial(uTime: { value: number }) {
  const material = new MeshPhysicalMaterial({
    color: '#dcebeb',
    roughness: 0.035,
    metalness: 0.02,
    ior: 1.333,
    reflectivity: 0.92,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.75,
    transparent: true,
    depthWrite: false,
    opacity: 0.34,
  })

  material.onBeforeCompile = shader => {
    shader.uniforms.uWaterTime = uTime

    shader.vertexShader = 'varying vec3 vWaterWorldPos;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
        #include <begin_vertex>
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vWaterWorldPos = wPos.xyz;
      `,
    )

    shader.fragmentShader = 'varying vec3 vWaterWorldPos;\nuniform float uWaterTime;\n' + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `
      #include <normal_fragment_maps>
      vec2 wp = vWaterWorldPos.xz;
      float r = length(wp);
      float a = atan(wp.y, wp.x);
      vec2 radialDir = r > 0.001 ? wp / r : vec2(1.0, 0.0);
      vec2 tangentDir = vec2(-radialDir.y, radialDir.x);

      float ringWave1 = cos((r - 1.88) * 18.0 - uWaterTime * 4.2) * exp(-abs(r - 1.88) * 1.15);
      float ringWave2 = cos((r - 1.63) * 22.0 - uWaterTime * 4.8) * exp(-abs(r - 1.63) * 1.6);
      float capWave1 = cos(dot(wp, vec2(4.3, 3.1)) + uWaterTime * 2.1);
      float capWave2 = cos(dot(wp, vec2(-3.7, 5.2)) - uWaterTime * 1.7);
      float jetSectors = cos(a * 16.0) * exp(-abs(r - 1.88) * 2.8) * sin(uWaterTime * 5.0 + a * 4.0);

      vec3 worldPerturb = vec3(
        radialDir.x * (ringWave1 * 0.055 + ringWave2 * 0.045) + tangentDir.x * jetSectors * 0.03 + capWave1 * 0.018 - capWave2 * 0.015,
        0.0,
        radialDir.y * (ringWave1 * 0.055 + ringWave2 * 0.045) + tangentDir.y * jetSectors * 0.03 + capWave2 * 0.018 + capWave1 * 0.015
      );
      vec3 viewPerturb = normalize((viewMatrix * vec4(worldPerturb, 0.0)).xyz + vec3(0.0, 0.0, 1e-5)) * length(worldPerturb);
      normal = normalize(normal + viewPerturb);
    `)

    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      float wr = length(vWaterWorldPos.xz);
      float wa = atan(vWaterWorldPos.z, vWaterWorldPos.x);
      float jetPulse = 0.65 + 0.35 * sin(uWaterTime * 4.6 + wa * 8.0);
      float impactFoam = exp(-pow((wr - 1.88) * 5.5, 2.0)) * (0.45 + 0.55 * pow(0.5 + 0.5 * cos(wa * 16.0), 4.0)) * jetPulse;
      float curtainFoam = exp(-pow((wr - 1.63) * 7.5, 2.0)) * 0.55;
      float foam = clamp(impactFoam + curtainFoam, 0.0, 0.68);

      vec3 sight = normalize(vViewPosition);
      float fresnel = pow(1.0 - clamp(dot(normal, sight), 0.0, 1.0), 3.2);
      diffuseColor.a = clamp(mix(0.24, 0.86, fresnel) + foam * 0.42, 0.22, 0.92);

      vec3 specTerm = max(outgoingLight - totalDiffuse, vec3(0.0));
      vec3 foamLight = vec3(0.96, 0.94, 0.90) * foam * 0.55;
      outgoingLight = mix(totalDiffuse * 0.65, vec3(0.95, 0.94, 0.91), foam * 0.65)
        + foamLight + specTerm / max(diffuseColor.a, 0.24);
      #include <opaque_fragment>
    `)
  }
  material.customProgramCacheKey = () => 'atrium-fountain-water-v1'
  return material
}

function createJetStreamMaterial(uTime: { value: number }, speed: number, baseAlpha = 0.62) {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      uWaterTime: uTime,
      uSpeed: { value: speed },
      uBaseAlpha: { value: baseAlpha },
    },
    vertexShader: `
      varying vec2 vJetUv;
      varying float vPhase;
      varying vec3 vViewNorm;
      varying vec3 vViewPos;
      void main() {
        vJetUv = uv;
        #ifdef USE_INSTANCING
          vPhase = float(gl_InstanceID) * 0.37;
          vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vViewNorm = normalize(normalMatrix * mat3(instanceMatrix) * normal);
        #else
          vPhase = 0.0;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewNorm = normalize(normalMatrix * normal);
        #endif
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uWaterTime;
      uniform float uSpeed;
      uniform float uBaseAlpha;
      varying vec2 vJetUv;
      varying float vPhase;
      varying vec3 vViewNorm;
      varying vec3 vViewPos;
      void main() {
        float t = vJetUv.x;
        float flow1 = sin((t * 14.0 - uWaterTime * uSpeed + vPhase * 6.28) * 3.14159);
        float flow2 = cos((t * 24.0 - uWaterTime * uSpeed * 1.35 + vJetUv.y * 6.28) * 3.14159);
        float droplets = smoothstep(-0.2, 0.85, flow1 * 0.6 + flow2 * 0.4);
        float tipFade = smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.76, 1.0, t) * 0.55);
        float fresnel = pow(1.0 - clamp(dot(abs(vViewNorm), normalize(vViewPos)), 0.0, 1.0), 1.8);
        vec3 waterCol = mix(vec3(0.84, 0.89, 0.90), vec3(1.15, 1.12, 1.06), droplets * 0.55 + fresnel * 0.45);
        float alpha = uBaseAlpha * tipFade * (0.45 + 0.55 * droplets) * (0.72 + 0.45 * fresnel);
        gl_FragColor = vec4(waterCol, clamp(alpha, 0.0, 0.85));
      }
    `,
  })
}

function createSplashRingMaterial(uTime: { value: number }) {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: { uWaterTime: uTime },
    vertexShader: `
      varying vec2 vUv;
      varying float vId;
      void main() {
        vUv = uv;
        vId = float(gl_InstanceID);
        vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uWaterTime;
      varying vec2 vUv;
      varying float vId;
      void main() {
        vec2 c = vUv - 0.5;
        float d = length(c) * 2.0;
        float a = atan(c.y, c.x);
        float phase = fract(uWaterTime * 1.15 + vId * 0.23);
        float ring = exp(-pow((d - (0.30 + phase * 0.55)) * 7.0, 2.0));
        float breakup = 0.55 + 0.45 * sin(a * 9.0 + uWaterTime * 4.0 + vId);
        float alpha = ring * breakup * (1.0 - phase) * 0.48 * smoothstep(1.0, 0.72, d);
        gl_FragColor = vec4(0.96, 0.96, 0.94, alpha);
      }
    `,
  })
}

export function buildFountain(
  planLighting: Texture,
  materials: Map<string, { finish: Finish; material: MeshStandardMaterial }>,
): FountainResult {
  const group = new Group()
  group.name = 'Central atrium fountain'

  const uTime = { value: 0 }
  const geometries: BufferGeometry[] = []
  const localMaterials: (MeshStandardMaterial | ShaderMaterial)[] = []
  const instancedMeshes: InstancedMesh[] = []

  const calacattaMat = createAtriumMaterial('marble', 'surface', planLighting, undefined, { medallionOnly: true })
  const emperadorMat = createAtriumMaterial('emperador', 'surface', planLighting, undefined, { medallionOnly: true })
  const underwaterCalacatta = createAtriumMaterial('marble', 'surface', planLighting, undefined, { medallionOnly: true, underwater: { uTime } })
  const underwaterEmperador = createAtriumMaterial('emperador', 'surface', planLighting, undefined, { medallionOnly: true, underwater: { uTime } })
  const pearlMat = createAtriumMaterial('pearl', 'surface', planLighting)
  const champagneMat = createAtriumMaterial('champagne', 'surface', planLighting)
  const diffuserMat = createAtriumMaterial('diffuser', 'surface', planLighting)

  materials.set('marble:fountain', { finish: 'marble', material: calacattaMat })
  materials.set('emperador:fountain', { finish: 'emperador', material: emperadorMat })
  materials.set('marble:fountain-submerged', { finish: 'marble', material: underwaterCalacatta })
  materials.set('emperador:fountain-submerged', { finish: 'emperador', material: underwaterEmperador })
  materials.set('pearl:fountain', { finish: 'pearl', material: pearlMat })
  materials.set('champagne:fountain', { finish: 'champagne', material: champagneMat })
  materials.set('diffuser:fountain', { finish: 'diffuser', material: diffuserMat })

  // 1. Stepped Emperador outer plinth (r = 3.70..4.10 m, Y = 0..0.22 m)
  const plinthGeo = makeLathe([
    [4.10, 0.00], [4.10, 0.11], [3.95, 0.12], [3.95, 0.22], [3.70, 0.22],
  ], 64, 3.2)
  geometries.push(plinthGeo)
  const plinthMesh = new Mesh(plinthGeo, emperadorMat)
  plinthMesh.name = 'fountain outer plinth'
  plinthMesh.castShadow = true
  plinthMesh.receiveShadow = true
  group.add(plinthMesh)

  // 2. Carved Calacatta basin coping rim & inner basin wall (r = 3.30..3.90 m, Y = 0.14..0.56 m)
  const copingGeo = makeLathe([
    [3.88, 0.22], [3.90, 0.25], [3.90, 0.44], [3.85, 0.54], [3.78, 0.56],
    [3.42, 0.56], [3.34, 0.53], [3.31, 0.47], [3.31, 0.14],
  ], 64, 3.2)
  geometries.push(copingGeo)
  const copingMesh = new Mesh(copingGeo, calacattaMat)
  copingMesh.name = 'fountain coping rim'
  copingMesh.castShadow = true
  copingMesh.receiveShadow = true
  group.add(copingMesh)

  // 3. Submerged carved stone basin floor (Calacatta inner/outer merged + Emperador inlay ring at Y = 0.14)
  const innerFloorA = makeSubmergedRingGeo(1.22, 2.05, 56, 2.8)
  innerFloorA.translate(0, 0.14, 0)
  const innerFloorC = makeSubmergedRingGeo(2.60, 3.32, 56, 2.8)
  innerFloorC.translate(0, 0.14, 0)
  const submergedCalacattaGeo = mergeGeometries([innerFloorA, innerFloorC])
  innerFloorA.dispose()
  innerFloorC.dispose()
  const innerFloorB = makeSubmergedRingGeo(2.05, 2.60, 56, 2.8)
  innerFloorB.translate(0, 0.14, 0)
  geometries.push(submergedCalacattaGeo, innerFloorB)

  const basinCalacatta = new Mesh(submergedCalacattaGeo, underwaterCalacatta)
  basinCalacatta.name = 'fountain submerged Calacatta floor'
  const basinEmperador = new Mesh(innerFloorB, underwaterEmperador)
  basinEmperador.name = 'fountain submerged Emperador ring'
  basinCalacatta.receiveShadow = basinEmperador.receiveShadow = true
  group.add(basinCalacatta, basinEmperador)

  // 4. Sculptural centrepiece: concave Emperador pedestal, cantilevered Calacatta spill bowl, fluted pearl spire
  const pedestalGeo = makeLathe([
    [1.24, 0.14], [1.22, 0.24], [1.06, 0.46], [0.88, 0.78], [0.92, 1.06], [1.02, 1.18],
  ], 56, 2.4)
  const bowlGeo = makeLathe([
    [1.00, 1.18], [1.34, 1.28], [1.58, 1.42], [1.66, 1.52],
    [1.62, 1.54], [1.54, 1.50], [1.20, 1.38], [0.46, 1.34],
  ], 56, 2.4)
  const spireGeo = makeLathe([
    [0.48, 1.34], [0.42, 1.62], [0.32, 2.05], [0.22, 2.48], [0.15, 2.86], [0.00, 2.88],
  ], 48, 2.2)
  geometries.push(pedestalGeo, bowlGeo, spireGeo)

  const pedestalMesh = new Mesh(pedestalGeo, emperadorMat)
  pedestalMesh.name = 'fountain sculptural pedestal'
  const bowlMesh = new Mesh(bowlGeo, calacattaMat)
  bowlMesh.name = 'fountain upper spill bowl'
  const spireMesh = new Mesh(spireGeo, pearlMat)
  spireMesh.name = 'fountain central spire'
  pedestalMesh.castShadow = bowlMesh.castShadow = spireMesh.castShadow = true
  pedestalMesh.receiveShadow = bowlMesh.receiveShadow = spireMesh.receiveShadow = true
  group.add(pedestalMesh, bowlMesh, spireMesh)

  // 5. Merged brushed champagne trim collars & 16 instanced brass jet nozzles
  const trimParts = ([
    [3.91, 0.022, 0.23],
    [3.32, 0.018, 0.48],
    [1.25, 0.024, 0.17],
    [1.66, 0.020, 1.52],
    [0.33, 0.018, 2.05],
    [0.16, 0.022, 2.85],
  ] as const).map(([radius, tube, y]) => {
    const g = new TorusGeometry(radius, tube, 10, 64)
    g.rotateX(Math.PI / 2)
    g.translate(0, y, 0)
    return g
  })
  const trimMerged = mergeGeometries(trimParts)
  for (const g of trimParts) g.dispose()
  geometries.push(trimMerged)
  const trimMesh = new Mesh(trimMerged, champagneMat)
  trimMesh.name = 'fountain champagne collars'
  group.add(trimMesh)

  const nozzleGeo = new CylinderGeometry(0.024, 0.038, 0.14, 12)
  geometries.push(nozzleGeo)
  const nozzleCount = 16
  const nozzles = new InstancedMesh(nozzleGeo, champagneMat, nozzleCount)
  instancedMeshes.push(nozzles)
  nozzles.name = 'fountain brass nozzles'
  const dummyMat = new Matrix4()
  const quat = new Quaternion()
  const posVec = new Vector3()
  const scaleVec = new Vector3(1, 1, 1)
  const upVec = new Vector3(0, 1, 0)
  const aimDir = new Vector3()
  for (let i = 0; i < nozzleCount; i++) {
    const angle = (i / nozzleCount) * Math.PI * 2
    const cx = Math.cos(angle), cz = Math.sin(angle)
    posVec.set(cx * 2.90, 0.43, cz * 2.90)
    aimDir.set(-cx * 0.28, 1.0, -cz * 0.28).normalize()
    quat.setFromUnitVectors(upVec, aimDir)
    dummyMat.compose(posVec, quat, scaleVec)
    nozzles.setMatrixAt(i, dummyMat)
  }
  nozzles.computeBoundingSphere()
  group.add(nozzles)

  // 6. Merged warm underwater LED cove strips (hidden beneath coping lip & pedestal base)
  const ledParts = ([[3.26, 0.34], [1.28, 0.20]] as const).map(([radius, y]) => {
    const g = new TorusGeometry(radius, 0.022, 8, 56)
    g.rotateX(Math.PI / 2)
    g.translate(0, y, 0)
    return g
  })
  const ledMerged = mergeGeometries(ledParts)
  for (const g of ledParts) g.dispose()
  geometries.push(ledMerged)
  const ledMesh = new Mesh(ledMerged, diffuserMat)
  ledMesh.name = 'fountain underwater cove lights'
  group.add(ledMesh)

  // 7. Animated water surfaces (lower pool & upper cantilevered spill bowl)
  const waterMat = createAnimatedWaterMaterial(uTime)
  localMaterials.push(waterMat)

  const lowerWaterGeo = new RingGeometry(1.06, 3.31, 64, 14)
  lowerWaterGeo.rotateX(-Math.PI / 2)
  lowerWaterGeo.translate(0, 0.44, 0)
  const upperWaterGeo = new RingGeometry(0.41, 1.54, 48, 6)
  upperWaterGeo.rotateX(-Math.PI / 2)
  upperWaterGeo.translate(0, 1.48, 0)
  geometries.push(lowerWaterGeo, upperWaterGeo)

  const lowerWater = new Mesh(lowerWaterGeo, waterMat)
  lowerWater.name = 'fountain lower water surface'
  lowerWater.receiveShadow = true
  const upperWater = new Mesh(upperWaterGeo, waterMat)
  upperWater.name = 'fountain upper water surface'
  upperWater.receiveShadow = true
  group.add(lowerWater, upperWater)

  // 8. Coordinated parabolic outer arcing water jets (16 jets: r = 2.90 -> 1.88, crest Y = 1.48)
  const outerArcPoints: Vector3[] = []
  for (let s = 0; s <= 18; s++) {
    const t = s / 18
    outerArcPoints.push(new Vector3(2.90 - 1.02 * t, 0.47 + 4.10 * t - 4.15 * t * t, 0))
  }
  const outerJetGeo = new TubeGeometry(new CatmullRomCurve3(outerArcPoints), 22, 0.022, 8, false)
  geometries.push(outerJetGeo)
  const outerJetMat = createJetStreamMaterial(uTime, 1.8, 0.64)
  localMaterials.push(outerJetMat)
  const outerJets = new InstancedMesh(outerJetGeo, outerJetMat, nozzleCount)
  instancedMeshes.push(outerJets)
  outerJets.name = 'fountain outer water jets'
  for (let i = 0; i < nozzleCount; i++) {
    const angle = (i / nozzleCount) * Math.PI * 2
    quat.setFromAxisAngle(upVec, angle)
    dummyMat.compose(new Vector3(0, 0, 0), quat, scaleVec)
    outerJets.setMatrixAt(i, dummyMat)
  }
  outerJets.computeBoundingSphere()
  group.add(outerJets)

  // 9. Upper crown cascade arcs (8 jets: r = 0.14, Y = 2.88 -> r = 1.12, Y = 1.47, crest Y = 3.24)
  const crownCount = 8
  const crownArcPoints: Vector3[] = []
  for (let s = 0; s <= 16; s++) {
    const t = s / 16
    crownArcPoints.push(new Vector3(0.14 + 0.98 * t, 2.88 + 1.48 * t - 2.89 * t * t, 0))
  }
  const crownJetGeo = new TubeGeometry(new CatmullRomCurve3(crownArcPoints), 18, 0.016, 7, false)
  geometries.push(crownJetGeo)
  const crownJets = new InstancedMesh(crownJetGeo, outerJetMat, crownCount)
  instancedMeshes.push(crownJets)
  crownJets.name = 'fountain crown water jets'
  for (let i = 0; i < crownCount; i++) {
    const angle = (i / crownCount) * Math.PI * 2 + Math.PI / 8
    quat.setFromAxisAngle(upVec, angle)
    dummyMat.compose(new Vector3(0, 0, 0), quat, scaleVec)
    crownJets.setMatrixAt(i, dummyMat)
  }
  crownJets.computeBoundingSphere()
  group.add(crownJets)

  // 10. Delicate central spire crest arcs (6 fine vertical plumes arcing from crown nozzle)
  const plumeCount = 6
  const plumeArcPoints: Vector3[] = []
  for (let s = 0; s <= 14; s++) {
    const t = s / 14
    plumeArcPoints.push(new Vector3(0.03 + 0.24 * t, 2.88 + 2.15 * t - 3.05 * t * t, 0))
  }
  const plumeJetGeo = new TubeGeometry(new CatmullRomCurve3(plumeArcPoints), 14, 0.011, 6, false)
  geometries.push(plumeJetGeo)
  const plumeJets = new InstancedMesh(plumeJetGeo, outerJetMat, plumeCount)
  instancedMeshes.push(plumeJets)
  plumeJets.name = 'fountain central crown plume'
  for (let i = 0; i < plumeCount; i++) {
    const angle = (i / plumeCount) * Math.PI * 2
    quat.setFromAxisAngle(upVec, angle)
    dummyMat.compose(new Vector3(0, 0, 0), quat, scaleVec)
    plumeJets.setMatrixAt(i, dummyMat)
  }
  plumeJets.computeBoundingSphere()
  group.add(plumeJets)

  // 11. Upper bowl overflow water veil
  const curtainGeo = new CylinderGeometry(1.65, 1.62, 1.07, 64, 8, true)
  curtainGeo.translate(0, 0.97, 0)
  const cUv = curtainGeo.getAttribute('uv')
  for (let i = 0; i < cUv.count; i++) {
    const u = cUv.getX(i), v = cUv.getY(i)
    cUv.setXY(i, 1 - v, u * 4)
  }
  cUv.needsUpdate = true
  geometries.push(curtainGeo)

  const curtainMat = createJetStreamMaterial(uTime, 2.2, 0.36)
  localMaterials.push(curtainMat)
  const curtainMesh = new Mesh(curtainGeo, curtainMat)
  curtainMesh.name = 'fountain overflow water curtain'
  group.add(curtainMesh)

  // 12. Subtle aerated splash rings where outer jets strike the pool (r = 1.88, Y = 0.452)
  const splashGeo = new BufferGeometry()
  splashGeo.setAttribute('position', new Float32BufferAttribute([
    -0.28, 0, -0.28, -0.28, 0, 0.28, 0.28, 0, -0.28,
    -0.28, 0, 0.28, 0.28, 0, 0.28, 0.28, 0, -0.28,
  ], 3))
  splashGeo.setAttribute('uv', new Float32BufferAttribute([
    0, 0, 0, 1, 1, 0,
    0, 1, 1, 1, 1, 0,
  ], 2))
  splashGeo.computeVertexNormals()
  geometries.push(splashGeo)

  const splashMat = createSplashRingMaterial(uTime)
  localMaterials.push(splashMat)
  const splashes = new InstancedMesh(splashGeo, splashMat, nozzleCount)
  instancedMeshes.push(splashes)
  splashes.name = 'fountain water splashes'
  quat.identity()
  for (let i = 0; i < nozzleCount; i++) {
    const angle = (i / nozzleCount) * Math.PI * 2
    posVec.set(Math.cos(angle) * 1.88, 0.452, Math.sin(angle) * 1.88)
    dummyMat.compose(posVec, quat, scaleVec)
    splashes.setMatrixAt(i, dummyMat)
  }
  splashes.computeBoundingSphere()
  group.add(splashes)

  return {
    group,
    update(elapsedSeconds: number) {
      uTime.value = elapsedSeconds
    },
    dispose() {
      for (const m of instancedMeshes) m.dispose()
      for (const g of geometries) g.dispose()
      for (const m of localMaterials) m.dispose()
    },
  }
}
