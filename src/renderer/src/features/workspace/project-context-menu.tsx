import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Archive, FolderOpen, GitFork, ListX, Pencil, Trash2 } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { activateWorkspace } from '@renderer/lib/activate-workspace'
import { closeWorkspaceTerminals } from '@renderer/features/terminal/close-workspace-terminals'
import { projectDisplayNameKey, workspacePathsEqual } from '@shared/workspace-path'
import { toast } from 'sonner'
import {
  contextMenuDangerItemClass,
  contextMenuItemClass,
  contextMenuPanelClass,
  useContextMenuPlacement,
  useDismissContextMenu,
} from './context-menu-shared'
import { RenamePromptDialog } from './rename-prompt-dialog'
import { ConfirmDialog } from '@renderer/features/settings/confirm-dialog'
import type { ProjectMenuState, ProjectMenuTarget } from './use-project-context-menu'

function pickTarget(menu: NonNullable<ProjectMenuState>): ProjectMenuTarget {
  return {
    path: menu.path,
    name: menu.name,
    isRepositoryGroup: menu.isRepositoryGroup,
    repositoryPath: menu.repositoryPath,
    isSecondaryWorktree: menu.isSecondaryWorktree,
    groupPaths: menu.groupPaths,
    siblingPaths: menu.siblingPaths,
  }
}

export function ProjectContextMenuPortal({
  menu,
  onClose,
  onListChange,
  onHide,
  onViewArchive,
}: {
  menu: ProjectMenuState
  onClose: () => void
  onListChange: () => void
  onHide: (paths: string[]) => void
  /** 打开这个项目的「归档对话」全屏列表。 */
  onViewArchive?: (path: string) => void
}) {
  const { t } = useTranslation()
  const panelRef = useRef<HTMLDivElement>(null)
  const [renameTarget, setRenameTarget] = useState<ProjectMenuTarget | null>(null)
  const [createWorktreeTarget, setCreateWorktreeTarget] = useState<ProjectMenuTarget | null>(null)
  const [deleteWorktreeTarget, setDeleteWorktreeTarget] = useState<ProjectMenuTarget | null>(null)
  // In-app confirm: a native window.confirm leaves Windows Electron pages untypable (#94).
  const [removeTarget, setRemoveTarget] = useState<ProjectMenuTarget | null>(null)

  useDismissContextMenu(!!menu, panelRef, onClose)
  // 靠下就向上弹：菜单底部几项不会被窗口底边切掉。
  const placement = useContextMenuPlacement(!!menu, menu, panelRef)

  const runRevealInExplorer = async (path: string) => {
    try {
      const result = await ipcClient.invoke('shell.showItemInFolder', { path })
      if (!result?.ok) toast.error(t('common:sidebar.revealFailed'))
    } catch {
      toast.error(t('common:sidebar.revealFailed'))
    }
    onClose()
  }

  const submitCreateWorktree = async (branch: string) => {
    const target = createWorktreeTarget
    if (!target) return
    try {
      const r = await ipcClient.invoke('desktop.createGitWorktree', {
        workspaceId: target.repositoryPath || target.path,
        branch,
      })
      if (r?.ok && r.path) {
        toast.success(t('common:sidebar.worktreeCreated'))
        setCreateWorktreeTarget(null)
        onListChange()
        await activateWorkspace(r.path, { preferHome: true })
      } else {
        toast.error(r?.error || t('common:sidebar.worktreeCreateFailed'))
      }
    } catch {
      toast.error(t('common:sidebar.worktreeCreateFailed'))
    }
  }

  const submitRename = async (name: string) => {
    const target = renameTarget
    if (!target) return
    try {
      const r = await ipcClient.invoke('project.rename', {
        path: target.path,
        name,
        isRepositoryGroup: target.isRepositoryGroup,
      })
      if (r?.ok) {
        const key = projectDisplayNameKey(target.path, target.isRepositoryGroup)
        const nextNames = r.projectDisplayNames ?? {
          ...useUIStore.getState().projectDisplayNames,
          ...(key ? { [key]: name.trim() } : {}),
        }
        useUIStore.setState({ projectDisplayNames: nextNames })
        window.dispatchEvent(new CustomEvent('pi-desktop:settings-changed', { detail: { key: 'projectDisplayNames' } }))
        toast.success(t('common:sidebar.renamed'))
        setRenameTarget(null)
      } else {
        toast.error(r?.error || t('common:sidebar.renameFailed'))
      }
    } catch {
      toast.error(t('common:sidebar.renameFailed'))
    }
  }

  const runRemove = async (target: ProjectMenuTarget) => {
    try {
      const r = await ipcClient.invoke('project.removeRecent', {
        path: target.path,
        isRepositoryGroup: target.isRepositoryGroup,
        groupPaths: target.groupPaths,
        siblingPaths: target.siblingPaths,
      })
      if (!r?.ok) {
        toast.error(r?.error || t('common:sidebar.removeFailed'))
        return
      }
      const removedPaths = target.isRepositoryGroup && target.groupPaths?.length ? [target.path, ...target.groupPaths] : [target.path]
      // 从列表移除 = 不再跑这个项目：关掉归属它的终端，进程不留在后台（撤销恢复不会复活终端）。
      void closeWorkspaceTerminals(removedPaths).catch(() => {})
      const store = useUIStore.getState()
      const nextRecent = Array.isArray(r.recentProjects)
        ? r.recentProjects
        : store.recentProjects.filter((p) => !removedPaths.some((rem) => workspacePathsEqual(p, rem)))
      useUIStore.setState({ recentProjects: nextRecent })
      // 真移除不进隐藏名单：主进程返回校准后的隐藏列表；没有就本地把被移除的路径从隐藏副本里删掉。
      if (Array.isArray(r.hiddenProjects)) store.setHiddenProjects(r.hiddenProjects)
      else store.setHiddenProjects(store.hiddenProjects.filter((p) => !removedPaths.some((rem) => workspacePathsEqual(p, rem))))
      if (store.currentWorkspace && removedPaths.some((rem) => workspacePathsEqual(store.currentWorkspace, rem))) {
        const nextPath = (!target.isRepositoryGroup && target.siblingPaths?.[0]) || nextRecent[0]
        if (nextPath) await activateWorkspace(nextPath, { preferHome: true })
        else {
          store.setWorkspace(null)
          store.setCurrentSession(null)
          store.clearTimeline()
          store.setHistoryMeta(0, 0, null)
          store.setSessions([])
          await ipcClient.invoke('settings.set', { key: 'currentProject', value: null }).catch(() => {})
        }
      }
      // 误点「从列表移除」不该变成永久消失：给一个当场撤销，撤销会把项目放回 MRU 并解除隐藏。
      toast.success(t('common:sidebar.removed'), {
        action: {
          label: t('common:sidebar.undoRemove'),
          onClick: () => {
            void (async () => {
              try {
                const restored = await ipcClient.invoke('project.restoreRecent', { path: target.path })
                if (Array.isArray(restored?.recentProjects)) useUIStore.setState({ recentProjects: restored.recentProjects })
                onListChange()
                toast.success(t('common:sidebar.restored'))
              } catch {
                toast.error(t('common:sidebar.restoreFailed'))
              }
            })()
          },
        },
      })
      onListChange()
    } catch {
      toast.error(t('common:sidebar.removeFailed'))
    }
  }

  const runDeleteWorktree = async (target: ProjectMenuTarget) => {
    try {
      const r = await ipcClient.invoke('desktop.removeGitWorktree', {
        workspaceId: target.repositoryPath || target.path,
        worktreePath: target.path,
      })
      if (!r?.ok) {
        toast.error(r?.error || t('common:sidebar.deleteFailed'))
        return
      }
      // 分身目录已删：关掉归属它的终端，会话侧由 worktrees 面板负责先停，这里只收终端。
      void closeWorkspaceTerminals([target.path]).catch(() => {})
      const store = useUIStore.getState()
      if (Array.isArray(r.recentProjects)) useUIStore.setState({ recentProjects: r.recentProjects })
      if (store.currentWorkspace && workspacePathsEqual(store.currentWorkspace, target.path)) {
        const nextPath = target.repositoryPath || target.siblingPaths?.[0] || r.currentProject
        if (nextPath) await activateWorkspace(nextPath, { preferHome: true })
      }
      toast.success(t('common:sidebar.deleted'))
      onListChange()
    } catch {
      toast.error(t('common:sidebar.deleteFailed'))
    }
  }

  return (
    <>
      {menu
        ? createPortal(
            <div
              ref={panelRef}
              className={contextMenuPanelClass}
              style={{ left: placement?.left ?? menu.x, top: placement?.top ?? menu.y, ...(placement ? {} : { visibility: 'hidden' as const }) }}
              role="menu"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className={contextMenuItemClass}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  void runRevealInExplorer(menu.path)
                }}
              >
                <FolderOpen className="h-3 w-3 shrink-0" strokeWidth={2} />
                {t('common:sidebar.revealInExplorer')}
              </button>
              <button
                type="button"
                className={contextMenuItemClass}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  setCreateWorktreeTarget(pickTarget(menu))
                  onClose()
                }}
              >
                <GitFork className="h-3 w-3 shrink-0" strokeWidth={2} />
                {t('common:sidebar.newWorktree')}
              </button>
              <button
                type="button"
                className={contextMenuItemClass}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  setRenameTarget(pickTarget(menu))
                  onClose()
                }}
              >
                <Pencil className="h-3 w-3 shrink-0" strokeWidth={2} />
                {t('common:sidebar.rename')}
              </button>
              {onViewArchive ? (
                <button
                  type="button"
                  className={contextMenuItemClass}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    onViewArchive(menu.path)
                    onClose()
                  }}
                >
                  <Archive className="h-3 w-3 shrink-0" strokeWidth={2} />
                  {t('common:sidebar.viewArchivedSessions')}
                </button>
              ) : null}
              <button
                type="button"
                className={contextMenuDangerItemClass}
                onClick={() => { onHide(menu.isRepositoryGroup && menu.groupPaths?.length ? menu.groupPaths : [menu.path]); onClose() }}
              >
                <ListX className="h-3 w-3 shrink-0" strokeWidth={2} />
                {t('common:sidebar.hideProject', { defaultValue: '隐藏项目' })}
              </button>
              <button
                type="button"
                className={contextMenuDangerItemClass}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  setRemoveTarget(pickTarget(menu))
                  onClose()
                }}
              >
                <ListX className="h-3 w-3 shrink-0" strokeWidth={2} />
                {t('common:sidebar.removeFromList')}
              </button>
              {menu.isSecondaryWorktree ? (
                <button
                  type="button"
                  className={contextMenuDangerItemClass}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    setDeleteWorktreeTarget(pickTarget(menu))
                    onClose()
                  }}
                >
                  <Trash2 className="h-3 w-3 shrink-0" strokeWidth={2} />
                  {t('common:sidebar.deleteWorktree')}
                </button>
              ) : null}
            </div>,
            document.body,
          )
        : null}
      <RenamePromptDialog
        open={!!createWorktreeTarget}
        title={t('common:sidebar.newWorktreeTitle')}
        defaultValue=""
        placeholder={t('common:sidebar.newWorktreePlaceholder')}
        onConfirm={submitCreateWorktree}
        onCancel={() => setCreateWorktreeTarget(null)}
      />
      <RenamePromptDialog
        open={!!renameTarget}
        title={t('common:sidebar.renameProject')}
        defaultValue={renameTarget?.name ?? ''}
        onConfirm={submitRename}
        onCancel={() => setRenameTarget(null)}
      />
      <ConfirmDialog
        open={!!removeTarget}
        title={t('common:sidebar.removeFromList')}
        message={t('common:sidebar.removeProjectConfirm', { name: removeTarget?.name ?? '' })}
        destructive
        onConfirm={() => {
          const target = removeTarget
          setRemoveTarget(null)
          if (target) void runRemove(target)
        }}
        onCancel={() => setRemoveTarget(null)}
      />
      <ConfirmDialog
        open={!!deleteWorktreeTarget}
        title={t('common:sidebar.deleteWorktree')}
        message={t('common:sidebar.deleteWorktreeConfirm', { name: deleteWorktreeTarget?.name ?? '' })}
        destructive
        onConfirm={() => {
          const target = deleteWorktreeTarget
          setDeleteWorktreeTarget(null)
          if (target) void runDeleteWorktree(target)
        }}
        onCancel={() => setDeleteWorktreeTarget(null)}
      />
    </>
  )
}
