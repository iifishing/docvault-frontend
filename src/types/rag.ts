export type RagSearchMode = 'HYBRID' | 'VECTOR_ONLY' | 'BM25_ONLY'

export interface RagSearchRequest {
  query: string
  mode?: RagSearchMode
  dirId?: string | null
  dirIds?: string[]
  suffixes?: string[]
  topK?: number
  searchAfter?: (number | string)[] | null
  rewriteEnabled?: boolean
  sessionId?: string
}

export interface RagHitVO {
  chunkId: string
  parentId: string
  fileId: string
  fileName: string
  suffix: string
  treePath: string
  sectionTitle: string
  pageNo: number
  pageStart: number
  pageEnd: number
  hasTable: boolean
  snippet: string
  parentContent: string
  score: number
  bm25Score: number
  vectorScore: number
  rrfScore: number
  canPdfJump: boolean
}

export interface RagSearchResponse {
  originalQuery: string
  rewrittenQuery: string
  subQueries: string[]
  mode: string
  degraded: boolean
  tookMs: number
  totalHits: number
  nextSearchAfter: (number | string)[] | null
  hits: RagHitVO[]
}

export interface RagChatRequest {
  query: string
  sessionId?: string
  dirId?: string | null
  dirIds?: string[]
  suffixes?: string[]
  mode?: RagSearchMode
  topK?: number
  useSemanticCache?: boolean
}

export interface RagCitationVO {
  index: number
  fileId: string
  fileName: string
  suffix: string
  pageNo: number
  pageStart: number
  pageEnd: number
  sectionTitle: string
  snippet: string
  score: number
  canPdfJump: boolean
  citationTag: string
}

export interface RagChatMetaEvent {
  sessionId: string
  originalQuery: string
  rewrittenQuery: string
  subQueries: string[]
  mode: string
  cacheHit: boolean
  cacheSimilarity: number
  degraded: boolean
  ttftMs: number
  citations: RagCitationVO[]
}

export interface RagChatDoneEvent {
  sessionId: string
  cacheHit: boolean
  degraded: boolean
  consumedTokens: number
  ttftMs: number
  totalMs: number
  citationCount: number
}

export interface RagCacheStatsVO {
  workspaceId: string
  hits: number
  misses: number
  invalidations: number
  hitRate: number
  semanticCacheEnabled: boolean
  semanticCacheThreshold: number
  llmDegradeToKeywordOnly: boolean
  bm25Weight: number
  vectorWeight: number
  rrfK: number
  topK: number
}
