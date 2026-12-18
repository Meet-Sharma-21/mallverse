import { Color, Mesh, MeshBasicMaterial, PlaneGeometry, PMREMGenerator, Scene, type WebGLRenderer } from 'three'

const softboxes = [
  { position: [-3.6, 3.6, 3.2], size: [3.8, 4.5], colour: '#fffaf4', radiance: 3.1 },
  { position: [3.8, 1.7, 2.9], size: [3.2, 3.5], colour: '#f7f9ff', radiance: 1.5 },
  { position: [2.8, 2.8, -3.7], size: [1.9, 4.2], colour: '#fafbff', radiance: 2.7 },
  { position: [-3.1, 2.4, -3.9], size: [3.8, 3.6], colour: '#f9faff', radiance: 1.65 },
  { position: [0, 4.7, 0.3], size: [4.8, 2.4], colour: '#fffaf6', radiance: 1.6 },
] as const

export function createStudioReflection(gl: WebGLRenderer) {
  const room = new Scene()
  room.background = new Color(0.19, 0.19, 0.195)
  const plane = new PlaneGeometry()
  const materials = softboxes.map(({ position, size, colour, radiance }) => {
    const material = new MeshBasicMaterial({ color: new Color(colour).multiplyScalar(radiance) })
    material.onBeforeCompile = shader => {
      shader.vertexShader = 'varying vec2 softboxUv;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        softboxUv = uv;
      `)
      shader.fragmentShader = 'varying vec2 softboxUv;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 edge = smoothstep(vec2(0.0), vec2(0.24), 0.5 - abs(softboxUv - 0.5));
        diffuseColor.rgb *= mix(0.10, 1.0, edge.x * edge.y);
      `)
    }
    const panel = new Mesh(plane, material)
    panel.position.set(position[0], position[1], position[2])
    panel.scale.set(size[0], size[1], 1)
    panel.lookAt(0, 0, 0)
    room.add(panel)
    return material
  })
  const generator = new PMREMGenerator(gl)
  try {
    const reflection = generator.fromScene(room, 0.04, 0.1, 16, { size: 128 })
    reflection.texture.name = 'Product studio reflection'
    return reflection
  } finally {
    for (const material of materials) material.dispose()
    plane.dispose()
    generator.dispose()
  }
}

