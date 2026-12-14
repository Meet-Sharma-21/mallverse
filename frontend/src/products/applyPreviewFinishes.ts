import { CanvasTexture, Matrix3, Mesh, MeshStandardMaterial, SRGBColorSpace, Vector2, Vector3, type Group, type Material, type Texture } from 'three'

type Screen = 'phone' | 'laptop' | 'tv' | 'monitor'
type ScreenSpec = { kind: Screen; mesh?: string; material?: string; right?: Vector3 }
const screens: Record<string, ScreenSpec> = {
  'ELEC-SP-001': { kind: 'phone', mesh: 'Object_40', right: new Vector3(-1, 0, 0) },
  'ELEC-LP-001': { kind: 'laptop', mesh: 'Object_9' },
  'ELEC-TV-001': { kind: 'tv', material: 'Glass_screen' },
  'ELEC-MON-001': { kind: 'monitor', material: 'Material.001', right: new Vector3(1, 0, -1).normalize() },
}

function screenArtwork(kind: Screen, aspect: number, limit: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.min(limit, Math.round(limit * aspect))
  canvas.height = Math.min(limit, Math.round(limit / aspect))
  const ctx = canvas.getContext('2d')!
  const { width: w, height: h } = canvas
  const sky = ctx.createLinearGradient(0, 0, w * 0.55, h)
  sky.addColorStop(0, '#233b52')
  sky.addColorStop(0.55, kind === 'tv' ? '#c49c80' : '#607f91')
  sky.addColorStop(1, '#1b323a')
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, w, h)
  const ridges = [
    { tint: '#627885', horizon: 0.57, amplitude: 0.11 },
    { tint: '#3a555f', horizon: 0.68, amplitude: 0.12 },
    { tint: '#233b46', horizon: 0.80, amplitude: 0.08 },
  ]
  ridges.forEach(({ tint, horizon, amplitude }, layer) => {
    ctx.fillStyle = tint
    ctx.beginPath()
    ctx.moveTo(0, h)
    for (let i = 0; i <= 120; i++) {
      const x = i / 120
      const terrain = Math.sin(x * 8 + layer * 1.7) * 0.63 + Math.sin(x * 17 + layer) * 0.28
        + Math.sin(x * 41) * 0.07 + Math.sin(x * 125) * 0.025
      ctx.lineTo(x * w, (horizon + amplitude * terrain) * h)
    }
    ctx.lineTo(w, h)
    ctx.fill()
  })

  if (kind === 'phone') {
    ctx.fillStyle = '#e9eff0'
    ctx.textAlign = 'center'
    ctx.font = `600 ${Math.round(w * 0.22)}px system-ui`
    ctx.fillText('09:41', w / 2, h * 0.26)
    ctx.fillRect(w * 0.34, h * 0.966, w * 0.32, Math.max(2, w * 0.008))
  } else if (kind !== 'tv') {
    ctx.fillStyle = '#16232d'
    ctx.fillRect(0, 0, w, h * 0.035)
    ctx.fillStyle = '#d1dce0'
    ctx.font = `500 ${Math.round(h * 0.021)}px system-ui`
    ctx.fillText('Workspace', w * 0.018, h * 0.026)
    ctx.fillText('09:41', w * 0.92, h * 0.026)
  }
  const map = new CanvasTexture(canvas)
  map.colorSpace = SRGBColorSpace
  map.name = 'Local preview screen artwork'
  return map
}

function installScreen(mesh: Mesh, material: MeshStandardMaterial, spec: ScreenSpec, limit: number) {
  // Project onto the authored screen geometry. The monitor's curved surface stays intact.
  const right = spec.right ?? new Vector3(1, 0, 0)
  const point = new Vector3()
  const min = new Vector2(Infinity, Infinity), max = new Vector2(-Infinity, -Infinity)
  const positions = mesh.geometry.getAttribute('position')
  for (let i = 0; i < positions.count; i++) {
    point.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld)
    const uv = new Vector2(point.dot(right), point.y)
    min.min(uv)
    max.max(uv)
  }
  // Leave the laptop's bezel visible on the mesh that shares the baked lid material.
  if (spec.kind === 'laptop') {
    min.add(new Vector2(0.009, 0.023))
    max.sub(new Vector2(0.009, 0.012))
  }
  const size = max.clone().sub(min)
  const map = screenArtwork(spec.kind, size.x / size.y, limit)
  if (spec.kind !== 'laptop') material.roughness = spec.kind === 'tv' ? 0.29 : 0.19
  const authoredMatrix = mesh.matrixWorld.clone()
  const authoredNormals = new Matrix3().getNormalMatrix(authoredMatrix)
  material.customProgramCacheKey = () => 'preview-screen-' + spec.kind
  material.onBeforeCompile = shader => {
    shader.uniforms.authoredMatrix = { value: authoredMatrix }
    shader.uniforms.authoredNormals = { value: authoredNormals }
    shader.uniforms.previewArtwork = { value: map }
    shader.uniforms.previewScreenMin = { value: min }
    shader.uniforms.previewScreenSize = { value: size }
    shader.uniforms.previewScreenRight = { value: right }
    const panelSide = spec.kind === 'laptop' ? 'varying float previewPanelNormal;' : ''
    shader.vertexShader = `varying vec2 previewScreenUv;
      ${panelSide}
      uniform vec2 previewScreenMin, previewScreenSize;
      uniform vec3 previewScreenRight;
      uniform mat4 authoredMatrix;
      uniform mat3 authoredNormals;
      ` + shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        vec3 panelPoint = (authoredMatrix * vec4(position, 1.0)).xyz;
        previewScreenUv = (vec2(dot(panelPoint, previewScreenRight), panelPoint.y) - previewScreenMin) / previewScreenSize;
        ${panelSide ? 'previewPanelNormal = normalize(authoredNormals * normal).z;' : ''}
      `)
    shader.fragmentShader = `varying vec2 previewScreenUv;
      ${panelSide}
      uniform sampler2D previewArtwork;
      ` + shader.fragmentShader.replace('#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        vec2 edge = min(previewScreenUv, 1.0 - previewScreenUv);
        float displayMask = smoothstep(0.0, 0.008, min(edge.x, edge.y))
          * (gl_FrontFacing ? 1.0 : 0.0)
          ${panelSide ? '* step(0.90, previewPanelNormal)' : ''};
        diffuseColor.rgb *= mix(1.0, 0.12, displayMask);
        totalEmissiveRadiance += texture2D(previewArtwork, previewScreenUv).rgb * (0.63 * displayMask);
      `)
  }
  return map
}

function refineMaterial(id: string, name: string, material: MeshStandardMaterial) {
  if (id === 'ELEC-TAB-001') {
    if (name === 'Glass') material.roughness = 0.10
    if (name === 'OLED') material.emissiveIntensity = 0.08
  }
  if (id === 'ELEC-SP-001' && name === 'Body_metal') material.roughness = 0.33
  if (id === 'ELEC-EB-001' && name === 'Case.003') material.roughness = 0.13
  if (id === 'ELEC-MON-001' && name === '0136_Charcoal') material.roughness = 0.77
}

// Capture the authored display frame before the showroom applies its placement transform.
export function applyPreviewFinishes(id: string, model: Group, limit = 768, owned?: {
  materials: Set<Material>
  artwork: Map<Material, Texture>
}) {
  const spec = screens[id]
  const maps: CanvasTexture[] = []
  const restore: Array<() => void> = []
  model.updateWorldMatrix(true, true)
  model.traverse(mesh => {
    if (!(mesh instanceof Mesh) || !(mesh.material instanceof MeshStandardMaterial)) return
    const source = mesh.material
    const isScreen = spec && (mesh.name === spec.mesh || source.name === spec.material)
    const isFinish = (id === 'ELEC-TAB-001' && ['Glass', 'OLED'].includes(source.name))
      || (id === 'ELEC-SP-001' && source.name === 'Body_metal')
      || (id === 'ELEC-EB-001' && source.name === 'Case.003')
      || (id === 'ELEC-MON-001' && source.name === '0136_Charcoal')
    if (!isScreen && !isFinish) return
    const material = source.clone()
    if (isScreen) {
      const map = installScreen(mesh, material, spec, limit)
      if (owned) owned.artwork.set(material, map)
      else maps.push(map)
    } else refineMaterial(id, source.name, material)
    mesh.material = material
    if (owned) owned.materials.add(material)
    else restore.push(() => {
      mesh.material = source
      material.dispose()
    })
  })
  return () => {
    for (const release of restore) release()
    for (const map of maps) map.dispose()
  }
}
