import { createContext, useCallback, useContext, useState } from 'react'
import Articles from './pages/Articles'
import Accounts from './pages/Accounts'
import Dispatch from './pages/Dispatch'
import { call, isPreviewMode } from './lib/api'
import Icon from './lib/Icon'
import Settings from './pages/Settings'
import { NavigationProvider, useNavigation } from './lib/navigation'
import './shell.css'

type Tab = 'articles' | 'accounts' | 'dispatch' | 'settings'
const TABS: ReadonlyArray<{ key: Tab; label: string; description: string; icon: 'article' | 'accounts' | 'send' | 'settings' }> = [
  { key: 'articles', label: '内容', description: '撰写、编辑与保存要发布的文章', icon: 'article' },
  { key: 'accounts', label: '账号', description: '管理本机的平台登录身份', icon: 'accounts' },
  { key: 'dispatch', label: '发布', description: '把文章分发到已登录的平台账号', icon: 'send' },
  { key: 'settings', label: '设置', description: '工作台连接与本机环境', icon: 'settings' },
]
const ToastCtx = createContext<(msg: string, kind?: 'err' | 'ok') => void>(() => {})
export const useToast = () => useContext(ToastCtx)

/** 由 vite define 注入，取自 package.json。 */
declare const __APP_VERSION__: string
const APP_VERSION = `v${__APP_VERSION__}`
/** 侧边栏与空状态共用的品牌标，打包后从 dist/renderer 直接引用。 */
const APP_LOGO = new URL('./assets/logo.png', import.meta.url).href

export default function App() {
  return <NavigationProvider><Workspace /></NavigationProvider>
}
function Workspace() {
  const navigation = useNavigation()
  const [tab, setTab] = useState<Tab>('articles')
  const [toast, setToast] = useState<{ msg: string; kind: 'err' | 'ok' } | null>(null)
  const show = useCallback((msg: string, kind: 'err' | 'ok' = 'err') => {
    setToast({ msg, kind })
    window.setTimeout(() => setToast((t) => (t?.msg === msg ? null : t)), kind === 'err' ? 9000 : 3500)
  }, [])
  const openLogs = () => { void call('meta:openLogDir').catch(e => show(`打开日志目录失败：${e instanceof Error ? e.message : e}`)) }
  const navigate = (next: Tab) => navigation.request(() => setTab(next))
  const current = TABS.find(t => t.key === tab)
  return <ToastCtx.Provider value={show}>
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark"><img src={APP_LOGO} alt="" width={24} height={24} /></span><div><strong>文桥</strong><small>内容分发工作台</small></div></div>
        <div className="nav-label">工作空间</div>
        <nav aria-label="主导航">{TABS.filter(t => t.key !== 'settings').map(t => <button key={t.key} className={`nav-item ${tab === t.key ? 'active' : ''}`} aria-current={tab === t.key ? 'page' : undefined} onClick={() => navigate(t.key)}><Icon name={t.icon} /><span>{t.label}</span></button>)}</nav>
        <div className="sidebar-settings"><button className={`nav-item ${tab === 'settings' ? 'active' : ''}`} onClick={() => navigate('settings')}><Icon name="settings" /><span>设置</span></button></div>
        <div className="sidebar-bottom sidebar-version"><strong>文桥</strong><small>{APP_VERSION} · 本地工作空间</small></div>
      </aside>
      <div className="workspace">
        <header className="app-header"><span>文桥</span><Icon name="chevron" size={13} /><strong>{current?.label}</strong><span className="header-mode">{isPreviewMode ? '浏览器预览' : '桌面客户端'}</span></header>
        <main className="main">
          {tab === 'articles' && <Articles />}
          {tab === 'accounts' && <Accounts />}
          {tab === 'dispatch' && <Dispatch />}
          {tab === 'settings' && <Settings />}
        </main>
        {!isPreviewMode && <footer className="footer"><button className="text-button" onClick={openLogs}><Icon name="log" size={14} />打开日志目录</button><span>本机保存 · 不自动执行发布</span></footer>}
      </div>
      {toast && <div role="status" className={`toast ${toast.kind === 'err' ? 'toast-err' : 'toast-ok'}`}><span>{toast.msg}</span><button className="icon-button" aria-label="关闭提示" onClick={() => setToast(null)}><Icon name="close" size={16} /></button></div>}
    </div>
  </ToastCtx.Provider>
}
