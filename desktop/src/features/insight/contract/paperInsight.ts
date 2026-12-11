/**
 * AI-generated structured reading of one paper, shown in the archive detail view.
 * Validated contract between the renderer and Main/Utility (see features/library/README.md 契約). Only paper content goes in; no import metadata.
 */
import { z } from 'zod'
import { paperBriefSchema } from '../core/paperBrief/schema'
import { briefAnchorsSchema } from '../core/paperBrief/contracts'
import { paperChatProviderSchema, PAPER_CHAT_MODELS, supportedChatModelSchema } from '@features/chat/contract/paperChatSchemas'
import type { ArchiveInsightSnapshot } from './archiveInsight'
export type { ArchiveInsightSnapshot } from './archiveInsight'

const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => ![...value].some((char) => char.charCodeAt(0) < 32 && !'\t\n\r'.includes(char)))
export const PAPER_INSIGHT_MAX_BYTES = 128 * 1024
export const paperInsightContentSchema = z.object({
  summary: text(1600), researchQuestion: text(2000), method: text(4000),
  contributions: z.array(text(1200)).max(12), findings: z.array(text(1200)).max(12),
  limitations: z.array(text(1200)).max(12), keywords: z.array(text(80)).max(20)
}).strict()
export const paperInsightSchema = paperInsightContentSchema.extend({
  model: z.object({ provider: paperChatProviderSchema, name: supportedChatModelSchema }).strict()
    .refine((model) => model.provider === 'codex' || PAPER_CHAT_MODELS[model.provider].includes(model.name)),
  generatedAt: z.iso.datetime(), sourceRevision: text(512)
}).strict()
export type PaperInsight = z.infer<typeof paperInsightSchema>
export const briefPhaseLabels = {
  queued: '等待档案生成名额', stored: '检查已有档案', routing: '选择可用模型', context: '读取并准备论文全文',
  modelQueue: '等待模型连接', firstText: '等待模型首段正文', writing: '生成中文档案',
  checking: '校验结构与原文证据', saving: '保存并回读档案'
} as const
export type BriefPhase = keyof typeof briefPhaseLabels
const progressSchema = z.object({
  phase: z.enum(Object.keys(briefPhaseLabels) as [BriefPhase, ...BriefPhase[]]),
  startedAt: z.number().int().nonnegative(), phaseStartedAt: z.number().int().nonnegative(),
  attempt: z.number().int().nonnegative(), repair: z.boolean()
}).strict()
export type BriefProgress = z.infer<typeof progressSchema>

export const paperInsightStateSchema = z.union([
  z.object({ status: z.literal('missing') }).strict(),
  z.object({ status: z.literal('generating'), progress: progressSchema.optional() }).strict(),
  z.object({ status: z.literal('ready'), insight: paperInsightSchema, stale: z.boolean() }).strict(),
  z.object({ status: z.literal('ready'), brief: paperBriefSchema, anchors: briefAnchorsSchema, stale: z.boolean(), promptOutdated: z.boolean() }).strict(),
  z.object({ status: z.literal('failed'), error: text(1024) }).strict(),
  z.object({ status: z.literal('unavailable'), reason: text(1024) }).strict()
])
export type PaperInsightState = z.infer<typeof paperInsightStateSchema>
export const paperInsightRequestSchema = z.object({ documentId: z.uuid() }).strict()
export const paperInsightReadRequestSchema = paperInsightRequestSchema.extend({ savedOnly: z.literal(true).optional() })
export const paperInsightChangedSchema = paperInsightRequestSchema.extend({ state: paperInsightStateSchema }).strict()
export const paperInsightRecordSchema = paperInsightRequestSchema.extend({ version: z.literal(1), insight: paperInsightSchema }).strict()
export const paperInsightSavedSchema = z.object({ saved: z.literal(true) }).strict()
export const paperInsightCancelSchema = z.object({ cancelled: z.boolean() }).strict()
/** What the archive page needs; App wires it to IPC once the pipeline exists. */
export interface PaperInsightSource {
  get(documentId: string): Promise<PaperInsightState>
  readSaved?(documentId: string): Promise<PaperInsightState>
  list?(documentIds: readonly string[]): Promise<ArchiveInsightSnapshot[]>
  generate(documentId: string): Promise<void>
  cancel?(documentId: string): Promise<unknown>
  /** Push updates while generating; returns an unsubscribe function. */
  subscribe(listener: (documentId: string, state: PaperInsightState) => void): () => void
}
