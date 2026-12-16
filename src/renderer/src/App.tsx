import { useCallback, useState } from 'react'
import { MessagePlugin, Tooltip } from 'tdesign-react'
import {
  IconFileText,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconSend,
  IconSettings,
  IconUsers,
} from '@tabler/icons-react'
import Dispatch from './pages/Dispatch'
import Articles from './pages/Articles'
import Accounts from './pages/Accounts'
import { Settings } from './pages/Settings'
import brandLogo from './assets/logo.png'
import './shell.css'
import './resource-pages.css'

type Tab = 'publish' | 'articles' | 'accounts' | 'settings'

/** 兼容页面导出的全局轻提示 hook（统一委托给 TDesign MessagePlugin）。 */
export function useToast() {
  return (text: string, type: 'info' | 'success' | 'error' | 'warning' | 'ok' | 'err' = 'info') => {
    if (type === 'success' || type === 'ok') void MessagePlugin.success(text)
    else if (type === 'error' || type === 'err') void MessagePlugin.error(text)
    else if (type === 'warning') void MessagePlugin.warning(text)
    else void MessagePlugin.info(text)
  }
}

const NAV: Array<{ key: Tab; label: string; icon: typeof IconSend }> = [
  { key: 'publish', label: '发布中心', icon: IconSend },
  { key: 'articles', label: '文章管理', icon: IconFileText },
  { key: 'accounts', label: '账号管理', icon: IconUsers },
  { key: 'settings', label: '客户端设置', icon: IconSettings },
]

export function App() {
  const [tab, setTab] = useState<Tab>('publish')
  const [collapsed, setCollapsed] = useState(false)
  const [publishArticleId, setPublishArticleId] = useState<number | null>(null)

  const handlePublishArticle = useCallback((articleId: number) => {
    setPublishArticleId(articleId)
    setTab('publish')
  }, [])

  const consumePublishArticle = useCallback(() => {
    setPublishArticleId(null)
  }, [])

  const currentNav = NAV.find((n) => n.key === tab) ?? NAV[0]

  return (
    <div className="wq-shell">
      <aside className={`wq-sidebar ${collapsed ? 'is-collapsed' : ''}`}>
        <div className="wq-sidebar-head">
          <div className="wq-brand-logo">
            <img src={brandLogo} alt="文桥" />
          </div>
          {!collapsed && (
            <div className="wq-brand-copy">
              <strong>文桥</strong>
              <small>本地多平台内容分发台</small>
            </div>
          )}
        </div>

        <div className="wq-sidebar-body">
          <div className="wq-nav-group">
            {!collapsed && <div className="wq-nav-group-label">工作台</div>}
            {NAV.map((item) => {
              const Icon = item.icon
              const active = tab === item.key
              return (
                <Tooltip
                  key={item.key}
                  content={item.label}
                  placement="right"
                  disabled={!collapsed}
                >
                  <button
                    type="button"
                    className={`wq-nav-btn ${active ? 'is-active' : ''}`}
                    onClick={() => setTab(item.key)}
                  >
                    <Icon size={18} stroke={1.85} className="wq-nav-icon" />
                    {!collapsed && <span className="wq-nav-label">{item.label}</span>}
                  </button>
                </Tooltip>
              )
            })}
          </div>
        </div>
      </aside>

      <div className="wq-workspace">
        <header className="wq-topbar">
          <button
            type="button"
            className="wq-sidebar-toggle"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
          >
            {collapsed ? <IconLayoutSidebarLeftExpand size={18} /> : <IconLayoutSidebarLeftCollapse size={18} />}
          </button>
          <span className="wq-topbar-divider" />
          <div className="wq-breadcrumb">
            <span className="wq-breadcrumb-root">文桥</span>
            <span className="wq-breadcrumb-sep">/</span>
            <span className="wq-breadcrumb-current">{currentNav.label}</span>
          </div>

          <div className="wq-topbar-right">
            <div className="wq-status-pill is-local">
              <span className="wq-status-dot" />
              <span>本地独立运行</span>
            </div>
          </div>
        </header>

        <main className="wq-main">
          {tab === 'publish' && (
            <Dispatch
              initialArticleId={publishArticleId}
              onConsumeInitialArticle={consumePublishArticle}
            />
          )}
          {tab === 'articles' && <Articles onPublishArticle={handlePublishArticle} />}
          {tab === 'accounts' && <Accounts />}
          {tab === 'settings' && <Settings />}
        </main>
      </div>
    </div>
  )
}

export default App
