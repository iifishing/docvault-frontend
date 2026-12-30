import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import {
  BookOpen,
  ExternalLink,
  FileSearch,
  FolderTree,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Table2,
  X,
  Zap,
} from 'lucide-react'
import { getFolders } from '@/api/file'
import {
  clearRagSession,
  getRagCacheStats,
  hybridSearch,
  streamRagChat,
} from '@/api/rag'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import {
  getDefaultPreviewBaseUrl,
  resolveFilePreviewUrl,
} from '@/utils/preview'
import type { FileItem } from '@/types/file'
import type {
  RagCacheStatsVO,
  RagCitationVO,
  RagHitVO,
  RagSearchMode,
  RagSearchResponse,
} from '@/types/rag'

interface ChatMessageItem {
  id: string
  role: 'user' | 'assistant'
  content: string
  rewrittenQuery?: string
  subQueries?: string[]
  citations?: RagCitationVO[]
  cacheHit?: boolean
  cacheSimilarity?: number
  degraded?: boolean
  ttftMs?: number
  totalMs?: number
  consumedTokens?: number
  streaming?: boolean
}

interface PreviewTarget {
  fileId: string
  fileName: string
  pageNo: number
  previewUrl: string
  sectionTitle?: string
}

const CITATION_TAG_REGEX = /(\[[^\]\n]+?\s+P\.\d+\])/g

function createSessionId() {
  return `rag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export default function AiWorkspacePage() {
  const [searchParams] = useSearchParams()
  const initialQuery = searchParams.get('q') || ''

  const [activeTab, setActiveTab] = useState<'chat' | 'search'>('chat')
  const [sessionId, setSessionId] = useState<string>(() => createSessionId())
  const [folders, setFolders] = useState<FileItem[]>([])
  const [selectedDirId, setSelectedDirId] = useState<string>('ALL')
  const [searchMode, setSearchMode] = useState<RagSearchMode>('HYBRID')
  const [useSemanticCache, setUseSemanticCache] = useState<boolean>(true)
  const [cacheStats, setCacheStats] = useState<RagCacheStatsVO | null>(null)

  // Chat state
  const [chatInput, setChatInput] = useState<string>(initialQuery)
  const [messages, setMessages] = useState<ChatMessageItem[]>([])
  const [isStreaming, setIsStreaming] = useState<boolean>(false)
  const abortRef = useRef<AbortController | null>(null)
  const chatBottomRef = useRef<HTMLDivElement | null>(null)

  // Hybrid search state
  const [searchInput, setSearchInput] = useState<string>(initialQuery)
  const [searching, setSearching] = useState<boolean>(false)
  const [searchResult, setSearchResult] = useState<RagSearchResponse | null>(null)

  // Right-pane PDF.js live preview state
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const [previewLoading, setPreviewLoading] = useState<boolean>(false)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)

  const refreshStats = () => {
    getRagCacheStats()
      .then((stats) => setCacheStats(stats))
      .catch(() => {
        // non-blocking stats widget
      })
  }

  useEffect(() => {
    getFolders(null)
      .then((dirs) => setFolders(dirs || []))
      .catch(() => setFolders([]))
    refreshStats()
  }, [])

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const latestCitations = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant' && messages[i].citations?.length) {
        return messages[i].citations!
      }
    }
    return []
  }, [messages])

  /**
   * 点击引用角标 [文件名 P.页码] 或检索命中项：
   * - 若右侧预览已打开同一文档，直接通过 postMessage 向 pdf.html 发送 DOCVAULT_PDF_GOTO_PAGE 零重载瞬时跳页；
   * - 否则签发短时 previewToken 加载 /preview/{fileId}?previewToken=...&page=N&embed=1。
   */
  const openCitationPreview = async (
    fileId: string,
    fileName: string,
    pageNo: number,
    sectionTitle?: string
  ) => {
    const safePage = Math.max(1, pageNo || 1)
    if (previewTarget && previewTarget.fileId === fileId && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        { type: 'DOCVAULT_PDF_GOTO_PAGE', page: safePage },
        window.location.origin
      )
      setPreviewTarget({
        ...previewTarget,
        pageNo: safePage,
        sectionTitle: sectionTitle ?? previewTarget.sectionTitle,
      })
      toast.success(`已定位至 ${fileName} 第 ${safePage} 页`)
      return
    }

    setPreviewLoading(true)
    try {
      const url = await resolveFilePreviewUrl(
        fileId,
        getDefaultPreviewBaseUrl(),
        safePage,
        true
      )
      setPreviewTarget({
        fileId,
        fileName,
        pageNo: safePage,
        previewUrl: url,
        sectionTitle,
      })
    } catch {
      toast.error('加载文档预览失败，请确认文档存在且具备读取权限')
    } finally {
      setPreviewLoading(false)
    }
  }

  const openCitationInNewTab = async () => {
    if (!previewTarget) return
    try {
      const fullUrl = await resolveFilePreviewUrl(
        previewTarget.fileId,
        getDefaultPreviewBaseUrl(),
        previewTarget.pageNo,
        false
      )
      window.open(fullUrl, '_blank', 'noopener,noreferrer')
    } catch {
      toast.error('打开新窗口预览失败')
    }
  }

  const handleStopStream = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setIsStreaming(false)
    setMessages((prev) =>
      prev.map((m) => (m.streaming ? { ...m, streaming: false } : m))
    )
    toast.info('已中止生成，未消耗 Token 额度将由后端自动退还')
  }

  const handleClearSession = async () => {
    abortRef.current?.abort()
    setIsStreaming(false)
    try {
      await clearRagSession(sessionId)
    } catch {
      // ignore
    }
    setMessages([])
    setSessionId(createSessionId())
    toast.success('已清空多轮对话上下文')
  }

  const handleSendChat = async () => {
    const q = chatInput.trim()
    if (!q || isStreaming) return

    const userMsg: ChatMessageItem = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: q,
    }
    const assistantId = `a-${Date.now() + 1}`
    const placeholder: ChatMessageItem = {
      id: assistantId,
      role: 'assistant',
      content: '',
      streaming: true,
    }

    setMessages((prev) => [...prev, userMsg, placeholder])
    setChatInput('')
    setIsStreaming(true)

    const controller = new AbortController()
    abortRef.current = controller

    try {
      await streamRagChat(
        {
          query: q,
          sessionId,
          dirId: selectedDirId === 'ALL' ? null : selectedDirId,
          mode: searchMode,
          topK: 5,
          useSemanticCache,
        },
        {
          onMeta: (meta) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      rewrittenQuery: meta.rewrittenQuery,
                      subQueries: meta.subQueries,
                      citations: meta.citations,
                      cacheHit: meta.cacheHit,
                      cacheSimilarity: meta.cacheSimilarity,
                      degraded: meta.degraded,
                      ttftMs: meta.ttftMs,
                    }
                  : m
              )
            )
          },
          onDelta: (deltaText) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: m.content + deltaText }
                  : m
              )
            )
          },
          onDone: (done) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      streaming: false,
                      consumedTokens: done.consumedTokens,
                      ttftMs: done.ttftMs,
                      totalMs: done.totalMs,
                      cacheHit: done.cacheHit,
                      degraded: done.degraded,
                    }
                  : m
              )
            )
            refreshStats()
          },
          onError: (errMsg) => {
            toast.error(errMsg)
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      streaming: false,
                      content: m.content || `请求失败：${errMsg}`,
                    }
                  : m
              )
            )
          },
        },
        controller.signal
      )
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        toast.error('流式问答连接异常')
      }
    } finally {
      setIsStreaming(false)
      abortRef.current = null
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m))
      )
    }
  }

  const handleHybridSearch = async () => {
    const q = searchInput.trim()
    if (!q || searching) return
    setSearching(true)
    try {
      const res = await hybridSearch({
        query: q,
        mode: searchMode,
        dirId: selectedDirId === 'ALL' ? null : selectedDirId,
        topK: 10,
        rewriteEnabled: searchMode === 'HYBRID',
      })
      setSearchResult(res)
    } catch {
      toast.error('全文混合检索失败')
    } finally {
      setSearching(false)
    }
  }

  const renderContentWithClickableCitations = (
    content: string,
    citations: RagCitationVO[] = []
  ) => {
    if (!content) return null
    const citationByTag = new Map<string, RagCitationVO>()
    for (const c of citations) {
      citationByTag.set(c.citationTag, c)
    }
    const parts = content.split(CITATION_TAG_REGEX)
    return parts.map((part, idx) => {
      const matched = citationByTag.get(part)
      if (matched) {
        return (
          <button
            key={`${part}-${idx}`}
            type='button'
            onClick={() =>
              void openCitationPreview(
                matched.fileId,
                matched.fileName,
                matched.pageNo,
                matched.sectionTitle
              )
            }
            className='mx-0.5 inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary transition hover:bg-primary/20'
            title={`点击跳转到 ${matched.fileName} 第 ${matched.pageNo} 页`}
          >
            <BookOpen className='size-3' />
            <span>{part}</span>
          </button>
        )
      }
      return (
        <span key={idx} className='whitespace-pre-wrap'>
          {part}
        </span>
      )
    })
  }

  return (
    <div className='flex h-[calc(100vh-4rem)] flex-col gap-3 p-4'>
      {/* 顶部治理控制栏 */}
      <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 shadow-xs'>
        <div className='flex items-center gap-2.5'>
          <div className='flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary'>
            <Sparkles className='size-5' />
          </div>
          <div>
            <h1 className='text-base font-semibold'>
              AI 智能检索与知识库问答
            </h1>
            <p className='text-xs text-muted-foreground'>
              ES 行级权限下推 · BM25+kNN 混合重排 · 版本感知语义缓存 · PDF.js 页码溯源
            </p>
          </div>
        </div>

        <div className='flex flex-wrap items-center gap-3'>
          {/* 目录权限范围下推 */}
          <div className='flex items-center gap-1.5'>
            <FolderTree className='size-4 text-muted-foreground' />
            <Select value={selectedDirId} onValueChange={setSelectedDirId}>
              <SelectTrigger className='h-8 w-[170px] text-xs'>
                <SelectValue placeholder='空间全部目录' />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='ALL'>当前空间全部目录</SelectItem>
                {folders.map((dir) => (
                  <SelectItem key={dir.id} value={dir.id}>
                    {dir.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* 检索模式切换 */}
          <Select
            value={searchMode}
            onValueChange={(v) => setSearchMode(v as RagSearchMode)}
          >
            <SelectTrigger className='h-8 w-[145px] text-xs'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='HYBRID'>混合 RAG (RRF)</SelectItem>
              <SelectItem value='VECTOR_ONLY'>纯向量 (kNN)</SelectItem>
              <SelectItem value='BM25_ONLY'>纯关键词 (BM25)</SelectItem>
            </SelectContent>
          </Select>

          {/* 语义缓存开关 */}
          <div className='flex items-center gap-2 rounded-md border px-2.5 py-1'>
            <Switch
              id='semantic-cache-toggle'
              checked={useSemanticCache}
              onCheckedChange={setUseSemanticCache}
            />
            <Label htmlFor='semantic-cache-toggle' className='text-xs'>
              版本语义缓存
            </Label>
          </div>

          {cacheStats ? (
            <div className='hidden items-center gap-1.5 text-xs text-muted-foreground xl:flex'>
              <Badge variant='secondary' className='font-mono text-[11px]'>
                命中率 {(cacheStats.hitRate * 100).toFixed(0)}% (H:{cacheStats.hits}/M:{cacheStats.misses})
              </Badge>
              {cacheStats.llmDegradeToKeywordOnly ? (
                <Badge variant='destructive' className='text-[11px]'>
                  Nacos 关键词降级中
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* 主双栏区域：左侧问答/检索，右侧 PDF.js 联动预览 */}
      <div className='grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12'>
        <div
          className={cn(
            'flex min-h-0 flex-col rounded-xl border bg-card shadow-xs',
            previewTarget ? 'lg:col-span-7' : 'lg:col-span-12'
          )}
        >
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as 'chat' | 'search')}
            className='flex min-h-0 flex-1 flex-col'
          >
            <div className='flex items-center justify-between border-b px-4 py-2'>
              <TabsList className='h-8'>
                <TabsTrigger value='chat' className='gap-1.5 text-xs'>
                  <Sparkles className='size-3.5' />
                  多轮流式溯源问答
                </TabsTrigger>
                <TabsTrigger value='search' className='gap-1.5 text-xs'>
                  <FileSearch className='size-3.5' />
                  正文混合检索
                </TabsTrigger>
              </TabsList>

              {activeTab === 'chat' ? (
                <Button
                  variant='ghost'
                  size='sm'
                  className='h-7 gap-1 text-xs text-muted-foreground'
                  onClick={() => void handleClearSession()}
                >
                  <RotateCcw className='size-3.5' />
                  清空会话
                </Button>
              ) : null}
            </div>

            {/* Tab 1: 多轮流式问答 */}
            <TabsContent
              value='chat'
              className='m-0 flex min-h-0 flex-1 flex-col'
            >
              <ScrollArea className='min-h-0 flex-1 px-4 py-3'>
                {messages.length === 0 ? (
                  <div className='flex h-[320px] flex-col items-center justify-center gap-3 text-center text-muted-foreground'>
                    <Sparkles className='size-10 opacity-30' />
                    <div className='space-y-1'>
                      <p className='text-sm font-medium text-foreground'>
                        基于当前工作空间权限内文档发起提问
                      </p>
                      <p className='text-xs'>
                        支持多轮指代追问、跨文档对比拆解、版本感知语义缓存毫秒级响应，以及点击 [文件名 P.页码] 直达 PDF 对应页
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className='space-y-4 pb-4'>
                    {messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={cn(
                          'flex flex-col gap-1.5',
                          msg.role === 'user' ? 'items-end' : 'items-start'
                        )}
                      >
                        <div
                          className={cn(
                            'max-w-[92%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed',
                            msg.role === 'user'
                              ? 'bg-primary text-primary-foreground'
                              : 'border bg-muted/40 text-foreground'
                          )}
                        >
                          {msg.role === 'assistant' ? (
                            <div className='space-y-2'>
                              {/* 元信息徽章行 */}
                              <div className='flex flex-wrap items-center gap-1.5'>
                                {msg.cacheHit ? (
                                  <Badge className='gap-1 bg-emerald-600 text-[11px] text-white hover:bg-emerald-600'>
                                    <Zap className='size-3' />
                                    语义缓存命中 · {msg.ttftMs ?? 0}ms
                                    {msg.cacheSimilarity
                                      ? ` (cos=${msg.cacheSimilarity.toFixed(3)})`
                                      : ''}
                                  </Badge>
                                ) : msg.ttftMs !== undefined ? (
                                  <Badge
                                    variant='outline'
                                    className='font-mono text-[11px]'
                                  >
                                    TTFT {msg.ttftMs}ms
                                    {msg.consumedTokens !== undefined
                                      ? ` · ${msg.consumedTokens} tokens`
                                      : ''}
                                  </Badge>
                                ) : null}
                                {msg.degraded ? (
                                  <Badge
                                    variant='destructive'
                                    className='text-[11px]'
                                  >
                                    关键词降级模式
                                  </Badge>
                                ) : null}
                                {msg.rewrittenQuery &&
                                msg.rewrittenQuery !== '' &&
                                msg.subQueries &&
                                msg.subQueries.length > 1 ? (
                                  <Badge
                                    variant='secondary'
                                    className='text-[11px]'
                                  >
                                    并行拆解 {msg.subQueries.length} 路子查询
                                  </Badge>
                                ) : null}
                              </div>

                              {/* 回答正文（内嵌可点击 [文件名 P.页码]） */}
                              <div className='text-sm leading-6'>
                                {renderContentWithClickableCitations(
                                  msg.content,
                                  msg.citations
                                )}
                                {msg.streaming ? (
                                  <span className='ml-1 inline-block h-4 w-1.5 animate-pulse bg-primary align-middle' />
                                ) : null}
                              </div>

                              {/* 引用证据卡片条 */}
                              {msg.citations && msg.citations.length > 0 ? (
                                <div className='pt-1'>
                                  <Separator className='mb-2' />
                                  <div className='flex flex-wrap gap-1.5'>
                                    {msg.citations.map((c) => (
                                      <button
                                        key={`${msg.id}-${c.index}-${c.fileId}-${c.pageNo}`}
                                        type='button'
                                        onClick={() =>
                                          void openCitationPreview(
                                            c.fileId,
                                            c.fileName,
                                            c.pageNo,
                                            c.sectionTitle
                                          )
                                        }
                                        className='inline-flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs transition hover:border-primary hover:text-primary'
                                      >
                                        <BookOpen className='size-3 shrink-0' />
                                        <span className='max-w-[180px] truncate'>
                                          {c.fileName}
                                        </span>
                                        <span className='font-mono text-[11px] text-primary'>
                                          P.{c.pageNo}
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <span className='whitespace-pre-wrap'>
                              {msg.content}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                    <div ref={chatBottomRef} />
                  </div>
                )}
              </ScrollArea>

              {/* 底部提问输入框 */}
              <div className='border-t p-3'>
                <div className='flex items-center gap-2'>
                  <Input
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        void handleSendChat()
                      }
                    }}
                    placeholder='输入问题（支持追问“它的默认阈值是多少？”或“对比 A 和 B 的区别”）…'
                    disabled={isStreaming}
                  />
                  {isStreaming ? (
                    <Button
                      variant='destructive'
                      size='sm'
                      className='shrink-0 gap-1'
                      onClick={handleStopStream}
                    >
                      <Square className='size-3.5' />
                      停止
                    </Button>
                  ) : (
                    <Button
                      size='sm'
                      className='shrink-0 gap-1'
                      disabled={!chatInput.trim()}
                      onClick={() => void handleSendChat()}
                    >
                      <Send className='size-3.5' />
                      发送
                    </Button>
                  )}
                </div>
              </div>
            </TabsContent>

            {/* Tab 2: 正文混合检索 */}
            <TabsContent
              value='search'
              className='m-0 flex min-h-0 flex-1 flex-col'
            >
              <div className='border-b p-3'>
                <div className='flex items-center gap-2'>
                  <Input
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void handleHybridSearch()
                      }
                    }}
                    placeholder='输入错误码、配置参数、专业术语或自然语言检索文档正文…'
                  />
                  <Button
                    size='sm'
                    className='shrink-0 gap-1'
                    disabled={searching || !searchInput.trim()}
                    onClick={() => void handleHybridSearch()}
                  >
                    {searching ? (
                      <Loader2 className='size-3.5 animate-spin' />
                    ) : (
                      <FileSearch className='size-3.5' />
                    )}
                    检索
                  </Button>
                </div>
                {searchResult ? (
                  <div className='mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground'>
                    <span>
                      命中 <strong className='text-foreground'>{searchResult.totalHits}</strong> 个父块证据
                    </span>
                    <span>·</span>
                    <span>耗时 {searchResult.tookMs} ms</span>
                    <span>·</span>
                    <span>模式 {searchResult.mode}</span>
                    {searchResult.subQueries.length > 1 ? (
                      <Badge variant='secondary' className='text-[11px]'>
                        子查询：{searchResult.subQueries.join(' / ')}
                      </Badge>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <ScrollArea className='min-h-0 flex-1 px-4 py-3'>
                {!searchResult || searchResult.hits.length === 0 ? (
                  <div className='flex h-[280px] flex-col items-center justify-center gap-2 text-sm text-muted-foreground'>
                    <FileSearch className='size-9 opacity-30' />
                    <p>输入关键词或语义问题以检索空间内已索引文档</p>
                  </div>
                ) : (
                  <div className='space-y-3 pb-4'>
                    {searchResult.hits.map((hit: RagHitVO, i) => (
                      <div
                        key={hit.chunkId}
                        className='rounded-lg border p-3 transition hover:border-primary/60'
                      >
                        <div className='flex flex-wrap items-center justify-between gap-2'>
                          <div className='flex items-center gap-2'>
                            <Badge variant='outline' className='font-mono text-[11px]'>
                              #{i + 1}
                            </Badge>
                            <span className='text-sm font-medium'>
                              {hit.fileName}
                            </span>
                            <Badge variant='secondary' className='font-mono text-[11px]'>
                              P.{hit.pageNo}
                            </Badge>
                            {hit.hasTable ? (
                              <Badge variant='outline' className='gap-1 text-[11px]'>
                                <Table2 className='size-3' />
                                含整表
                              </Badge>
                            ) : null}
                          </div>
                          <div className='flex items-center gap-2'>
                            <span className='font-mono text-[11px] text-muted-foreground'>
                              Score {hit.score.toFixed(3)} (BM25:{hit.bm25Score.toFixed(2)} / Vec:{hit.vectorScore.toFixed(2)})
                            </span>
                            <Button
                              size='sm'
                              variant='outline'
                              className='h-7 gap-1 text-xs'
                              onClick={() =>
                                void openCitationPreview(
                                  hit.fileId,
                                  hit.fileName,
                                  hit.pageNo,
                                  hit.sectionTitle
                                )
                              }
                            >
                              <BookOpen className='size-3' />
                              定位第 {hit.pageNo} 页
                            </Button>
                          </div>
                        </div>
                        {hit.sectionTitle ? (
                          <p className='mt-1 text-xs font-medium text-muted-foreground'>
                            章节：{hit.sectionTitle}
                          </p>
                        ) : null}
                        <p className='mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground'>
                          {hit.snippet.replace(/<\/?em>/g, '')}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </TabsContent>
          </Tabs>
        </div>

        {/* 右侧分屏 PDF.js 实时跳页预览面板 */}
        {previewTarget ? (
          <div className='flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs lg:col-span-5'>
            <div className='flex items-center justify-between gap-2 border-b px-3 py-2'>
              <div className='flex min-w-0 items-center gap-2'>
                <BookOpen className='size-4 shrink-0 text-primary' />
                <span className='truncate text-xs font-medium'>
                  {previewTarget.fileName}
                </span>
                <Badge variant='secondary' className='shrink-0 font-mono text-[11px]'>
                  P.{previewTarget.pageNo}
                </Badge>
              </div>
              <div className='flex shrink-0 items-center gap-1'>
                <Button
                  size='icon'
                  variant='ghost'
                  className='size-7'
                  title='在新标签页打开'
                  onClick={() => void openCitationInNewTab()}
                >
                  <ExternalLink className='size-3.5' />
                </Button>
                <Button
                  size='icon'
                  variant='ghost'
                  className='size-7'
                  title='关闭预览面板'
                  onClick={() => setPreviewTarget(null)}
                >
                  <X className='size-3.5' />
                </Button>
              </div>
            </div>

            <div className='relative min-h-0 flex-1 bg-muted/20'>
              {previewLoading ? (
                <div className='flex h-full items-center justify-center gap-2 text-xs text-muted-foreground'>
                  <Loader2 className='size-4 animate-spin' />
                  正在加载 PDF.js 预览并定位至第 {previewTarget.pageNo} 页…
                </div>
              ) : (
                <iframe
                  ref={iframeRef}
                  src={previewTarget.previewUrl}
                  title={previewTarget.fileName}
                  className='h-full w-full border-0'
                />
              )}
            </div>

            {latestCitations.length > 1 ? (
              <div className='flex items-center gap-1.5 overflow-x-auto border-t bg-muted/30 px-3 py-2'>
                <span className='shrink-0 text-[11px] text-muted-foreground'>
                  快速跳页：
                </span>
                {latestCitations.map((c) => (
                  <button
                    key={`quick-${c.index}-${c.fileId}-${c.pageNo}`}
                    type='button'
                    onClick={() =>
                      void openCitationPreview(
                        c.fileId,
                        c.fileName,
                        c.pageNo,
                        c.sectionTitle
                      )
                    }
                    className={cn(
                      'shrink-0 rounded border px-2 py-0.5 text-[11px] transition',
                      previewTarget.fileId === c.fileId &&
                        previewTarget.pageNo === c.pageNo
                        ? 'border-primary bg-primary/10 font-medium text-primary'
                        : 'bg-background hover:border-primary/50'
                    )}
                  >
                    {c.fileName.length > 14
                      ? `${c.fileName.slice(0, 14)}…`
                      : c.fileName}{' '}
                    P.{c.pageNo}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
