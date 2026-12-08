import { useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Send, Square, Upload, Plus, Sparkles, Loader2 } from '@renderer/components/icons'
import { formatShortcut, readShortcutBindings } from '@renderer/lib/shortcut-bindings'
import { useUIStore } from '@renderer/stores/ui-store'
import { usePaneSessionIdentity, usePaneSessionState } from '@renderer/stores/pane-session-context'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { cn } from '@renderer/lib/utils'
import {
  AttachmentMeta,
  serializeRichInput,
  renderRichTextFromPlain,
  renderRichFromSegments,
  placeCaretAtEnd,
  attachmentChipKey,
  type Segment,
} from './attachments'
import { AttachmentChip } from './attachment-chip'
import { ImageLightbox } from '@renderer/components/ui/image-lightbox'
import { rememberImagePreviewDataUrl } from '@renderer/features/timeline/clipboard-image-chip'
import type { StagedImage } from './attachments'
import { ComposerModelStrip } from './composer-model-strip'
import { ComposerToolsMenu } from './composer-tools-menu'
import { ComposerPurgeToggle } from './composer-purge-toggle'
import { ComposerPolishPreview, ComposerPolishUndoBanner } from './composer-polish-preview'
import { usePromptPolish } from './use-prompt-polish'
import { PromptSnippetsMenu } from './prompt-snippets-menu'
import { ComposerMetricsInline } from './composer-metrics-inline'
import { ComposerPendingQueue } from './composer-pending-queue'
import { restoreQueuedToComposer } from '@renderer/lib/composer-queue-restore'
import { ComposerAdapterWidgetHost } from './composer-adapter-widget-host'
import { useComposerMetrics } from './use-composer-metrics'
import { refreshComposerRunDisplay } from '@renderer/lib/composer-run-display'
import { useComposerInputHistory } from './use-composer-input-history'
import { RichInput, syncRichInputEmpty } from './rich-input'
import { hideAllDelayedTooltips } from './delayed-tooltip'
import { ipcClient } from '@renderer/lib/ipc-client'
import {
  applyLiveSnapshotToView,
  fetchWorkerLiveSnapshot,
  isSessionPreviewComposeLocked,
  isViewingWorkerBoundSession,
  composerTurnActive,
} from '@renderer/lib/session-worker-sync'
import { useSessionChrome } from '@renderer/lib/session-chrome'
import { hasPendingExtensionUiForSession, useExtensionUIStore } from '@renderer/stores/extension-ui-store'
import { insertTextAtCursor } from './composer-editor-caret'
import { makeComposerEditorAdapter } from './composer-editor-adapter'
import { useComposerSlash } from './use-composer-slash'
import { ComposerSlashPopover } from './composer-slash-popover'
import { useComposerSend } from './use-composer-send'
import { ComposerCompactionBanner } from './composer-compaction-banner'
import { ComposerRetryBanner, useViewRetryInfo } from './composer-retry-banner'
import { useComposerAttachments } from './use-composer-attachments'
import { useComposerKeyDown } from './use-composer-keydown'
import { useComposerFileSearch } from './use-composer-file-search'
import { ComposerFilePopover } from './composer-file-popover'
import { useComposerKbSearch } from './use-composer-kb-search'
import { ComposerKbPopover } from './composer-kb-popover'
import { useKbComposerInsert, loadKbChip } from '@renderer/features/knowledge/kb-composer'
import { insertAttachmentAtCursor } from './attachments'
import { ComposerAgentActivity } from './composer-agent-activity'
import { isSubagentSessionPreview } from '@renderer/lib/subagent-session-preview'
import { switchSessionInPlace } from '@renderer/lib/activate-workspace'
import { hydrateSessionView } from '@renderer/lib/session-shell'
import { useAdaptivePoll } from '@renderer/lib/use-adaptive-poll'
import { onAppEvent } from '@renderer/lib/ipc-client'
import {
  composerDraftContextKey,
  hydrateTransientComposerDraft,
  readTransientComposerDraft,
  rememberTransientComposerDraft,
  readTransientComposerImages,
  rememberTransientComposerImages,
} from './composer-transient-draft'

const prewarmedWorkspaces = new Set<string>()

/** Fire-and-forget worker start for a new chat; at most once per workspace per app run. */
function prewarmWorkspaceWorker(workspace: string): void {
  if (prewarmedWorkspaces.has(workspace)) return
  prewarmedWorkspaces.add(workspace)
  void ipcClient.invoke('workspace.ensureWorker', { path: workspace }).catch(() => {
    prewarmedWorkspaces.delete(workspace)
  })
}

function shouldPollSnapshot(historySessionFile: string | null | undefined): boolean {
  if (!historySessionFile) return false
  const s = useUIStore.getState()
  if (s.historySessionFile !== historySessionFile) return false
  return composerTurnActive({
    historySessionFile: s.historySessionFile,
    workerLiveSnapshot: s.workerLiveSnapshot,
    sessionRuntimeRunning: s.sessionRuntimeRunning,
  })
}

export function Composer() {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<AttachmentMeta[]>([])
  // 暂存图片不进入 contenteditable：粘贴图片不产生编辑器 DOM 变更，原生撤销栈保持干净。
  const [stagedImages, setStagedImages] = useState<StagedImage[]>([])
  const stagedImagesRef = useRef<StagedImage[]>([])
  const [previewImage, setPreviewImage] = useState<StagedImage | null>(null)
  const [isDragActive, setIsDragActive] = useState(false)
  const dragDepth = useRef(0)
  const editorRef = useRef<HTMLDivElement>(null)
  const slashPopoverAnchorRef = useRef<HTMLDivElement>(null)
  const {
    isActive,
    workspace: currentWorkspace,
    sessionId: currentSessionId,
    sessionFile: historySessionFile,
  } = usePaneSessionIdentity()
  const globalSubagentSessionGroup = useUIStore((s) => s.subagentSessionGroup)
  const subagentSessionGroup = isActive ? globalSubagentSessionGroup : null
  const workerLiveSnapshot = usePaneSessionState((s) => s.workerLiveSnapshot)
  const globalEphemeralSandboxDraft = useUIStore((s) => s.ephemeralSandboxDraft)
  const ephemeralSandboxDraft = isActive ? globalEphemeralSandboxDraft : false
  const globalPendingNew = useUIStore((s) => s.pendingNewSessionPlaceholder)
  const pendingNew = isActive ? globalPendingNew : false
  const draftContextKey = composerDraftContextKey({
    currentWorkspace,
    currentSessionId,
    historySessionFile,
    ephemeralSandboxDraft,
    pendingNewSessionPlaceholder: pendingNew,
  })
  const canCompose = !!currentWorkspace || ephemeralSandboxDraft
  const readOnlySubagentPreview = useMemo(
    () => (isActive ? isSubagentSessionPreview(subagentSessionGroup, historySessionFile) : false),
    [historySessionFile, isActive, subagentSessionGroup],
  )
  const sessionPreview = useMemo(
    () =>
      !ephemeralSandboxDraft &&
      !pendingNew &&
      !!historySessionFile &&
      isSessionPreviewComposeLocked(
        historySessionFile,
        workerLiveSnapshot.sessionFile,
        workerLiveSnapshot.status,
        readOnlySubagentPreview,
      ),
    [
      ephemeralSandboxDraft,
      pendingNew,
      historySessionFile,
      workerLiveSnapshot.sessionFile,
      workerLiveSnapshot.status,
      readOnlySubagentPreview,
    ],
  )
  const canSendMessages = canCompose && !sessionPreview
  const extensionDialogOpen = useExtensionUIStore((s) =>
    hasPendingExtensionUiForSession(s, historySessionFile),
  )
  const retrying = useViewRetryInfo() != null
  const sessionChrome = useSessionChrome({ extensionDialogOpen, retrying })
  const isRunning = sessionChrome.canStop || sessionChrome.showSpinner
  const showComposerStop = sessionChrome.canStop
  const runModel = usePaneSessionState((s) => s.runState.model)
  const sessionListModel = useUIStore((s) =>
    !runModel && historySessionFile
      ? s.sessions.find((x) => sessionFilesEqual(x.sessionFile, historySessionFile))?.modelId
      : undefined,
  )
  const model = runModel || sessionListModel
  const thinkingLevel = usePaneSessionState((s) => s.runState.thinkingLevel)
  const globalModelPickerOpen = useUIStore((s) => s.modelPickerOpen)
  const modelPickerOpen = isActive && globalModelPickerOpen
  const setModelPickerOpen = useUIStore((s) => s.setModelPickerOpen)
  const globalThinkingPickerOpen = useUIStore((s) => s.thinkingPickerOpen)
  const thinkingPickerOpen = isActive && globalThinkingPickerOpen
  const setThinkingPickerOpen = useUIStore((s) => s.setThinkingPickerOpen)
  const [composerFocused, setComposerFocused] = useState(false)
  const [editorRevision, setEditorRevision] = useState(0)
  const composerPrefill = usePaneSessionState((s) => s.composerPrefill)
  const composerPrefillMode = usePaneSessionState((s) => s.composerPrefillMode)
  const setComposerPrefill = useUIStore((s) => s.setComposerPrefill)
  const metrics = useComposerMetrics()

  useEffect(() => {
    if (!isActive || !sessionPreview) return
    setModelPickerOpen(false)
    setThinkingPickerOpen(false)
  }, [isActive, sessionPreview, setModelPickerOpen, setThinkingPickerOpen])

  const previewChildRunning = Boolean(
    isActive
    && readOnlySubagentPreview
    && historySessionFile
    && subagentSessionGroup?.children.some(
      (child) =>
        child.sessionFile
        && sessionFilesEqual(child.sessionFile, historySessionFile)
        && (child.state === 'running' || child.state === 'pending'),
    ),
  )

  // 预览子代理会话的全量水合：bypassCache 每次都重建整条时间线，是最贵的一类轮询。
  // 阶梯退避——子代理长跑后期 8s 一档足够跟上，页面隐藏时调度器自停。
  useAdaptivePoll(Boolean(previewChildRunning && historySessionFile), () => {
    if (!historySessionFile) return
    void hydrateSessionView(historySessionFile, currentSessionId, undefined, { bindWorker: false, bypassCache: true })
  }, { fastMs: 3_500, slowMs: 8_000, quietMs: 0, escalateMs: 20_000 })

  const updateFromEditor = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    const { displayText, attachments: atts, segments } = serializeRichInput(el)
    rememberTransientComposerDraft(draftContextKey, segments)
    setText(displayText)
    setAttachments(atts)
    setEditorRevision((revision) => revision + 1)
  }, [draftContextKey])

  useEffect(() => {
    stagedImagesRef.current = stagedImages
  }, [stagedImages])

  /** 同一 path 重复暂存时按 path 合并（缩略图稍后到达则补上 dataUrl）。 */
  const stageImage = useCallback((image: StagedImage) => {
    if (image.dataUrl) rememberImagePreviewDataUrl(image.path, image.dataUrl)
    setStagedImages((prev) => {
      const index = prev.findIndex((item) => item.path === image.path)
      if (index === -1) return [...prev, image]
      const next = [...prev]
      next[index] = { ...prev[index], ...image }
      return next
    })
  }, [])

  const removeStagedImage = useCallback((path: string) => {
    setStagedImages((prev) => prev.filter((item) => item.path !== path))
  }, [])

  useLayoutEffect(() => {
    const el = editorRef.current
    if (!el) return
    const draft = readTransientComposerDraft(draftContextKey)
    renderRichFromSegments(el, draft ?? [])
    syncRichInputEmpty(el)
    const restored = serializeRichInput(el)
    setText(restored.displayText)
    setAttachments(restored.attachments)
    setStagedImages(readTransientComposerImages(draftContextKey) ?? [])
    setPreviewImage(null)
    setEditorRevision((revision) => revision + 1)
    // T7.7 崩溃恢复：内存无草稿时异步从 SQLite 补水合（同 key 迟响应作废）。
    // 空草稿也照样跑——水合返回 false 时什么都不发生，成本一次 IPC。
    let cancelled = false
    void hydrateTransientComposerDraft(draftContextKey).then((restoredFromDisk) => {
      if (!restoredFromDisk || cancelled || !editorRef.current) return
      const hydrated = readTransientComposerDraft(draftContextKey)
      if (!hydrated && !readTransientComposerImages(draftContextKey)) return
      const target = editorRef.current
      renderRichFromSegments(target, hydrated ?? [])
      syncRichInputEmpty(target)
      const serialised = serializeRichInput(target)
      setText(serialised.displayText)
      setAttachments(serialised.attachments)
      setStagedImages(readTransientComposerImages(draftContextKey) ?? [])
      setEditorRevision((revision) => revision + 1)
    })
    return () => {
      cancelled = true
      rememberTransientComposerDraft(draftContextKey, serializeRichInput(el).segments)
      rememberTransientComposerImages(draftContextKey, stagedImagesRef.current)
    }
  }, [draftContextKey])

  const activeDraftKey = useRef(draftContextKey)
  activeDraftKey.current = draftContextKey
  const restoreQueue = useCallback(async () => {
    const key = draftContextKey
    await restoreQueuedToComposer({ setText: (queued) => {
      const el = editorRef.current
      if (el && activeDraftKey.current === key) {
        const segments = serializeRichInput(el).segments
        renderRichFromSegments(el, [{ type: 'text', text: queued + (segments.length ? '\n' : '') }, ...segments])
        syncRichInputEmpty(el)
        updateFromEditor()
        placeCaretAtEnd(el)
        el.focus()
      } else {
        const segments = readTransientComposerDraft(key) ?? []
        rememberTransientComposerDraft(key, [{ type: 'text', text: queued + (segments.length ? '\n' : '') }, ...segments])
      }
    } })
  }, [draftContextKey, updateFromEditor])

  const setContent = useCallback(
    (plain: string) => {
      const el = editorRef.current
      if (!el) return
      renderRichTextFromPlain(el, plain)
      // Programmatic fill does not fire `input`; force placeholder hide/show.
      syncRichInputEmpty(el)
      updateFromEditor()
      placeCaretAtEnd(el)
    },
    [updateFromEditor],
  )

  const polishOnSentOrClearedRef = useRef<(() => void) | null>(null)
  const clearEditor = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    renderRichTextFromPlain(el, '')
    syncRichInputEmpty(el)
    hideAllDelayedTooltips()
    setStagedImages([])
    rememberTransientComposerImages(draftContextKey, [])
    polishOnSentOrClearedRef.current?.()
    updateFromEditor()
  }, [draftContextKey, updateFromEditor])

  const inputHistory = useComposerInputHistory(currentWorkspace, currentSessionId, setContent)

  const applySegmentsChange = useCallback(
    (next: Segment[]) => {
      const el = editorRef.current
      if (!el) return
      renderRichFromSegments(el, next)
      syncRichInputEmpty(el)
      updateFromEditor()
      placeCaretAtEnd(el)
      el.focus()
    },
    [updateFromEditor],
  )

  const currentSegments = useCallback(
    (): Segment[] => (editorRef.current ? serializeRichInput(editorRef.current).segments : []),
    [],
  )

  const focusEditor = useCallback(() => editorRef.current?.focus(), [])
  const timelineItems = usePaneSessionState((s) => s.timelineItems)
  const promptPolish = usePromptPolish({
    draftContextKey,
    editorRevision,
    canSendMessages: isActive && canSendMessages,
    sessionModel: model || null,
    sessionFile: historySessionFile,
    workspaceId: currentWorkspace,
    stagedImages,
    timelineItems,
    getCurrentSegments: currentSegments,
    applySegments: applySegmentsChange,
    focusEditor,
  })
  polishOnSentOrClearedRef.current = promptPolish.handleSentOrCleared

  const slash = useComposerSlash(
    text,
    isActive && canSendMessages,
    currentSessionId,
    currentWorkspace,
    applySegmentsChange,
    currentSegments,
  )

  const fileSearch = useComposerFileSearch({
    editorRef,
    revision: editorRevision,
    workspaceRoot: currentWorkspace,
    enabled: isActive && canSendMessages,
    onAccepted: updateFromEditor,
  })

  const kbSearch = useComposerKbSearch({
    editorRef,
    revision: editorRevision,
    workspaceRoot: currentWorkspace,
    enabled: isActive && canSendMessages,
    onAccepted: updateFromEditor,
  })

  // Panel "quote into this message" hand-off: the store parks the entry, we read it and drop
  // a kb chip at the caret. consuming even on failure so a stale entry can not loop.
  const pendingKbInsert = useKbComposerInsert((s) => s.pending)
  useEffect(() => {
    if (!pendingKbInsert || !isActive) return
    const el = editorRef.current
    useKbComposerInsert.getState().consume()
    if (!el) return
    void loadKbChip(pendingKbInsert.scope, pendingKbInsert.projectRoot ?? currentWorkspace ?? undefined, pendingKbInsert.folderName).then((meta) => {
      if (!meta || !el.isConnected) return
      insertAttachmentAtCursor(el, meta)
      updateFromEditor()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingKbInsert?.nonce, isActive])

  const { sendCurrent, handleSend, runComposerAbort, handleAbort } = useComposerSend({
    editorRef,
    text,
    attachments,
    stagedImages,
    setStagedImages,
    updateFromEditor,
    clearEditor,
    setContent,
    inputHistory,
    refreshCommands: slash.refreshCommands,
    showComposerStop,
    isRunning,
  })

  const attachmentHandlers = useComposerAttachments({
    editorRef,
    updateFromEditor,
    canCompose,
    canSendMessages,
    currentWorkspace,
    ephemeralSandboxDraft,
    setIsDragActive,
    dragDepth,
    stageImage,
    isActive,
  })

  useEffect(() => {
    if (!isActive || composerPrefill == null) return
    const el = editorRef.current
    if (!el) return
    if (composerPrefillMode === 'append') {
      const next = [...serializeRichInput(el).segments]
      const last = next.at(-1)
      if (!last) {
        next.push({ type: 'text', text: composerPrefill })
      } else if (last.type === 'text') {
        next[next.length - 1] = {
          type: 'text',
          text: `${last.text.replace(/\s+$/, '')}\n${composerPrefill}`,
        }
      } else {
        next.push({ type: 'text', text: `\n${composerPrefill}` })
      }
      renderRichFromSegments(el, next)
      syncRichInputEmpty(el)
      updateFromEditor()
      placeCaretAtEnd(el)
    } else {
      setContent(composerPrefill)
    }
    setComposerPrefill(null)
    // Focus after line-ref insert so user can keep typing
    requestAnimationFrame(() => {
      el.focus()
      placeCaretAtEnd(el)
    })
  }, [isActive, composerPrefill, composerPrefillMode, setComposerPrefill, setContent])

  useEffect(() => {
    if (!isActive) return
    const onRetry = (e: Event) => {
      const prompt = (e as CustomEvent<{ text?: string }>).detail?.text?.trim()
      if (!prompt) return
      const existing = editorRef.current ? serializeRichInput(editorRef.current) : null
      const hasDraft = Boolean(existing?.displayText.trim() || existing?.attachments.length || stagedImagesRef.current.length)
      if (!canSendMessages || isRunning || showComposerStop || hasDraft) {
        useUIStore.setState({
          browserChatExpand: false,
          filesPreviewChatExpand: false,
          composerPrefill: prompt,
          composerPrefillMode: hasDraft ? 'append' : 'replace',
        })
        return
      }
      setContent(prompt)
      void sendCurrent()
    }
    window.addEventListener('pi-desktop:composer-retry', onRetry)
    return () => window.removeEventListener('pi-desktop:composer-retry', onRetry)
  }, [isActive, canSendMessages, isRunning, showComposerStop, setContent, sendCurrent])

  // 自适应轮询：事件在流时完全不探测（事件本身就是刷新信号），静默后按
  // 2s → 10s 阶梯退避，页面隐藏即停。比裸 2s 定时器省掉绝大部分空转。
  const turnPoll = useAdaptivePoll(Boolean(isActive && historySessionFile), () => {
    if (!shouldPollSnapshot(historySessionFile)) return
    const s = useUIStore.getState()
    void fetchWorkerLiveSnapshot(s.currentWorkspace, historySessionFile)
      .then((snap) => {
        const now = useUIStore.getState()
        if (!historySessionFile || now.historySessionFile !== historySessionFile) return
        applyLiveSnapshotToView(historySessionFile, snap, now)
      })
      .catch(() => {})
  }, { fastMs: 2_000, slowMs: 10_000, quietMs: 4_000, escalateMs: 30_000 })

  // 流式事件到达 = 数据正在自己更新：喂给调度器让它知道“不需要轮询”，
  // 事件一停它会在静默期过后自动恢复兜底探测。
  useEffect(() => {
    if (!isActive || !historySessionFile) return
    return onAppEvent((event) => {
      if (event?.type !== 'run') return
      const file = (event as { sessionFile?: string }).sessionFile
      if (!file || !sessionFilesEqual(file, historySessionFile)) return
      turnPoll.signalActivity()
    })
  }, [isActive, historySessionFile, turnPoll])

  // 首次进入时如果回合已在进行，立即补一次（保持原行为：不等第一个间隔）。
  useEffect(() => {
    if (!isActive || !historySessionFile) return
    if (!shouldPollSnapshot(historySessionFile)) return
    const s = useUIStore.getState()
    void fetchWorkerLiveSnapshot(s.currentWorkspace, historySessionFile)
      .then((snap) => {
        const now = useUIStore.getState()
        if (!historySessionFile || now.historySessionFile !== historySessionFile) return
        applyLiveSnapshotToView(historySessionFile, snap, now)
      })
      .catch(() => {})
  }, [isActive, currentSessionId, historySessionFile])

  useEffect(() => {
    if (!isActive || !canCompose) return
    if (!currentSessionId || pendingNew || ephemeralSandboxDraft) return
    void refreshComposerRunDisplay()
  }, [isActive, canCompose, currentWorkspace, currentSessionId, ephemeralSandboxDraft, pendingNew])

  // First message of a new chat in a project: start the workspace worker while the user types, so
  // sending does not also wait for the worker process + SDK boot (the slowest part of that path).
  const hasDraftText = text.trim().length > 0
  useEffect(() => {
    if (!isActive || !hasDraftText || !pendingNew || ephemeralSandboxDraft || !currentWorkspace) return
    prewarmWorkspaceWorker(currentWorkspace)
  }, [isActive, hasDraftText, pendingNew, ephemeralSandboxDraft, currentWorkspace])

  const handleKeyDown = useComposerKeyDown({
    editorRef,
    text,
    attachments,
    fileCompletion: kbSearch.show
      ? {
          show: true,
          entries: kbSearch.entries,
          selectedIdx: kbSearch.selectedIdx,
          setSelectedIdx: kbSearch.setSelectedIdx,
          acceptSelected: kbSearch.acceptSelected,
          dismiss: kbSearch.dismiss,
        }
      : {
          show: fileSearch.show,
          entries: fileSearch.entries,
          selectedIdx: fileSearch.selectedIdx,
          setSelectedIdx: fileSearch.setSelectedIdx,
          acceptSelected: fileSearch.acceptSelected,
          dismiss: fileSearch.dismiss,
        },
    showPopover: slash.showPopover && !fileSearch.show && !kbSearch.show,
    filteredCommands: slash.filteredCommands,
    selectedIdx: slash.selectedIdx,
    setSelectedIdx: slash.setSelectedIdx,
    showComposerStop,
    isRunning,
    makeAdapter: makeComposerEditorAdapter,
    inputHistory,
    restoreQueue,
    clearEditor,
    refreshCommands: slash.refreshCommands,
    acceptCommand: slash.acceptCommand,
    dismissSlashToken: slash.dismissSlashToken,
    sendCurrent,
    handleSend,
    runComposerAbort,
    promptPolish: isActive && canSendMessages ? {
      isOverlayOpen: promptPolish.isOverlayOpen,
      isBusy: promptPolish.isBusy,
      status: promptPolish.status,
      trigger: promptPolish.triggerPolish,
      cancel: promptPolish.cancelPolish,
      dismiss: promptPolish.dismissPreview,
      accept: promptPolish.acceptPolished,
      tryInterceptUndoRedo: promptPolish.tryInterceptUndoRedo,
    } : undefined,
  })

  const hasAttachments = attachments.length > 0

  return (
    <div
      data-composer-root
      className="relative min-w-0"
      onDragEnter={attachmentHandlers.handleDragEnter}
      onDragLeave={attachmentHandlers.handleDragLeave}
      onDragOver={attachmentHandlers.handleDragOver}
      onDrop={attachmentHandlers.handleDrop}
    >
      <ComposerFilePopover
        show={fileSearch.show}
        loading={fileSearch.loading}
        anchorRef={slashPopoverAnchorRef}
        entries={fileSearch.entries}
        selectedIdx={fileSearch.selectedIdx}
        setSelectedIdx={fileSearch.setSelectedIdx}
        onAccept={fileSearch.acceptEntry}
      />
      <ComposerKbPopover
        show={kbSearch.show}
        loading={kbSearch.loading}
        anchorRef={slashPopoverAnchorRef}
        entries={kbSearch.entries}
        selectedIdx={kbSearch.selectedIdx}
        setSelectedIdx={kbSearch.setSelectedIdx}
        onAccept={kbSearch.acceptEntry}
      />
      <ComposerSlashPopover
        show={slash.showPopover && !fileSearch.show && !kbSearch.show}
        anchorRef={slashPopoverAnchorRef}
        text={text}
        filteredCommands={slash.filteredCommands}
        argCompletions={slash.argCompletions}
        selectedIdx={slash.selectedIdx}
        setSelectedIdx={slash.setSelectedIdx}
        argIdx={slash.argIdx}
        setArgIdx={slash.setArgIdx}
        commandsSource={slash.commandsSource}
        onAcceptCommand={slash.acceptCommand}
        onAcceptArg={slash.acceptArg}
      />
      <ComposerCompactionBanner />
      <ComposerRetryBanner />
      <ComposerPendingQueue onRestore={restoreQueue} />
      {sessionPreview && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200/90">
          <span className="min-w-0 flex-1">{t('composer:subagentPreviewBanner')}</span>
          {workerLiveSnapshot.status === 'running' && (
            <span className="shrink-0 rounded-md bg-amber-500/15 px-2 py-0.5 font-medium">
              {t('composer:previewBackgroundRunning')}
            </span>
          )}
          {subagentSessionGroup?.parentSessionId && subagentSessionGroup?.parentSessionFile ? (
            <button
              type="button"
              onClick={() =>
                void switchSessionInPlace(
                  subagentSessionGroup.parentSessionId,
                  subagentSessionGroup.parentSessionFile,
                )
              }
              className="shrink-0 rounded-md border border-amber-500/35 bg-background/75 px-2 py-0.5 font-medium hover:bg-amber-500/15"
            >
              {t('composer:returnToParent')}
            </button>
          ) : null}
        </div>
      )}
      <div className="composer-accessory-row flex min-w-0 gap-2">
        <ComposerAdapterWidgetHost />
        <ComposerAgentActivity
          composerAnchorRef={slashPopoverAnchorRef}
          completionPopoverOpen={fileSearch.show || slash.showPopover}
        />
      </div>
      <div
        ref={slashPopoverAnchorRef}
        data-composer-shell=""
        className={cn(
          'composer-shell relative flex flex-col border',
          sessionPreview && 'opacity-90',
          composerFocused && 'composer-shell-focused',
          isDragActive && 'border-dashed !border-primary/50',
        )}
      >
        <div
          className={cn(
            'composer-drop-overlay pointer-events-none absolute inset-0 z-20 flex items-center justify-center border border-dashed border-brand/35 bg-brand/[0.06] backdrop-blur-[2px]',
            isDragActive && 'is-active',
          )}
          aria-hidden
        >
          <div className="flex flex-col items-center gap-1.5 text-primary/75">
            <Upload className="h-5 w-5 transition-transform duration-[var(--motion-normal)] ease-[var(--motion-ease)]" />
            <span className="text-[12px] font-medium">{t('composer:dropOverlay')}</span>
          </div>
        </div>
        {isActive && canSendMessages && (
          <>
            <ComposerPolishPreview
              status={promptPolish.status}
              style={promptPolish.style}
              resolvedModel={promptPolish.resolvedModel}
              previewText={promptPolish.previewText}
              analysisText={promptPolish.analysisText}
              diffTokens={promptPolish.diffTokens}
              showDiff={promptPolish.showDiff}
              recoveredCount={promptPolish.recoveredAnchors.length}
              errorMessage={promptPolish.errorMessage}
              onToggleDiff={() => promptPolish.setShowDiff((visible) => !visible)}
              onSelectStyle={(style) => void promptPolish.retryWithStyle(style)}
              onAccept={promptPolish.acceptPolished}
              onCancel={promptPolish.cancelPolish}
              onDismiss={promptPolish.dismissPreview}
              onRetry={() => void promptPolish.retryWithStyle(promptPolish.style)}
            />
            <ComposerPolishUndoBanner
              visible={promptPolish.canUndoApplied && !promptPolish.isOverlayOpen}
              onUndo={promptPolish.undoApplied}
            />
          </>
        )}
        {hasAttachments && (
          <div className="composer-attachments-strip flex flex-wrap gap-1.5 border-b border-border/25 px-3.5 pb-2.5 pt-2.5">
            {attachments.map((a, index) => {
              const staged = a.kind === 'image' ? stagedImages.find((img) => img.path === a.path) : undefined
              return (
                <AttachmentChip
                  key={attachmentChipKey(a, index)}
                  attachment={a}
                  previewSrc={staged?.dataUrl}
                  onPreview={staged?.dataUrl ? () => setPreviewImage(staged) : undefined}
                  onRemove={
                    previewImage?.path === a.path
                      ? undefined
                      : () => {
                          attachmentHandlers.removeAttachment(a)
                          if (staged && !attachments.some((other, idx) => idx !== index && other.path === a.path)) {
                            removeStagedImage(a.path)
                          }
                        }
                  }
                />
              )
            })}
          </div>
        )}
        <div className="relative flex flex-col gap-1 px-2.5 pb-2 pt-2">
          <RichInput
            ref={editorRef}
            onKeyDown={handleKeyDown}
            onPaste={attachmentHandlers.handlePaste}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => {
              inputHistory.onComposerBlur(text)
              fileSearch.dismiss()
              setComposerFocused(false)
            }}
            onInput={() => {
              inputHistory.onUserEdit()
              promptPolish.handleUserTypedInEditor()
              updateFromEditor()
            }}
            placeholder={
              sessionPreview
                  ? t('composer:subagentPreviewReadOnly')
                  : ephemeralSandboxDraft && !currentWorkspace
                    ? t('composer:firstMsgIsTitle')
                    : canCompose
                      ? t('composer:placeholder')
                      : t('composer:selectProjectFirst')
            }
            disabled={!canSendMessages}
          />
          <div className="composer-toolbar flex min-h-[30px] items-center gap-1.5">
            <button
              type="button"
              onClick={attachmentHandlers.pickAttachments}
              disabled={!canSendMessages}
              title={t('composer:addFile')}
              className="composer-toolbar-btn flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-foreground-secondary/70 disabled:opacity-30"
            >
              <Plus className="h-[15px] w-[15px]" strokeWidth={2} />
            </button>
            {canSendMessages && <ComposerToolsMenu running={isRunning} />}
            {canSendMessages && <PromptSnippetsMenu disabled={!canSendMessages} />}
            <div className="min-w-0 flex-1">
              {canSendMessages && (
                <ComposerModelStrip
                  model={model}
                  thinkingLevel={thinkingLevel}
                  modelPickerOpen={modelPickerOpen}
                  thinkingPickerOpen={thinkingPickerOpen}
                  onModelClick={() => {
                    setThinkingPickerOpen(false)
                    setModelPickerOpen(!modelPickerOpen)
                  }}
                  onThinkingClick={() => {
                    setModelPickerOpen(false)
                    setThinkingPickerOpen(!thinkingPickerOpen)
                  }}
                />
              )}
            </div>
            {canCompose && (
              <ComposerMetricsInline metrics={metrics} isRunning={showComposerStop || isRunning} />
            )}
            {canSendMessages && <ComposerPurgeToggle sessionFile={historySessionFile} />}
            {canSendMessages && promptPolish.config.buttonMode !== 'hidden' && (
              <button
                type="button"
                data-pi-slot="composer-polish-btn"
                data-polish-trigger=""
                aria-busy={promptPolish.isBusy}
                aria-pressed={promptPolish.isOverlayOpen}
                disabled={!isActive || (!text.trim() && !hasAttachments && !promptPolish.isBusy)}
                onClick={() => {
                  if (promptPolish.isBusy) promptPolish.cancelPolish()
                  else void promptPolish.triggerPolish()
                }}
                title={`${t('composer:polish.buttonTitle')} (${formatShortcut(readShortcutBindings().promptPolish)})`}
                aria-label={t('composer:polish.buttonTitle')}
                className={cn(
                  'composer-toolbar-btn flex h-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[11.5px] text-foreground-secondary/75 disabled:opacity-30',
                  promptPolish.isOverlayOpen && 'bg-[var(--bg-hover)] text-foreground',
                )}
              >
                {promptPolish.isBusy
                  ? <Loader2 className="h-[14px] w-[14px] shrink-0 animate-spin" />
                  : <Sparkles className="h-[14px] w-[14px] shrink-0" strokeWidth={1.9} />}
                {promptPolish.config.buttonMode === 'full' && t('composer:polish.buttonShort')}
              </button>
            )}
            <div className="flex shrink-0 items-center gap-1.5">
              {(() => {
                const hasContent = !!text.trim() || hasAttachments
                // Running: stop is the main action until there is something to queue; then
                // "queue" is primary and stop steps back to a quiet secondary button.
                if (!showComposerStop) return null
                return (
                  <button
                    type="button"
                    onClick={handleAbort}
                    title={t('composer:stop')}
                    aria-label={t('composer:stop')}
                    className={cn(
                      'composer-toolbar-send flex h-8 w-8 items-center justify-center rounded-md',
                      hasContent
                        ? 'text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground'
                        : 'bg-foreground text-background hover:bg-foreground/85',
                    )}
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                )
              })()}
              {(() => {
                const hasContent = !!text.trim() || hasAttachments
                if (showComposerStop && !hasContent) return null
                return (
                  <button
                    type="button"
                    onClick={handleSend}
                    disabled={(!text.trim() && !hasAttachments) || !canSendMessages}
                    title={showComposerStop ? t('composer:joinQueue') : t('composer:send')}
                    className="composer-toolbar-send composer-send flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-25 disabled:pointer-events-none"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                )
              })()}
            </div>
          </div>
        </div>
      </div>
      <ImageLightbox
        src={previewImage?.dataUrl ?? null}
        alt={previewImage?.name}
        onClose={() => setPreviewImage(null)}
      />
    </div>
  )
}
