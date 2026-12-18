export { CommerceProvider } from './CommerceContext.tsx'
export { useCommerce } from './useCommerce.ts'
export type { CommerceContextValue } from './useCommerce.ts'
export { CommerceStatusBar } from './CommerceStatusBar.tsx'
export { CatalogueView } from './CatalogueView.tsx'
export type { CatalogueViewProps, ProductsFetcher } from './CatalogueView.tsx'
export {
  CATALOGUE_MAX_SEARCH_LENGTH,
  CATALOGUE_PAGE_SIZE,
  CATALOGUE_SEARCH_DEBOUNCE_MS,
  CATALOGUE_SORT_OPTIONS,
  DEFAULT_CATALOGUE_QUERY,
  applyCataloguePageFailure,
  applyCataloguePageSuccess,
  areCatalogueQueriesEqual,
  beginCatalogueFetch,
  createInitialCatalogueBrowseState,
  formatCatalogueCardStock,
  formatCataloguePrice,
  hasActiveCatalogueFilters,
  isPurchasableStoreSelected,
  makeCatalogueItemKey,
  normalizeSearchInput,
  resolveInspectableDescriptor,
  toListProductsOptions,
} from './catalogueBrowse.ts'
export type {
  CardStockDisplay,
  CatalogueBrowseState,
  CatalogueBrowseStatus,
  CatalogueLoadMode,
  CatalogueQueryParams,
  CatalogueStockFilter,
  DescriptorMatchResult,
  SortOption,
} from './catalogueBrowse.ts'
export {
  CANONICAL_MALL_SLUG,
  CANONICAL_STORE_SLUG,
  applyCommerceFailure,
  applyCommerceSuccess,
  beginCommerceLoad,
  createInitialCommerceState,
  fetchMallCommerceSnapshot,
  formatMinorCurrency,
  formatStoreStatusLabel,
  lookupProductCommerce,
  lookupStoreCommerce,
  makeProductKey,
  presentProductCommerce,
  summarizeStoreCounts,
} from './catalogueState.ts'
export type {
  CommerceCatalogueSource,
  CommerceLoadResult,
  CommerceState,
  CommerceStatus,
  CommercialProductRecord,
  ProductCommerceView,
  StockPresentationKind,
} from './catalogueState.ts'
