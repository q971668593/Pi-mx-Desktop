import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { refreshSessionTree } from '@renderer/lib/rewind-metadata'
import type { TimelineItem } from '@renderer/stores/ui-store-types'
import { captureFocusFromUiStore } from '@renderer/lib/session-shell'
import { getSessionMessagesFromDiskViaIpc } from '@renderer/lib/session-history'
import { isCurrentSubagentSessionPreview } from '@renderer/lib/subagent-session-preview'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { getSessionNavigationToken, isSessionNavigationCurrent } from '@renderer/lib/session-navigation'
import { sanitizeHistoryTimeline } from '@renderer/lib/timeline-dedupe'

/**
 * Rewind / jump to a session tree entry (pi navigateTree semantics).
 * After success, timeline is rebuilt from disk with the new leaf tip — never waits on
 * a full worker restart for the UI update.
 */
export async function navigateSessionToEntry(targetId: string): Promise<boolean> {
  let stillCurrent = () => true
  console.log('[rewind] navigateSessionToEntry start, targetId=', targetId)
  try {
    if (isCurrentSubagentSessionPreview()) {
      toast.warning(i18n.t('composer:toast.subagentPreviewReadOnly'))
      return false
    }
    const st = useUIStore.getState()
    const fromHistory = st.historySessionFile
    const fromSessions = st.sessions.find((s) => s.sessionId === st.currentSessionId)?.sessionFile
    const file = fromHistory ?? fromSessions
    const navToken = getSessionNavigationToken()
    stillCurrent = () => {
      const latest = useUIStore.getState()
      return isSessionNavigationCurrent(navToken) && latest.currentSessionId === st.currentSessionId &&
        (!latest.historySessionFile || sessionFilesEqual(latest.historySessionFile, file))
    }
    console.log('[rewind] file resolution:', {
      fromHistory,
      fromSessions,
      file,
      currentSessionId: st.currentSessionId,
      targetId,
    })

    if (!file) {
      toast.warning('未找到会话文件，无法刷新时间线')
      return false
    }
    if (!targetId || !String(targetId).trim()) {
      toast.warning('无法回退：缺少消息节点 id')
      return false
    }

    // Bind + navigate on the session's worker (required for pi tree pointer).
    const r = (await ipcClient.invoke('session.navigateTree', {
      targetId,
      sessionFile: file,
      summarize: false,
    })) as {
      cancelled?: boolean
      error?: string
      editorText?: string
      leafId?: string | null
      sessionMeta?: { model?: string; thinkingLevel?: string }
    }
    console.log('[rewind] navigateTree response:', {
      cancelled: r?.cancelled,
      error: r?.error,
      leafId: r?.leafId,
      hasEditorText: !!(r?.editorText && r.editorText.length),
    })
    if (!stillCurrent()) return false
    if (r?.cancelled || r?.error) {
      toast.error(r?.error || '跳转已取消')
      return false
    }

    // 对话回退成功 → 同步恢复工作区文件到该节点时刻（pi-rewind 快照）。
    // 异步并行、不阻塞时间线刷新；结果用 toast 明确告知（没有快照时也要说清）。
    void (async () => {
      try {
        const res = (await ipcClient.invoke('rewind.restoreWorkspace', {
          sessionFile: file,
          targetId,
        })) as
          | { ok: true; restoredFiles: string[]; trashedFiles: string[] }
          | { ok: false; reason: string; error?: string }
        if (res.ok) {
          const nW = res.restoredFiles.length
          const nT = res.trashedFiles.length
          if (nW === 0 && nT === 0) {
            toast.success('已回退：工作区文件与该节点时刻一致，无需改动')
          } else {
            const parts: string[] = []
            if (nW > 0) parts.push(`还原 ${nW} 个文件`)
            if (nT > 0) parts.push(`${nT} 个新增文件已移入回收站`)
            toast.success(`已回退：${parts.join('，')}。git 暂存区未动，可在源代码管理里再决定。`, {
              duration: 6000,
            })
          }
        } else if (res.reason === 'no-checkpoint') {
          toast.warning('该节点之前没有文件快照（早于本次快照机制或该轮无文件改动），仅回退了对话。', {
            duration: 6000,
          })
        } else if (res.reason === 'no-repo') {
          // 非 git 工作区：不可能有快照，不打扰用户
        } else {
          toast.warning(`文件恢复未完成（${res.error || '未知原因'}），仅回退了对话。`, { duration: 6000 })
        }
      } catch {
        /* IPC 挂了不影响对话回退本身 */
      }
    })()

    const leafId = r?.leafId !== undefined ? r.leafId : targetId

    const editorText = typeof r?.editorText === 'string' ? r.editorText : ''
    if (editorText) st.setComposerPrefill(editorText)
    else st.setComposerPrefill(null)

    const { clearSessionHistoryCache, fetchSessionHistoryTail } = await import(
      '@renderer/lib/session-history'
    )
    clearSessionHistoryCache(file)

    if (!stillCurrent()) return false
    // Soft loading: keep current items visible while disk tail loads (no full skeleton flash).
    st.clearFileChanges()
    st.setRunState({
      status: 'idle',
      activeTool: undefined,
      activeToolStatus: undefined,
      activeRunId: undefined,
    })
    st.setWorkerLiveSnapshot({
      sessionId: st.currentSessionId,
      sessionFile: file,
      status: 'idle',
    })
    if (file) st.setSessionRuntimeRunning(file, false)
    useUIStore.setState({
      streamingAssistantId: null,
      agentTurnBootstrapping: false,
      optimisticPendingUserText: null,
    })

    try {
      // Disk path with explicit leaf — independent of worker survival after navigate.
      const hist = await fetchSessionHistoryTail(file, undefined, {
        bypassCache: true,
        leafId,
      })
      console.log('[rewind] history fetched:', {
        count: hist.items?.length,
        totalCount: hist.totalCount,
        error: hist.error,
        leafId,
      })
      if (!stillCurrent()) return false
      // Rewind to first user message may yield empty branch (leaf = parent of first = null).
      // That is a valid empty chat state — never leave historyLoading true or Timeline skeleton.
      if (hist.error) {
        const disk = await getSessionMessagesFromDiskViaIpc(file, leafId)
        if (!stillCurrent()) return false
        if (disk.error) {
          toast.error(hist.error || '回退后刷新历史失败')
          return false
        }
        const items = sanitizeHistoryTimeline((disk.items || []) as TimelineItem[])
        st.loadHistoryItems(items)
        st.setHistoryMeta(disk.totalCount ?? disk.sourceCount, disk.sourceCount, file)
      } else {
        const items = sanitizeHistoryTimeline((hist.items || []) as TimelineItem[])
        st.loadHistoryItems(items)
        st.setHistoryMeta(hist.totalCount ?? hist.sourceCount, hist.sourceCount, file)
      }

      st.setHistoryLoading(false)
      captureFocusFromUiStore()
      // Decision 1A: live worker model stays authoritative across rewind (pi CLI semantics);
      // commit it before refreshing display meta so older branch JSONL cannot overwrite it.
      const authoritativeMeta = r?.sessionMeta?.model ? r.sessionMeta : (r?.sessionMeta ?? hist.sessionMeta)
      if (authoritativeMeta?.model) st.setRunState({ model: authoritativeMeta.model })
      if (authoritativeMeta?.thinkingLevel) {
        st.setRunState({ thinkingLevel: authoritativeMeta.thinkingLevel })
      }
      void refreshSessionTree(file)
      const { applyComposerDisplayMeta, commitSessionDisplayMeta } = await import('@renderer/lib/session-display-meta')
      if (!stillCurrent()) return false
      if (r?.sessionMeta?.model || r?.sessionMeta?.thinkingLevel) {
        commitSessionDisplayMeta(file, r.sessionMeta)
      }
      await applyComposerDisplayMeta(authoritativeMeta)
    } finally {
      if (stillCurrent()) st.setHistoryLoading(false)
    }

    if (!stillCurrent()) return false
    toast.success(
      editorText
        ? '已回退：消息已填入输入框，可修改后重新发送'
        : '已跳转到该节点，可从此继续',
    )
    return true
  } catch (e: unknown) {
    if (!stillCurrent()) return false
    console.error('[rewind] navigateSessionToEntry error:', e)
    toast.error((e instanceof Error ? e.message : String(e)) || '回退失败')
    return false
  }
}
