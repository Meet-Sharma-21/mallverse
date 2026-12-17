import {
  BufferGeometry, Float32BufferAttribute, Mesh, MeshStandardMaterial, ShaderChunk, ShaderMaterial,
  type Material, type Object3D, type Texture,
} from 'three'
import { atriumLayout } from '../atrium/layout'

const { skylight, building, innerThreshold } = atriumLayout
export const lightingTransition = { inside: innerThreshold - 3.5, outside: innerThreshold + 4.5 }
const inside = lightingTransition.inside.toFixed(2)
const outside = lightingTransition.outside.toFixed(2)

// Blend radiance from the already filtered probes. This preserves the
// roughness mip selection and samples both maps only in the vestibule.
export function createPortalProbeBlend() {
  const interior = { value: null as Texture | null }
  const prepared = new WeakSet<Material>()
  const chunk = ShaderChunk.envmap_physical_pars_fragment.replaceAll(
    'textureLod( envMap,', 'sampleMallProbe(',
  )
  const physicalEnvironment = /* glsl */`
    #if defined(USE_ENVMAP) && defined(ENVMAP_TYPE_PMREM)
      uniform samplerCube mallAtriumProbe;
      vec4 sampleMallProbe(vec3 direction, float mip) {
        float worldZ = cameraPosition.z - dot(viewMatrix[2].xyz, vViewPosition);
        float blend = 1.0 - smoothstep(${inside}, ${outside}, worldZ);
        if (blend <= 0.0) return textureLod(envMap, direction, mip) * 0.95;
        if (blend >= 1.0) return textureLod(mallAtriumProbe, direction, mip) * 1.05;
        return mix(textureLod(envMap, direction, mip) * 0.95,
          textureLod(mallAtriumProbe, direction, mip) * 1.05, blend);
      }
    #endif
    ${chunk}
  `
  return {
    interior,
    prepare(root: Object3D) {
      root.traverse(object => {
        if (!(object instanceof Mesh)) return
        const materials = Array.isArray(object.material) ? object.material : [object.material]
        for (const material of materials) {
          if (!(material instanceof MeshStandardMaterial) || material.envMap || prepared.has(material)) continue
          prepared.add(material)
          const compile = material.onBeforeCompile
          const key = material.customProgramCacheKey()
          material.onBeforeCompile = function (shader, renderer) {
            compile.call(this, shader, renderer)
            shader.uniforms.mallAtriumProbe = interior
            shader.fragmentShader = shader.fragmentShader.replace(
              '#include <envmap_physical_pars_fragment>', physicalEnvironment,
            )
          }
          material.customProgramCacheKey = () => `mall-portal-probes:${key}`
          material.needsUpdate = true
        }
      })
    },
  }
}

// The same exterior sky remains visible through the doorway in either
// direction. Rays leaving through the roof aperture see the atrium daylight.
export function createPortalSky(atriumSky: Texture) {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  const exterior = { value: null as Texture | null }
  const material = new ShaderMaterial({
    uniforms: { exteriorSky: exterior, atriumSky: { value: atriumSky }, exteriorReady: { value: false } },
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
    vertexShader: /* glsl */`
      varying vec3 skyDirection;
      void main() {
        vec4 point = inverse(projectionMatrix) * vec4(position.xy, 0.0, 1.0);
        skyDirection = transpose(mat3(viewMatrix)) * point.xyz;
        gl_Position = vec4(position.xy, 1.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform samplerCube exteriorSky;
      uniform samplerCube atriumSky;
      uniform bool exteriorReady;
      varying vec3 skyDirection;
      void main() {
        vec3 ray = normalize(skyDirection);
        vec3 outdoors = exteriorReady ? textureCube(exteriorSky, ray).rgb : vec3(0.474, 0.558, 0.644);
        vec2 roofHit = cameraPosition.xz + ray.xz * (
          (${building.roof.toFixed(2)} - cameraPosition.y) / max(0.001, ray.y)
        );
        float skylight = 1.0 - smoothstep(0.97, 1.12,
          length(roofHit / vec2(${skylight.x[1].toFixed(2)}, ${skylight.z[1].toFixed(2)})));
        float weight = ray.y > 0.0 && cameraPosition.y < ${building.roof.toFixed(2)}
          ? skylight * (1.0 - smoothstep(${inside}, ${outside}, cameraPosition.z)) : 0.0;
        if (weight > 0.0) outdoors = mix(outdoors, textureCube(atriumSky, vec3(-ray.x, ray.yz)).rgb, weight);
        gl_FragColor = vec4(outdoors, 1.0);
        #include <colorspace_fragment>
      }
    `,
  })
  const mesh = new Mesh(geometry, material)
  mesh.name = 'Connected exterior daylight and skylight'
  mesh.renderOrder = -10000
  mesh.frustumCulled = false
  return {
    mesh,
    setExterior(sky: Texture) {
      exterior.value = sky
      material.uniforms.exteriorReady.value = true
    },
    dispose() {
      geometry.dispose()
      material.dispose()
    },
  }
}
