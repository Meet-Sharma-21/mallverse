// Transfer buffers are immutable inputs to both loaders. Decoded inspection
// resources and reduced showroom resources continue to have separate owners.
type Transfer = {
  controller: AbortController
  consumers: number
  result: Promise<ArrayBuffer>
  bytes?: number
}

const transfers = new Map<string, Transfer>()
const byteLimit = 32 * 1024 ** 2
const entryLimit = 10

function trim() {
  let bytes = 0
  let entries = 0
  for (const transfer of transfers.values()) {
    if (transfer.bytes === undefined) continue
    bytes += transfer.bytes
    entries++
  }
  for (const [url, transfer] of transfers) {
    if (bytes <= byteLimit && entries <= entryLimit) break
    if (transfer.consumers > 0 || transfer.bytes === undefined) continue
    bytes -= transfer.bytes
    entries--
    transfers.delete(url)
  }
}

export async function readProductModel(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  signal.throwIfAborted()
  let transfer = transfers.get(url)
  if (!transfer) {
    const controller = new AbortController()
    const owned: Transfer = {
      controller,
      consumers: 0,
      result: fetch(url, { signal: controller.signal }).then(response => {
        if (!response.ok) throw new Error(`Model request returned ${response.status}`)
        return response.arrayBuffer()
      }).then(bytes => {
        owned.bytes = bytes.byteLength
        trim()
        return bytes
      }).catch(error => {
        if (transfers.get(url) === owned) transfers.delete(url)
        throw error
      }),
    }
    transfer = owned
  }
  const active = transfer
  active.consumers++
  transfers.delete(url)
  transfers.set(url, active)

  let onAbort: (() => void) | undefined
  try {
    const abort = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    return await Promise.race([active.result, abort])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
    active.consumers--
    if (!active.consumers && active.bytes === undefined) {
      if (transfers.get(url) === active) transfers.delete(url)
      active.controller.abort()
    }
    trim()
  }
}
