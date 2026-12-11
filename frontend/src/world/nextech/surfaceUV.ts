import type { MeshStandardMaterial } from 'three'

// Box UVs cover a unit face before the instance scales it into metres.
// Bevelled fixtures already have metric extrusion UVs and unit instance scale.
export function applyArchitecturalUV(material: MeshStandardMaterial, finish: 'marble' | 'metal') {
  const placement = finish === 'marble'
    ? `surfaceUV /= 3.2;
       // Stable, differently cut slabs from one sheet (quarter turns and offsets).
       int turn = gl_InstanceID % 4;
       if (turn == 1 || turn == 3) surfaceUV = vec2(-surfaceUV.y, surfaceUV.x);
       if (turn >= 2) surfaceUV = -surfaceUV;
       surfaceUV += fract(float(gl_InstanceID) * vec2(0.618034, 0.414214));`
    : `surfaceUV /= 0.85;
       // The source grain runs horizontally. Follow each frame or shelf's long edge.
       if (faceSize.y > faceSize.x) surfaceUV = vec2(-surfaceUV.y, surfaceUV.x);`

  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `
      #include <uv_vertex>
      #ifdef USE_INSTANCING
        vec3 size = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vec3 axis = abs(normal);
        vec2 faceSize = axis.y >= max(axis.x, axis.z) ? size.xz : (axis.x > axis.z ? size.zy : size.xy);
        vec2 surfaceUV = uv * faceSize;
        ${placement}
        vMapUv = surfaceUV;
        vNormalMapUv = surfaceUV;
        vRoughnessMapUv = surfaceUV;
        #ifdef USE_METALNESSMAP
          vMetalnessMapUv = surfaceUV;
        #endif
      #endif
    `)
  }
  material.customProgramCacheKey = () => `nextech-${finish}`
}
