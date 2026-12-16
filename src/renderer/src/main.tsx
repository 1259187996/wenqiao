import React from 'react'
import ReactDOM from 'react-dom/client'
import { ConfigProvider } from 'tdesign-react'
import zhConfig from 'tdesign-react/es/locale/zh_CN'
import { NavigationProvider } from './lib/navigation'
import App from './App'
import './index.css'

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    console.error('[renderer] uncaught render error:', error)
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            background: '#f8fafc',
            fontFamily: 'system-ui, -apple-system, sans-serif',
          }}
        >
          <div
            style={{
              maxWidth: 520,
              width: '100%',
              background: '#fff',
              border: '1px solid #e2e8f0',
              borderRadius: 14,
              padding: 24,
              boxShadow: '0 8px 24px rgba(15,23,42,0.06)',
            }}
          >
            <h2 style={{ margin: '0 0 8px', fontSize: 16, color: '#0f172a' }}>页面渲染遇到异常</h2>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: '#64748b', lineHeight: 1.6 }}>
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                border: 0,
                background: '#2468f2',
                color: '#fff',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              重新加载页面
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <ConfigProvider globalConfig={zhConfig}>
        <NavigationProvider>
          <App />
        </NavigationProvider>
      </ConfigProvider>
    </RootErrorBoundary>
  </React.StrictMode>,
)
