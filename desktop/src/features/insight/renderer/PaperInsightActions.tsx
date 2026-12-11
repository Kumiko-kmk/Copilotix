import React from 'react'
import { Button, Dropdown, type MenuProps } from 'antd'
import { briefPhaseLabels, type BriefProgress, type PaperInsightSource } from '../contract/paperInsight'
import { usePaperInsight } from './usePaperInsight'

export default function PaperInsightActions(props: {
  documentId: string
  source?: PaperInsightSource
  onOpenSettings(): void
}): React.JSX.Element | null {
  const { state, ready, generate } = usePaperInsight(props.documentId, props.source)
  if (!props.source) return null
  const generating = state?.status === 'generating'
  const status = state?.status === 'unavailable' ? state.reason
    : state?.status === 'failed' ? state.error
      : generating ? <Elapsed progress={state.progress} />
        : ready && 'brief' in ready ? `${ready.brief.provenance.model.name} · ${ready.stale ? '论文内容已更新' : ready.promptOutdated ? '可用新版提示词重新生成' : 'AI 档案卡'}`
          : ready ? '旧版解读可继续阅读，可升级为新版档案卡。' : state ? '尚未生成 AI 档案卡。' : '正在读取档案卡…'
  const items: MenuProps['items'] = [
    { key: 'status', disabled: true, label: <span className="reader-insight-status" role="status">{status}</span> },
    ...(state?.status === 'unavailable'
      ? [{ key: 'settings', label: '前往服务连接设置' }]
      : generating
        ? [{ key: 'cancel', label: '取消生成', disabled: !props.source.cancel }]
        : [{ key: 'generate', label: ready ? '重新生成档案卡' : '生成 AI 档案卡', disabled: !state }])
  ]
  return <Dropdown trigger={['click']} menu={{ items, onClick: ({ key }) => {
    if (key === 'generate') generate()
    else if (key === 'settings') props.onOpenSettings()
    else if (key === 'cancel') void props.source?.cancel?.(props.documentId).catch(() => undefined)
  } }}>
    <Button type="text" className="reader-insight-action" aria-label="档案卡">{generating ? '档案卡 · 生成中' : '档案卡'}</Button>
  </Dropdown>
}

function Elapsed({ progress }: { progress?: BriefProgress }): React.JSX.Element {
  const [now, setNow] = React.useState(Date.now)
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  if (!progress) return <span>正在启动档案生成…</span>
  const seconds = (start: number) => Math.max(0, Math.floor((now - start) / 1000))
  return <span>{progress.repair ? '修订 · ' : ''}{briefPhaseLabels[progress.phase]} · 本步 {seconds(progress.phaseStartedAt)} 秒 · 总计 {seconds(progress.startedAt)} 秒</span>
}
