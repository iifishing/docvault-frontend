import { request, redirectToLoginDueToUnauthorized } from '@/api/request'
import { getRequestLangHeader } from '@/i18n'
import { getCurrentWorkspaceId } from '@/store/workspace'
import type {
  RagCacheStatsVO,
  RagChatDoneEvent,
  RagChatMetaEvent,
  RagChatRequest,
  RagSearchRequest,
  RagSearchResponse,
} from '@/types/rag'

export function hybridSearch(payload: RagSearchRequest) {
  return request.post<RagSearchResponse>('/apis/rag/search', payload)
}

export function clearRagSession(sessionId: string) {
  return request.delete<void>(`/apis/rag/sessions/${encodeURIComponent(sessionId)}`)
}

export function getRagCacheStats() {
  return request.get<RagCacheStatsVO>('/apis/rag/cache/stats')
}

export interface StreamRagChatCallbacks {
  onMeta?: (meta: RagChatMetaEvent) => void
  onDelta?: (text: string) => void
  onDone?: (done: RagChatDoneEvent) => void
  onError?: (message: string, code?: number) => void
}

/**
 * 基于原生 fetch + ReadableStream 消费 M5 流式溯源问答 SSE（支持 AbortController 中途断流触发配额退差）。
 */
export async function streamRagChat(
  payload: RagChatRequest,
  callbacks: StreamRagChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const workspaceId = getCurrentWorkspaceId()
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    lang: getRequestLangHeader(),
  }
  if (workspaceId) {
    headers['X-Workspace-Id'] = workspaceId
  }

  const response = await fetch(`${baseUrl}/apis/rag/chat/stream`, {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(payload),
    signal,
  })

  if (response.status === 401) {
    redirectToLoginDueToUnauthorized()
    return
  }

  if (!response.ok || !response.body) {
    let errMsg = `请求失败 (${response.status})`
    try {
      const json = (await response.json()) as { msg?: string; message?: string }
      errMsg = json.msg || json.message || errMsg
    } catch {
      // ignore non-JSON body
    }
    callbacks.onError?.(errMsg, response.status)
    return
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const processBlock = (block: string) => {
    let eventName = 'message'
    const dataLines: string[] = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const colonIdx = line.indexOf(':')
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
      let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') eventName = value.trim()
      if (field === 'data') dataLines.push(value)
    }
    if (dataLines.length === 0) return

    try {
      const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>
      if (eventName === 'meta') {
        callbacks.onMeta?.(parsed as unknown as RagChatMetaEvent)
      } else if (eventName === 'delta') {
        const text = typeof parsed.text === 'string' ? parsed.text : ''
        if (text) callbacks.onDelta?.(text)
      } else if (eventName === 'done') {
        callbacks.onDone?.(parsed as unknown as RagChatDoneEvent)
      } else if (eventName === 'error') {
        callbacks.onError?.(
          String(parsed.message || '知识库问答失败'),
          typeof parsed.code === 'number' ? parsed.code : 500
        )
      }
    } catch {
      // ignore malformed heartbeat
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        processBlock(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + 2)
        boundary = buffer.indexOf('\n\n')
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) {
      processBlock(buffer)
    }
  } finally {
    reader.releaseLock()
  }
}
