/**
 * PPT tools edition seam. Mevrel Open is the coding product and ships without the
 * PPTX engine, so there are no PPT tools and no delivery gate for .pptx surfaces.
 */
import type { Tool } from '@mevrel/kernel/types/index.js';

export const PPTX_TOOLS: Tool[] = [];

export type PptxDeliveryVerdict =
  | { status: 'blocked'; report: { mustFixCount: number; slideCount: number; issues: unknown } }
  | { status: 'pass' | 'external' | 'unavailable' };

export interface CompactPptxIssues {
  issues: string[];
  shown: number;
  dropped: number;
  mustFixCount: number;
  payload: Record<string, unknown>;
}

export interface PptxDeliveryGate {
  inspectPptxForDelivery(pptxPath: string): Promise<PptxDeliveryVerdict>;
  describeVerdict(verdict: PptxDeliveryVerdict): Record<string, unknown>;
  blockedPptxIssues(report: { issues: unknown; mustFixCount: number }): CompactPptxIssues;
}

export const loadPptxDeliveryGate: (() => Promise<PptxDeliveryGate>) | null = null;
