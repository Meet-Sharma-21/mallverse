import { bakeAtriumPlanLighting } from '../world/atrium/lighting'

// Transfer the same 1 MiB lighting field used by the standalone atrium.
const data = bakeAtriumPlanLighting()
self.postMessage(data, { transfer: [data.buffer] })
