/**
 * TTFT/TPS 用量统计扩展类型垫片。
 *
 * 上游类型原本位于 `packages/shared/usage-summary.ts`；移植期间因并行开发约束在主进程本地镜像，
 * 现 shared 层已补齐上游扩展类型，本文件转为纯 re-export 垫片，业务代码零改动。
 */

export type { UsageBucket } from '@shared/usage-summary'
export type {
  UsageCostBreakdown,
  UsagePerfMetrics,
  UsageStatsBucket,
  UsageSummary,
  UsageStopStatus,
  UsageLogSortField,
  UsageLogQuery,
  UsageLogRow,
  UsageLogPage,
  UsageMessageBlock,
  UsageContextMessageItem,
  UsageRequestDetail,
} from '@shared/usage-summary'
