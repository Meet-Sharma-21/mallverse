import { CanvasTexture, MeshStandardMaterial, SRGBColorSpace, Vector2 } from 'three'
import { ceilingWash, shelfWash } from './staticLighting'
import { layout } from './layout'
import { surfaceMap, type SurfaceImages } from './surfaceMaps'
import { applyArchitecturalUV } from './surfaceUV'

function surfaceTexture(surface: 'stone' | 'titanium') {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 384
  const ctx = canvas.getContext('2d')!
  const pixels = ctx.createImageData(canvas.width, canvas.height)
  // Periodic mineral bands and fine grain keep adjoining slab edges consistent.
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const u = x / canvas.width * 2 * Math.PI
      const v = y / canvas.height * 2 * Math.PI
      const band = Math.sin(u + v + 0.5 * Math.sin(2 * v) + 0.13 * Math.sin(5 * u + v))
      const grain = Math.sin(x * 13.1 + y * 17.7) * 2
      const value = surface === 'stone'
        ? 62 + grain + 4 * band + 9 * Math.exp(-Math.abs(band) * 60)
        : 204 + 24 * Math.sin(73 * v + 0.5 * Math.sin(u)) + grain
      const i = (y * canvas.width + x) * 4
      pixels.data.set([value, value + 1, value + 2, 255], i)
    }
  }
  ctx.putImageData(pixels, 0, 0)
  const texture = new CanvasTexture(canvas)
  if (surface === 'stone') texture.colorSpace = SRGBColorSpace
  return texture
}

function wordmark() {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 192
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#f6ddb3'
  ctx.font = '500 132px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('NexTech', 512, 98)
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}

function storefrontGlass() {
  // A closed pane only needs its front-facing skin. Let the renderer sort each pane
  // after opaque geometry, without a second backside or transmission pass.
  const glass = new MeshStandardMaterial({
    color: '#a7c4c9', roughness: 0.16, metalness: 0, transparent: true, depthWrite: false,
  })
  glass.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec2 paneLocal; varying vec2 paneSize;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      paneLocal = position.xy;
      paneSize = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
    `)
    shader.fragmentShader = 'varying vec2 paneLocal; varying vec2 paneSize;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `
      float grazing = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 5.0);
      // Approximate two air/glass interfaces. Keep the reflected light visible through alpha blending.
      vec2 edgeDistance = (0.5 - abs(paneLocal)) * paneSize;
      float edge = 1.0 - smoothstep(0.002, 0.015, min(edgeDistance.x, edgeDistance.y));
      diffuseColor.a = mix(0.12, 0.76, grazing) + edge * 0.12;
      outgoingLight = diffuseColor.rgb * 0.34 +
        (reflectedLight.indirectSpecular + reflectedLight.directSpecular) / diffuseColor.a;
      #include <opaque_fragment>
    `)
  }
  return glass
}

export function createPalette({ marble, metal }: SurfaceImages, anisotropy: number) {
  const stone = marble ? new MeshStandardMaterial({
    map: surfaceMap(marble.color, anisotropy, true),
    normalMap: surfaceMap(marble.normal, anisotropy), normalScale: new Vector2(0.18, 0.18),
    roughnessMap: surfaceMap(marble.roughness, anisotropy), roughness: 1, metalness: 0,
  }) : new MeshStandardMaterial({ map: surfaceTexture('stone'), roughness: 0.41, metalness: 0 })
  const titanium = metal ? new MeshStandardMaterial({
    map: surfaceMap(metal.color, anisotropy, true),
    normalMap: surfaceMap(metal.normal, anisotropy), normalScale: new Vector2(0.24, 0.24),
    roughnessMap: surfaceMap(metal.roughness, anisotropy), roughness: 1,
    // A small diffuse contribution keeps the satin finish legible in recessed bays.
    metalnessMap: surfaceMap(metal.metalness, anisotropy), metalness: 0.90,
  }) : new MeshStandardMaterial({
    color: '#a3a3a4', roughness: 0.56, metalness: 0.70, roughnessMap: surfaceTexture('titanium'),
  })
  if (marble) applyArchitecturalUV(stone, 'marble')
  if (metal) applyArchitecturalUV(titanium, 'metal')
  const finish = (color: string, roughness: number, metalness = 0) =>
    new MeshStandardMaterial({ color, roughness, metalness })
  const lamp = (color: string, intensity: number) =>
    new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: intensity })
  return {
    bayBacking: new MeshStandardMaterial({ color: '#29292b', roughness: 0.34, metalness: 0.30,
      lightMap: shelfWash(), lightMapIntensity: 25 }),
    soffit: new MeshStandardMaterial({ color: '#625f5c', roughness: 0.71, metalness: 0.12,
      lightMap: ceilingWash(layout.width * 0.43 - 0.26, layout.depth * 0.82 - 0.26), lightMapIntensity: 4 }),
    obsidian: finish('#29292b', 0.34, 0.30),
    shadow: finish('#222225', 0.75),
    wall: finish('#625f5c', 0.71, 0.12),
    pearl: finish('#dedbd1', 0.33, 0.16),
    titanium,
    champagne: finish('#ba9b70', 0.32, 0.75),
    stone,
    glass: storefrontGlass(),
    warm: lamp('#ffdaaa', 1.4),
    diffuser: lamp('#fffaf2', 1.35),
    sign: new MeshStandardMaterial({ map: wordmark(), transparent: true, alphaTest: 0.15,
      emissive: '#e6cea3', emissiveIntensity: 0.28, roughness: 0.45 }),
  }
}
