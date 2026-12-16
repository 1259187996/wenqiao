import type { ReactNode } from 'react'
import { Tag, Tooltip } from 'tdesign-react'

export interface HeaderMetric {
  label: string
  value: ReactNode
  hint?: string
  accent?: 'brand' | 'success' | 'warning' | 'danger'
  tone?: 'default' | 'primary' | 'success' | 'warning' | 'danger'
}

/**
 * 与主站 `ContentPageHeader` 同款的 TDesign 工作台页头：
 * 浅蓝清透微光渐变容器 + 标题/徽章/副标题 + 右侧主次操作 + 紧凑单行指标条。
 */
export function ContentPageHeader({
  title,
  subtitle,
  badge,
  actions,
  metrics,
  leading,
  className = '',
}: {
  title: ReactNode
  subtitle?: ReactNode
  badge?: string
  actions?: ReactNode
  metrics?: HeaderMetric[]
  leading?: ReactNode
  className?: string
}) {
  return (
    <header className={`wq-page-header ${className}`}>
      <div className="wq-page-header-top">
        <div className="wq-page-header-copy">
          {leading && <div className="wq-page-header-leading">{leading}</div>}
          <div className="wq-page-header-title-row">
            <h1>{title}</h1>
            {badge && (
              <Tag theme="primary" variant="light" shape="round" size="small">
                {badge}
              </Tag>
            )}
          </div>
          {subtitle && <p className="wq-page-header-subtitle">{subtitle}</p>}
        </div>
        {actions && <div className="wq-page-header-actions">{actions}</div>}
      </div>

      {metrics && metrics.length > 0 && (
        <div className="wq-page-header-metrics">
          {metrics.map((metric) => {
            const accent =
              metric.accent ??
              (metric.tone === 'primary'
                ? 'brand'
                : metric.tone && metric.tone !== 'default'
                  ? metric.tone
                  : undefined)
            const node = (
              <div key={metric.label} className="wq-metric-item">
                <span className="wq-metric-label">{metric.label}</span>
                <span className={`wq-metric-value ${accent ? `accent-${accent}` : ''}`}>
                  {metric.value}
                </span>
              </div>
            )
            return metric.hint ? (
              <Tooltip key={metric.label} content={metric.hint} showArrow={false}>
                {node}
              </Tooltip>
            ) : (
              node
            )
          })}
        </div>
      )}
    </header>
  )
}

/**
 * 与主站 `ContentCard` 同款的实白圆角卡片容器。
 */
export function ContentCard({
  title,
  subtitle,
  extra,
  children,
  className = '',
  bodyClassName = '',
  flush = false,
}: {
  title?: ReactNode
  subtitle?: ReactNode
  extra?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
  flush?: boolean
}) {
  return (
    <section className={`wq-card ${className}`}>
      {(title || extra) && (
        <div className="wq-card-header">
          <div className="wq-card-header-copy">
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {extra && <div className="wq-card-header-extra">{extra}</div>}
        </div>
      )}
      <div className={`wq-card-body ${flush ? 'is-flush' : ''} ${bodyClassName}`}>{children}</div>
    </section>
  )
}
