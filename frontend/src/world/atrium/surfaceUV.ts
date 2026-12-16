import { ShaderChunk, type MeshStandardMaterial, type Texture } from 'three'
import type { FloorUniforms } from './materials'

export type GeometryShape = 'box' | 'column' | 'surface'
export type MaterialShaderMode =
  | 'calacatta-marble'
  | 'emperador-marble'
  | 'brushed-metal'
  | 'honed-stone'
  | 'architectural-plaster'
  | 'walnut-grain'
  | 'storefront-showcase'

export type UVFinishConfig = {
  finish: string
  shape: GeometryShape
  repeat: number
  brushing?: 'long-axis'
  mode: MaterialShaderMode
  planTexture?: Texture
  floorUniforms?: FloorUniforms
  medallionOnly?: boolean
  underwater?: { uTime: { value: number } }
}

function vertexUVInjection(config: UVFinishConfig) {
  const { shape, repeat, brushing } = config
  const inv = (1 / repeat).toFixed(4)

  if (shape === 'surface') {
    return `
      vec2 surfaceUv = uv * ${inv};
    `
  }

  if (shape === 'column') {
    return `
      vec2 surfaceUv = uv;
      #ifdef USE_INSTANCING
        float diameter = length(instanceMatrix[0].xyz);
        float height = length(instanceMatrix[1].xyz);
        float circumference = 3.14159265 * diameter;
        float turns = max(1.0, floor(circumference * ${inv} + 0.5));
        surfaceUv = vec2(uv.x * turns, uv.y * height * ${inv});
      #endif
    `
  }

  const brushFlip = brushing === 'long-axis'
    ? 'if (side.y > side.x) surfaceUv = vec2(surfaceUv.y, -surfaceUv.x);'
    : ''
  return `
    vec2 surfaceUv = uv;
    #ifdef USE_INSTANCING
      vec3 size = vec3(
        length(instanceMatrix[0].xyz),
        length(instanceMatrix[1].xyz),
        length(instanceMatrix[2].xyz)
      );
      vec2 side = abs(normal.x) > 0.5 ? size.zy : (abs(normal.y) > 0.5 ? size.xz : size.xy);
      surfaceUv *= side * ${inv};
      ${brushFlip}
    #endif
  `
}

const architecturalLightingPars = `
  float atriumSeamDist(float y) {
    float d = abs(y);
    d = min(d, abs(y - 5.4));
    d = min(d, abs(y - 6.5));
    d = min(d, abs(y - 11.3));
    d = min(d, abs(y - 12.5));
    d = min(d, abs(y - 17.3));
    d = min(d, abs(y - 18.5));
    d = min(d, abs(y - 23.3));
    d = min(d, abs(y - 24.5));
    return d;
  }
`

export function applyAtriumMaterialShader(material: MeshStandardMaterial, config: UVFinishConfig) {
  const uvBlock = vertexUVInjection(config)
  const { mode, finish, planTexture, floorUniforms, medallionOnly, underwater } = config
  const invRepeat = (1 / config.repeat).toFixed(4)
  const hasPlan = Boolean(planTexture)
  const hasFloorRefl = Boolean(floorUniforms)
  const isMarble = mode === 'calacatta-marble' || mode === 'emperador-marble'

  material.onBeforeCompile = shader => {
    if (planTexture) shader.uniforms.tAtriumPlan = { value: planTexture }
    if (floorUniforms) {
      shader.uniforms.tFloorReflection = floorUniforms.tFloorReflection
      shader.uniforms.tFloorReflectionMatrix = floorUniforms.tFloorReflectionMatrix
    }
    if (underwater) {
      shader.uniforms.uWaterTime = underwater.uTime
    }

    let vsDecl = 'varying vec3 vAtriumWorldPos;\nvarying vec3 vAtriumWorldNormal;\nvarying vec2 vAtriumSurfaceUv;\n'
    if (hasPlan) vsDecl += 'varying vec2 vAtriumPlanUv;\n'
    if (hasFloorRefl) {
      vsDecl += 'uniform mat4 tFloorReflectionMatrix;\nvarying vec4 vFloorReflectCoord;\n'
    }

    let vs = vsDecl + shader.vertexShader
    let beginHook = `
      #include <begin_vertex>
      vec4 atriumSample = vec4(position, 1.0);
      vec3 atriumNorm = objectNormal;
      #ifdef USE_INSTANCING
        atriumSample = instanceMatrix * atriumSample;
        atriumNorm = mat3(instanceMatrix) * atriumNorm;
      #endif
      vec4 atriumWorld = modelMatrix * atriumSample;
      vAtriumWorldPos = atriumWorld.xyz;
      vAtriumWorldNormal = normalize(mat3(modelMatrix) * atriumNorm);
    `
    if (hasPlan) {
      beginHook += `
        vAtriumPlanUv = (atriumWorld.xz - vec2(-60.0, -45.0)) / vec2(120.0, 90.0);
      `
    }
    if (hasFloorRefl) {
      beginHook += `
        vFloorReflectCoord = tFloorReflectionMatrix * atriumWorld;
      `
    }

    vs = vs.replace('#include <begin_vertex>', beginHook)
    vs = vs.replace(
      '#include <uv_vertex>',
      uvBlock + '\nvAtriumSurfaceUv = surfaceUv;\n' + ShaderChunk.uv_vertex.replace(/\b(?:MAP|NORMALMAP|ROUGHNESSMAP|METALNESSMAP)_UV\b/g, 'surfaceUv'),
    )
    shader.vertexShader = vs

    let fsDecl = 'varying vec3 vAtriumWorldPos;\nvarying vec3 vAtriumWorldNormal;\nvarying vec2 vAtriumSurfaceUv;\n' + architecturalLightingPars
    if (hasPlan) fsDecl += 'uniform sampler2D tAtriumPlan;\nvarying vec2 vAtriumPlanUv;\n'
    if (hasFloorRefl) fsDecl += 'uniform sampler2D tFloorReflection;\nvarying vec4 vFloorReflectCoord;\n'
    if (underwater) fsDecl += 'uniform float uWaterTime;\n'

    let fs = fsDecl + shader.fragmentShader

    if (isMarble) {
      const useSlabs = !medallionOnly && config.shape === 'surface' && !underwater
      if (useSlabs) {
        // On rectangular ground fields (r > 10.27), use deterministic 4 m slab rotation via textureGrad.
        // Inside the medallion rings (r <= 10.27) or sculpted lathe elements, use explicit metric geometry UVs.
        fs = fs.replace('#include <logdepthbuf_fragment>', `
          #include <logdepthbuf_fragment>
          vec2 marbleTileCoord = vAtriumWorldPos.xz * ${invRepeat};
          vec2 marbleCell = floor(marbleTileCoord);
          vec2 marbleLocal = fract(marbleTileCoord);
          vec2 slabDx = dFdx(marbleTileCoord);
          vec2 slabDy = dFdy(marbleTileCoord);
          vec2 surfDx = dFdx(vAtriumSurfaceUv);
          vec2 surfDy = dFdy(vAtriumSurfaceUv);
          float marbleHash = fract(sin(dot(marbleCell, vec2(127.1, 311.7))) * 43758.5453);
          int marbleTurn = int(floor(marbleHash * 4.0));
          vec2 marbleRotUv = marbleLocal;
          vec2 marbleRotDx = slabDx;
          vec2 marbleRotDy = slabDy;
          if (marbleTurn == 1) {
            marbleRotUv = vec2(1.0 - marbleLocal.y, marbleLocal.x);
            marbleRotDx = vec2(-slabDx.y, slabDx.x);
            marbleRotDy = vec2(-slabDy.y, slabDy.x);
          } else if (marbleTurn == 2) {
            marbleRotUv = vec2(1.0 - marbleLocal.x, 1.0 - marbleLocal.y);
            marbleRotDx = -slabDx;
            marbleRotDy = -slabDy;
          } else if (marbleTurn == 3) {
            marbleRotUv = vec2(marbleLocal.y, 1.0 - marbleLocal.x);
            marbleRotDx = vec2(slabDx.y, -slabDx.x);
            marbleRotDy = vec2(slabDy.y, -slabDy.x);
          }
          marbleRotUv += vec2(fract(marbleHash * 13.7), fract(marbleHash * 29.3));
          float radialDist = length(vAtriumWorldPos.xz);
          bool useRadialMeshUv = radialDist < 10.28 || vAtriumWorldPos.z > 27.01;
          vec2 finalMarbleUv = useRadialMeshUv ? vAtriumSurfaceUv : marbleRotUv;
          vec2 finalMarbleDx = useRadialMeshUv ? surfDx : marbleRotDx;
          vec2 finalMarbleDy = useRadialMeshUv ? surfDy : marbleRotDy;
          float slabTint = useRadialMeshUv ? 1.0 : mix(0.96, 1.03, fract(marbleHash * 7.31));
        `)
      } else {
        fs = fs.replace('#include <logdepthbuf_fragment>', `
          #include <logdepthbuf_fragment>
          vec2 finalMarbleUv = vAtriumSurfaceUv;
          vec2 finalMarbleDx = dFdx(vAtriumSurfaceUv);
          vec2 finalMarbleDy = dFdy(vAtriumSurfaceUv);
          float slabTint = 1.0;
        `)
      }

      // Preserve natural Marble012 and Marble008 veining without excessive recolouring.
      fs = fs.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = textureGrad(map, finalMarbleUv, finalMarbleDx, finalMarbleDy);
          diffuseColor.rgb *= sampledDiffuseColor.rgb * slabTint;
        #endif
      `)

      const minR = mode === 'calacatta-marble' ? '0.09' : '0.11'
      const maxR = mode === 'calacatta-marble' ? '0.28' : '0.32'
      fs = fs.replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = textureGrad(roughnessMap, finalMarbleUv, finalMarbleDx, finalMarbleDy);
          float rawR = clamp((texelRoughness.g - 0.05) / 0.25, 0.0, 1.0);
          roughnessFactor = mix(${minR}, ${maxR}, rawR);
        #endif
      `)

      if (underwater) {
        // Subtle animated underwater caustics and warm cove rim illumination inside the fountain basin.
        fs = fs.replace('#include <emissivemap_fragment>', `
          #include <emissivemap_fragment>
          float fr = length(vAtriumWorldPos.xz);
          float fa = atan(vAtriumWorldPos.z, vAtriumWorldPos.x);
          float c1 = sin(fr * 7.0 - uWaterTime * 2.2 + sin(fa * 6.0 + uWaterTime)) * 0.5 + 0.5;
          float c2 = cos(fr * 11.0 + uWaterTime * 1.6 - fa * 4.0) * 0.5 + 0.5;
          float caustic = pow(c1 * c2, 2.2) * 0.16;
          float rimGlow = (exp(-abs(fr - 3.16) * 2.8) + exp(-abs(fr - 1.38) * 3.2)) * 0.28;
          vec3 warmPool = vec3(0.95, 0.84, 0.66);
          totalEmissiveRadiance += diffuseColor.rgb * warmPool * (caustic + rimGlow);
        `)
      }
    } else if (mode === 'brushed-metal') {
      fs = fs.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vMapUv);
          float brushLum = dot(sampledDiffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          float brushStreak = clamp(1.0 + (brushLum - 0.255) * 1.25, 0.76, 1.26);
          diffuseColor.rgb *= brushStreak;
        #endif
      `)
      const minR = finish === 'champagne' ? '0.14' : finish === 'bronze' ? '0.22' : '0.32'
      const maxR = finish === 'champagne' ? '0.30' : finish === 'bronze' ? '0.40' : '0.48'
      fs = fs.replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D(roughnessMap, vRoughnessMapUv);
          float rawR = clamp((texelRoughness.g - 0.32) / 0.36, 0.0, 1.0);
          roughnessFactor = mix(${minR}, ${maxR}, rawR);
        #endif
      `)
    } else if (mode === 'honed-stone') {
      fs = fs.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vMapUv);
          vec3 centered = clamp(vec3(1.0) + (sampledDiffuseColor.rgb - vec3(0.46)) * 0.78, 0.76, 1.22);
          diffuseColor.rgb *= centered;
        #endif
      `)
      const minR = finish === 'paving' ? '0.48' : '0.62'
      const maxR = finish === 'paving' ? '0.68' : '0.84'
      fs = fs.replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D(roughnessMap, vRoughnessMapUv);
          float rawR = clamp((texelRoughness.g - 0.40) / 0.35, 0.0, 1.0);
          roughnessFactor = mix(${minR}, ${maxR}, rawR);
        #endif
      `)
    } else if (mode === 'architectural-plaster') {
      const stoneMix = finish === 'pearl' ? '0.22' : '0.32'
      fs = fs.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vMapUv);
          vec3 centered = clamp(vec3(1.0) + (sampledDiffuseColor.rgb - vec3(0.46)) * ${stoneMix}, 0.88, 1.12);
          diffuseColor.rgb *= centered;
        #endif
      `)
      fs = fs.replace('#include <color_fragment>', `
        #include <color_fragment>
        vec3 sp = vAtriumWorldPos;
        float wallShift = sin(sp.x * 0.37 + sin(sp.z * 0.29)) * cos(sp.z * 0.33 - sp.y * 0.21);
        diffuseColor.rgb *= 1.0 + wallShift * 0.018;
      `)
      const minR = finish === 'pearl' ? '0.34' : '0.54'
      const maxR = finish === 'pearl' ? '0.50' : '0.72'
      fs = fs.replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D(roughnessMap, vRoughnessMapUv);
          float rawR = clamp((texelRoughness.g - 0.40) / 0.35, 0.0, 1.0);
          roughnessFactor = mix(${minR}, ${maxR}, rawR);
        #endif
      `)
    } else if (mode === 'walnut-grain') {
      fs = fs.replace('#include <color_fragment>', `
        #include <color_fragment>
        vec3 wp = vAtriumWorldPos;
        float along = abs(vAtriumWorldNormal.x) > 0.5 ? wp.z : wp.x;
        float grainCoord = along * 2.5 + sin(wp.y * 2.1 + along * 0.48) * 0.50;
        float cathedral = sin(grainCoord * 8.2 + sin(wp.y * 3.3) * 1.4);
        float finePore = sin(along * 48.0 + wp.y * 6.5) * sin(along * 31.0 - wp.y * 4.5);
        float grainFactor = cathedral * 0.13 + finePore * 0.038;
        diffuseColor.rgb *= mix(vec3(0.80, 0.74, 0.69), vec3(1.16, 1.10, 1.04), clamp(grainFactor + 0.5, 0.0, 1.0));
      `)
      fs = fs.replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        float grainVar = sin(vAtriumWorldPos.x * 9.0 + vAtriumWorldPos.z * 9.0 + vAtriumWorldPos.y * 3.0);
        roughnessFactor = clamp(roughnessFactor + grainVar * 0.06, 0.32, 0.52);
      `)
    } else if (mode === 'storefront-showcase') {
      fs = fs.replace('#include <color_fragment>', `
        #include <color_fragment>
        float sAlong = abs(vAtriumWorldNormal.x) > 0.5 ? vAtriumWorldPos.z : vAtriumWorldPos.x;
        float fluting = 0.91 + 0.09 * sin(sAlong * 24.0);
        diffuseColor.rgb *= fluting;
      `)
      const glowTint = finish === 'showcaseWarm' ? 'vec3(0.32, 0.25, 0.18)' : 'vec3(0.26, 0.25, 0.23)'
      fs = fs.replace('#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        float sfAlong = abs(vAtriumWorldNormal.x) > 0.5 ? vAtriumWorldPos.z : vAtriumWorldPos.x;
        float y = vAtriumWorldPos.y;
        float levelBase = y < 5.8 ? 0.0 : (y < 12.0 ? 6.5 : (y < 18.0 ? 12.5 : 18.5));
        float localY = clamp(y - levelBase, 0.0, 4.0);
        float bayPhase = fract((sfAlong + 24.0) / 2.6667) - 0.5;
        float spotMask = exp(-bayPhase * bayPhase * 14.0);
        float topWash = exp(-max(0.0, 3.24 - localY) * 0.72);
        float shelfBand = exp(-pow((localY - 1.35) * 4.5, 2.0)) * 0.35;
        float plinthGlow = exp(-max(0.0, localY - 0.26) * 2.8) * 0.38;
        float frameAO = smoothstep(0.0, 0.30, localY) * smoothstep(3.45, 2.90, localY);
        vec3 galleryGlow = ${glowTint} * (0.34 + 0.76 * spotMask) * topWash * frameAO;
        totalEmissiveRadiance += galleryGlow + ${glowTint} * (shelfBand * spotMask + plinthGlow * 0.55);
      `)
    }

    let lightingHook = '#include <lights_fragment_end>\n'
    if (hasPlan) {
      lightingHook += `
        vec3 atriumPlan = texture2D(tAtriumPlan, vAtriumPlanUv).rgb;
        if (vAtriumWorldPos.y < 0.08) {
          reflectedLight.indirectDiffuse *= mix(0.40, 1.04, atriumPlan.r) * atriumPlan.g;
          reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.0, 0.90, 0.76) * atriumPlan.b * 0.24 * atriumPlan.g;
          reflectedLight.directDiffuse *= mix(0.62, 1.0, atriumPlan.g);
          reflectedLight.directSpecular *= mix(0.55, 1.0, atriumPlan.g);
          reflectedLight.indirectSpecular *= mix(0.55, 1.0, atriumPlan.g);
        }
      `
    }
    if (mode !== 'storefront-showcase' && !underwater) {
      lightingHook += `
        float openDist = length(max(abs(vAtriumWorldPos.xz) - vec2(20.0, 17.0), 0.0));
        float skyExposure = mix(0.50, 1.04, exp(-(openDist * openDist) / 28.0));
        if (vAtriumWorldPos.y >= 0.08) {
          float seamD = atriumSeamDist(vAtriumWorldPos.y);
          float seamAO = mix(0.75, 1.0, smoothstep(0.0, 0.55, seamD));
          reflectedLight.indirectDiffuse *= skyExposure * seamAO;
        }
        if (vAtriumWorldNormal.y < -0.5) {
          float atriumCoveDist = abs(openDist - 0.72);
          float coveGlow = exp(-atriumCoveDist / 1.45);
          if (vAtriumWorldPos.z > 26.8 && abs(vAtriumWorldPos.x) < 12.5) {
            float arrCove = min(abs(abs(vAtriumWorldPos.x) - 8.0), abs(abs(vAtriumWorldPos.x) - 9.8));
            coveGlow = max(coveGlow, exp(-arrCove / 1.35) * 0.92);
          }
          float depthShade = mix(0.72, 1.0, exp(-openDist * 0.13));
          reflectedLight.indirectDiffuse = reflectedLight.indirectDiffuse * depthShade
            + diffuseColor.rgb * vec3(0.46, 0.39, 0.31) * coveGlow;
        }
      `
    }
    fs = fs.replace('#include <lights_fragment_end>', lightingHook)

    if (hasFloorRefl) {
      const reflScale = mode === 'emperador-marble' ? '0.92' : '1.00'
      fs = fs.replace('#include <opaque_fragment>', `
        vec3 floorViewDir = normalize(vViewPosition);
        if (vAtriumWorldNormal.y > 0.5 && vFloorReflectCoord.w > 0.001) {
          vec2 projUv = vFloorReflectCoord.xy / vFloorReflectCoord.w;
          if (projUv.x >= 0.0 && projUv.x <= 1.0 && projUv.y >= 0.0 && projUv.y <= 1.0) {
            float rNorm = clamp((roughnessFactor - 0.09) / 0.21, 0.0, 1.0);
            float blurRad = mix(0.0022, 0.0080, rNorm);
            float mipBias = mix(0.65, 2.4, rNorm);
            vec2 jitter = normal.xz * 0.009;
            vec3 reflSum = texture2D(tFloorReflection, clamp(projUv + jitter, 0.002, 0.998), mipBias).rgb * 0.20;
            reflSum += texture2D(tFloorReflection, clamp(projUv + jitter + vec2( 1.0,  0.0) * blurRad, 0.002, 0.998), mipBias).rgb * 0.10;
            reflSum += texture2D(tFloorReflection, clamp(projUv + jitter + vec2(-1.0,  0.0) * blurRad, 0.002, 0.998), mipBias).rgb * 0.10;
            reflSum += texture2D(tFloorReflection, clamp(projUv + jitter + vec2( 0.0,  1.0) * blurRad, 0.002, 0.998), mipBias).rgb * 0.10;
            reflSum += texture2D(tFloorReflection, clamp(projUv + jitter + vec2( 0.0, -1.0) * blurRad, 0.002, 0.998), mipBias).rgb * 0.10;
            reflSum += texture2D(tFloorReflection, clamp(projUv + jitter + vec2( 0.7,  0.7) * blurRad, 0.002, 0.998), mipBias).rgb * 0.10;
            reflSum += texture2D(tFloorReflection, clamp(projUv + jitter + vec2(-0.7,  0.7) * blurRad, 0.002, 0.998), mipBias).rgb * 0.10;
            reflSum += texture2D(tFloorReflection, clamp(projUv + jitter + vec2( 0.7, -0.7) * blurRad, 0.002, 0.998), mipBias).rgb * 0.10;
            reflSum += texture2D(tFloorReflection, clamp(projUv + jitter + vec2(-0.7, -0.7) * blurRad, 0.002, 0.998), mipBias).rgb * 0.10;
            vec3 floorPlan = texture2D(tAtriumPlan, vAtriumPlanUv).rgb;
            float floorNdotV = clamp(dot(normal, floorViewDir), 0.0, 1.0);
            float reflFresnel = (0.08 + 0.42 * pow(1.0 - floorNdotV, 3.0)) * ${reflScale};
            float reflWeight = reflFresnel * mix(0.45, 1.0, floorPlan.g) * mix(1.0, 0.65, rNorm);
            outgoingLight = mix(outgoingLight, reflSum, clamp(reflWeight, 0.0, 0.48));
          }
        }
        #include <opaque_fragment>
      `)
    }

    shader.fragmentShader = fs
  }

  material.customProgramCacheKey = () =>
    `atrium-${config.finish}-${config.shape}-${config.repeat}-${config.brushing ?? 'std'}-${config.mode}-${hasPlan ? 'p' : ''}${hasFloorRefl ? 'r' : ''}${medallionOnly ? 'm' : ''}${underwater ? 'u' : ''}`
}

export function applyAtriumGlassShader(material: MeshStandardMaterial) {
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 sight = normalize(vViewPosition);
      float fresnel = pow(1.0 - clamp(dot(normal, sight), 0.0, 1.0), 3.4);
      diffuseColor.a = clamp(mix(0.10, 0.62, fresnel), 0.10, 0.64);
      vec3 specTerm = max(outgoingLight - totalDiffuse, vec3(0.0));
      outgoingLight = totalDiffuse * 0.36 + specTerm / max(diffuseColor.a, 0.09);
      #include <opaque_fragment>
    `)
  }
  material.customProgramCacheKey = () => 'atrium-glass-v5'
}
