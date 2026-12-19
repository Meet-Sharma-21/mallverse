import type { FloorSummary, StoreSummary } from '../api/index.ts'
import type { DirectoryStoreRecord } from '../world/atrium/layout.ts'

type DirectoryMatch = 'matched-active' | 'matched-planned' | 'backend-only' | 'spatial-only' | 'conflict'

export type DirectoryEntry = Readonly<{
  slug: string
  floorCode: string | null
  spatial?: DirectoryStoreRecord
  commercial?: StoreSummary
  match: DirectoryMatch
  showroom: boolean
}>

function indexUnique<T>(items: readonly T[], key: (item: T) => string) {
  const index = new Map<string, T>()
  const duplicates = new Set<string>()
  for (const item of items) {
    const id = key(item)
    if (index.has(id)) duplicates.add(id)
    else index.set(id, item)
  }
  return { index, duplicates }
}

export function reconcileDirectory(
  layout: { mallSlug: string; floorCodes: readonly string[]; stores: readonly DirectoryStoreRecord[] },
  backend: { mallSlug: string; floors: readonly FloorSummary[]; stores: readonly StoreSummary[] } | null,
) {
  const scopeConflict = !!backend && backend.mallSlug !== layout.mallSlug
  const local = indexUnique(layout.stores, store => store.id)
  const floors = indexUnique(scopeConflict ? [] : backend?.floors ?? [], floor => floor.code)
  const remote = indexUnique(scopeConflict ? [] : backend?.stores ?? [], store => store.slug)
  const floorCodes = new Set(layout.floorCodes)
  const entries: DirectoryEntry[] = []

  for (const slug of new Set([...local.index.keys(), ...remote.index.keys()])) {
    const spatial = local.index.get(slug)
    const commercial = remote.index.get(slug)
    const remoteFloor = commercial && floors.index.get(commercial.floor.code)
    const conflict = scopeConflict || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
      local.duplicates.has(slug) || remote.duplicates.has(slug) ||
      !!spatial && !floorCodes.has(spatial.level) ||
      !!commercial && (!remoteFloor || floors.duplicates.has(commercial.floor.code) ||
        remoteFloor.ordinal !== commercial.floor.ordinal ||
        !!spatial && (spatial.level !== commercial.floor.code || spatial.floorIndex !== commercial.floor.ordinal))
    const match: DirectoryMatch = conflict ? 'conflict' : !commercial ? 'spatial-only' : !spatial ? 'backend-only'
      : commercial.status === 'active' ? 'matched-active' : 'matched-planned'
    entries.push({
      slug,
      floorCode: spatial?.level ?? (remoteFloor && !floors.duplicates.has(remoteFloor.code) ? remoteFloor.code : null),
      spatial, commercial, match,
      showroom: !conflict && spatial?.id === 'nextech' && spatial.level === 'G' && spatial.status === 'showroom-preview',
    })
  }

  return {
    entries,
    floors: [...new Set([...layout.floorCodes, ...floors.index.keys()])].map(code => ({
      code, name: floors.duplicates.has(code) ? undefined : floors.index.get(code)?.name,
      spatial: floorCodes.has(code),
    })),
  }
}
