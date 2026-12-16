import { useEffect, useState } from 'react'
import { Button, MessagePlugin, Select, Tag, Tooltip } from 'tdesign-react'
import {
  IconClock,
  IconFolderOpen,
  IconServer,
  IconShieldCheck,
  IconTerminal2,
} from '@tabler/icons-react'
import { call } from '../lib/api'
import { ContentCard, ContentPageHeader } from '../components/ContentUI'

interface HubHealth {
  ok: boolean
  port?: number | null
  issuer?: string
}

export function Settings() {
  const [intervalMin, setIntervalMin] = useState<number>(10)
  const [port, setPort] = useState<number | null>(null)
  const [logDir, setLogDir] = useState<string>('')
  const [hubHealth, setHubHealth] = useState<HubHealth | null>(null)

  useEffect(() => {
    void call<{ intervalMin?: number }>('settings:loginWatch')
      .then((res) => {
        if (typeof res?.intervalMin === 'number') setIntervalMin(res.intervalMin)
      })
      .catch(() => undefined)
    void call<number>('meta:port')
      .then((p) => {
        if (typeof p === 'number' && p > 0) setPort(p)
      })
      .catch(() => undefined)
    void call<string>('meta:logDir')
      .then((d) => setLogDir(d || ''))
      .catch(() => undefined)
    void fetch('/api/hub/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: HubHealth | null) => setHubHealth(d))
      .catch(() => setHubHealth(null))
  }, [])

  const changeWatchInterval = async (min: number) => {
    setIntervalMin(min)
    try {
      await call('settings:loginWatch', min)
      MessagePlugin.success(`账号登录态定时巡检已设为每 ${min} 分钟一次`)
    } catch (e) {
      MessagePlugin.error(e instanceof Error ? e.message : '更新巡检间隔失败')
    }
  }

  const openLogs = () => {
    void call('meta:openLogDir').catch(() => MessagePlugin.info(logDir || '仅桌面客户端支持直接打开目录'))
  }

  const activePort = hubHealth?.port ?? port

  return (
    <div className="wq-page">
      <ContentPageHeader
        title="客户端设置"
        subtitle="管理本机账号巡检策略、本地 HTTP / MCP 服务状态与数据日志目录"
        metrics={[
          { label: '运行模式', value: '本地独立模式', tone: 'primary' },
          { label: '本地 API', value: activePort ? `127.0.0.1:${activePort}` : '已启动', tone: 'success' },
          { label: '巡检频率', value: `每 ${intervalMin} 分钟`, tone: 'default' },
          { label: '数据隐私', value: '全量留存本机', tone: 'success' },
        ]}
      />

      <div className="wq-settings-grid">
        <ContentCard
          title="账号巡检与自动化"
          subtitle="控制本机已绑定平台账号的登录态保活与状态提醒"
        >
          <div className="wq-policy-list">
            <div className="wq-policy-item">
              <div className="wq-policy-icon is-indigo">
                <IconClock size={17} />
              </div>
              <div className="wq-policy-copy">
                <div className="wq-policy-title">账号定时巡检频率</div>
                <div className="wq-policy-desc">定期校验本机各平台登录态，掉线前尽早提醒</div>
              </div>
              <div className="wq-policy-control">
                <Select
                  style={{ width: 132 }}
                  value={intervalMin}
                  onChange={(v) => void changeWatchInterval(Number(v))}
                  options={[
                    { label: '每 5 分钟', value: 5 },
                    { label: '每 10 分钟', value: 10 },
                    { label: '每 30 分钟', value: 30 },
                    { label: '每 60 分钟', value: 60 },
                  ]}
                />
              </div>
            </div>
          </div>
        </ContentCard>

        <ContentCard
          title="本地 API 与 Agent 接入"
          subtitle="通过本机 HTTP API、CLI Skill 或 MCP 控制文章管理与多平台发布"
        >
          <div className="wq-policy-list">
            <div className="wq-policy-item">
              <div className="wq-policy-icon is-blue">
                <IconTerminal2 size={17} />
              </div>
              <div className="wq-policy-copy">
                <div className="wq-policy-title">本机控制端口</div>
                <div className="wq-policy-desc">
                  仅监听回环地址 127.0.0.1，供本机 CLI Skill 与 MCP Server 调用
                </div>
              </div>
              <div className="wq-policy-control">
                <Tag size="small" theme={hubHealth?.ok || activePort ? 'success' : 'default'} variant="light">
                  {activePort ? `:${activePort}` : '运行中'}
                </Tag>
              </div>
            </div>
          </div>
        </ContentCard>
      </div>

      <ContentCard title="本地运行与安全">
        <div className="wq-diag-bar">
          <div className="wq-diag-left">
            <div className="wq-diag-chip">
              <IconServer size={15} className="wq-diag-icon" />
              <span className="wq-diag-label">服务状态</span>
              {hubHealth?.ok ? (
                <Tag size="small" theme="success" variant="light">
                  本地服务运行中{hubHealth.port ? ` · :${hubHealth.port}` : ''}
                </Tag>
              ) : (
                <Tag size="small" theme="primary" variant="light">
                  本地桌面引擎已就绪
                </Tag>
              )}
            </div>

            <div className="wq-diag-chip">
              <IconShieldCheck size={15} className="wq-diag-icon is-ok" />
              <span className="wq-muted">所有文章、账号 Cookie 与发布记录均保存在本机独立分区，不上传云端</span>
            </div>
          </div>

          <div className="wq-diag-right">
            {logDir && (
              <Tooltip content={logDir} placement="top">
                <code className="wq-code-pill wq-log-path">{logDir}</code>
              </Tooltip>
            )}
            <Button variant="outline" icon={<IconFolderOpen size={15} />} onClick={openLogs}>
              打开日志目录
            </Button>
          </div>
        </div>
      </ContentCard>
    </div>
  )
}
