import { useTranslation } from 'react-i18next'
import { SettingsPageHeader } from './settings-shell'
import { WebSearchSettings } from './web-search-settings'

/**
 * 设置 → 网络搜索（能力分组独立页）。
 *
 * 网络搜索是内置能力（免费引擎回落链 + 可选付费引擎置顶），不是模型供应商配置，
 * 也不归 MCP/适配器管，所以放「能力」分组单独一页。
 */
export function WebSearchSettingsPage() {
  const { t } = useTranslation('settings')
  return (
    <div className="space-y-5">
      <SettingsPageHeader title={t('webSearch.title')} description={t('webSearch.description')} />
      <WebSearchSettings showHeading={false} />
    </div>
  )
}
