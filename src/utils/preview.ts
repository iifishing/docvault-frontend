import { toast } from 'sonner'
import { getPreviewToken } from '@/api/file'
import i18n from '@/i18n'
import type { FileItem } from '@/types/file'

const PREVIEW_NAVIGATION_PREFIX = 'free-fs-preview-navigation:'
const IMAGE_SUFFIXES = new Set(['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg'])
const VIDEO_SUFFIXES = new Set(['mp4', 'avi', 'mkv', 'mov', 'wmv', 'flv', 'webm'])

function getPreviewCategory(file: FileItem): 'image' | 'video' | null {
  const suffix = file.suffix?.toLowerCase() || ''
  if (IMAGE_SUFFIXES.has(suffix)) return 'image'
  if (VIDEO_SUFFIXES.has(suffix)) return 'video'
  return null
}

function createNavigationSessionId() {
  const cryptoApi = globalThis.crypto

  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }

  // randomUUID is unavailable on the HTTP origin used by the local server.
  if (typeof cryptoApi?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoApi.getRandomValues(bytes)
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function createNavigationSession(currentFile: FileItem, files: FileItem[]) {
  const category = getPreviewCategory(currentFile)
  if (!category) return null

  const ids = files
    .filter((file) => !file.isDir && getPreviewCategory(file) === category)
    .map((file) => file.id)
  if (ids.length < 2 || !ids.includes(currentFile.id)) return null

  const sessionId = createNavigationSessionId()
  try {
    localStorage.setItem(
      `${PREVIEW_NAVIGATION_PREFIX}${sessionId}`,
      JSON.stringify({ ids, createdAt: Date.now() })
    )
  } catch {
    // Preview still works when browser storage is unavailable.
  }
  return sessionId
}

export function getDefaultPreviewBaseUrl(): string {
  const apiBase = import.meta.env.VITE_API_BASE_URL || ''
  return apiBase.replace(/\/+$/, '')
}

/**
 * 签发短时预览令牌并构造支持 PDF.js 页码跳转（?page=N）与内嵌模式（?embed=1）的预览 URL
 */
export async function resolveFilePreviewUrl(
  fileId: string,
  previewBaseUrl: string = getDefaultPreviewBaseUrl(),
  pageNo?: number,
  embed = false
): Promise<string> {
  const token = await getPreviewToken(fileId)
  const params = new URLSearchParams()
  params.set('previewToken', token)
  if (pageNo && Number.isInteger(pageNo) && pageNo > 0) {
    params.set('page', String(pageNo))
  }
  if (embed) {
    params.set('embed', '1')
  }
  const normalizedBase = previewBaseUrl.replace(/\/+$/, '')
  return `${normalizedBase}/preview/${fileId}?${params.toString()}`
}

/**
 * 通过短时预览令牌打开文件预览页（支持可选 PDF.js 目标页码定位）
 */
export async function openFilePreviewWithToken(
  file: FileItem,
  previewBaseUrl: string,
  navigationFiles: FileItem[] = [],
  pageNo?: number
) {
  const fileId = file.id
  const navigationSession = createNavigationSession(file, navigationFiles)
  const previewWindow = window.open('', '_blank')

  if (!previewWindow) {
    toast.error(i18n.t('common:preview.popupBlocked'))
    return
  }

  try {
    const token = await getPreviewToken(fileId)
    const navigationParam = navigationSession
      ? `&navSession=${encodeURIComponent(navigationSession)}`
      : ''
    const pageParam =
      pageNo && Number.isInteger(pageNo) && pageNo > 0
        ? `&page=${pageNo}`
        : ''
    const previewUrl = `${previewBaseUrl}/preview/${fileId}?previewToken=${encodeURIComponent(token)}${navigationParam}${pageParam}`
    previewWindow.location.href = previewUrl
  } catch (error) {
    previewWindow.close()
    toast.error(i18n.t('common:preview.tokenFailed'))
  }
}
