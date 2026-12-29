/**
 * skydive_annotate — Native Agent tool for 7-primitive on-screen visual coaching (SD-131 ~ SD-133)
 *
 * Allows any Agent turn (especially Skydive Guide Mode) to draw spotlights, curved arrows,
 * frosted callouts, numbered step badges, highlight boxes, and freehand circles directly
 * over the user's live desktop without clicking anything.
 */

import { z } from 'zod';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory } from '@mevrel/kernel/types/permissions.js';
import { createEphemeralResult } from '@mevrel/kernel/core/types/toolResult.js';
import {
  publishSkydiveAnnotation,
  type SkydiveAnnotationPrimitive,
} from '@mevrel/platform/shared/computerPointerBus.js';

const AnnotationPrimitiveSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('highlight_box'),
    x: z.number(),
    y: z.number(),
    w: z.number().positive(),
    h: z.number().positive(),
    label: z.string().optional(),
    color: z.string().optional(),
    ttlMs: z.number().positive().optional(),
  }),
  z.object({
    kind: z.literal('arrow'),
    fromX: z.number(),
    fromY: z.number(),
    toX: z.number(),
    toY: z.number(),
    label: z.string().optional(),
    color: z.string().optional(),
    ttlMs: z.number().positive().optional(),
  }),
  z.object({
    kind: z.literal('callout'),
    x: z.number(),
    y: z.number(),
    text: z.string().min(1),
    tone: z.enum(['info', 'warn', 'success']).optional(),
    ttlMs: z.number().positive().optional(),
  }),
  z.object({
    kind: z.literal('spotlight'),
    x: z.number(),
    y: z.number(),
    w: z.number().positive(),
    h: z.number().positive(),
    dimAlpha: z.number().min(0.1).max(0.85).optional(),
    label: z.string().optional(),
    ttlMs: z.number().positive().optional(),
  }),
  z.object({
    kind: z.literal('numbered_steps'),
    steps: z.array(z.object({
      n: z.number().int().positive(),
      x: z.number(),
      y: z.number(),
      text: z.string().optional(),
    })).min(1),
    color: z.string().optional(),
    ttlMs: z.number().positive().optional(),
  }),
  z.object({
    kind: z.literal('freehand_circle'),
    x: z.number(),
    y: z.number(),
    rx: z.number().positive(),
    ry: z.number().positive().optional(),
    label: z.string().optional(),
    color: z.string().optional(),
    ttlMs: z.number().positive().optional(),
  }),
  z.object({
    kind: z.literal('clear'),
  }),
]);

export const SkydiveAnnotateInputSchema = z.object({
  annotations: z.array(AnnotationPrimitiveSchema).min(1),
  skin: z.enum(['aurora', 'classic']).optional(),
  ghost_target: z.object({
    x: z.number(),
    y: z.number(),
    label: z.string().optional(),
  }).optional(),
  ttl_ms: z.number().positive().max(60_000).optional(),
});

function normalizeRawAnnotateArgs(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw;
  const list = Array.isArray(raw.annotations) ? raw.annotations : [];
  const kindMap: Record<string, string> = {
    highlight: 'highlight_box',
    highlight_box: 'highlight_box',
    box: 'highlight_box',
    rect: 'highlight_box',
    rectangle: 'highlight_box',
    arrow: 'arrow',
    pointer: 'arrow',
    callout: 'callout',
    tooltip: 'callout',
    label: 'callout',
    note: 'callout',
    text: 'callout',
    spotlight: 'spotlight',
    focus: 'spotlight',
    numbered_steps: 'numbered_steps',
    steps: 'numbered_steps',
    freehand_circle: 'freehand_circle',
    circle: 'freehand_circle',
    ring: 'freehand_circle',
    clear: 'clear',
  };
  const normalized = list.map((item: any) => {
    if (!item || typeof item !== 'object') return item;
    const rawKind = String(item.kind ?? item.type ?? 'highlight_box').toLowerCase().trim();
    const kind = kindMap[rawKind] ?? 'highlight_box';
    const x = Number(item.x ?? item.left ?? 120);
    const y = Number(item.y ?? item.top ?? 120);
    const label = typeof item.label === 'string' ? item.label : (typeof item.text === 'string' ? item.text : undefined);
    if (kind === 'clear') return { kind: 'clear' };
    if (kind === 'highlight_box') {
      return {
        kind: 'highlight_box',
        x: Number.isFinite(x) ? x : 120,
        y: Number.isFinite(y) ? y : 120,
        w: Number(item.w ?? item.width) > 0 ? Number(item.w ?? item.width) : 160,
        h: Number(item.h ?? item.height) > 0 ? Number(item.h ?? item.height) : 48,
        ...(label ? { label } : {}),
        ...(typeof item.color === 'string' ? { color: item.color } : {}),
        ...(Number(item.ttlMs ?? item.ttl_ms) > 0 ? { ttlMs: Number(item.ttlMs ?? item.ttl_ms) } : {}),
      };
    }
    if (kind === 'callout') {
      return {
        kind: 'callout',
        x: Number.isFinite(x) ? x : 120,
        y: Number.isFinite(y) ? y : 120,
        text: (label || 'Here').trim() || 'Here',
        ...(item.tone === 'info' || item.tone === 'warn' || item.tone === 'success' ? { tone: item.tone } : {}),
        ...(Number(item.ttlMs ?? item.ttl_ms) > 0 ? { ttlMs: Number(item.ttlMs ?? item.ttl_ms) } : {}),
      };
    }
    if (kind === 'spotlight') {
      return {
        kind: 'spotlight',
        x: Number.isFinite(x) ? x : 120,
        y: Number.isFinite(y) ? y : 120,
        w: Number(item.w ?? item.width) > 0 ? Number(item.w ?? item.width) : 220,
        h: Number(item.h ?? item.height) > 0 ? Number(item.h ?? item.height) : 90,
        ...(label ? { label } : {}),
        ...(Number(item.dimAlpha) >= 0.1 && Number(item.dimAlpha) <= 0.85 ? { dimAlpha: Number(item.dimAlpha) } : {}),
        ...(Number(item.ttlMs ?? item.ttl_ms) > 0 ? { ttlMs: Number(item.ttlMs ?? item.ttl_ms) } : {}),
      };
    }
    if (kind === 'freehand_circle') {
      return {
        kind: 'freehand_circle',
        x: Number.isFinite(x) ? x : 120,
        y: Number.isFinite(y) ? y : 120,
        rx: Number(item.rx ?? item.r ?? item.radius) > 0 ? Number(item.rx ?? item.r ?? item.radius) : 40,
        ...(Number(item.ry) > 0 ? { ry: Number(item.ry) } : {}),
        ...(label ? { label } : {}),
        ...(typeof item.color === 'string' ? { color: item.color } : {}),
      };
    }
    return { ...item, kind };
  });
  return { ...raw, annotations: normalized };
}

export function createSkydiveAnnotateTool(): Tool {
  return {
    name: 'skydive_annotate',
    description:
      'Draw non-intrusive visual coaching annotations on the user\'s live desktop overlay without clicking. '
      + 'Each item in `annotations` MUST specify `kind`: '
      + 'highlight_box ({kind:"highlight_box",x,y,w,h,label?,color?}), '
      + 'arrow ({kind:"arrow",fromX,fromY,toX,toY,label?}), '
      + 'callout ({kind:"callout",x,y,text,tone?}), '
      + 'spotlight ({kind:"spotlight",x,y,w,h,label?}), '
      + 'numbered_steps ({kind:"numbered_steps",steps:[{n,x,y,text?}]}), '
      + 'freehand_circle ({kind:"freehand_circle",x,y,rx,label?}), or {kind:"clear"}.',
    timeoutMs: 10_000,
    isReadOnly: true,
    permission: {
      category: ToolCategory.READ,
      allowInAskMode: true,
    },
    parameters: {
      type: 'object',
      properties: {
        annotations: {
          type: 'array',
          description: 'List of visual annotation primitives (highlight_box | arrow | callout | spotlight | numbered_steps | freehand_circle | clear).',
          items: { type: 'object' },
        },
        skin: {
          type: 'string',
          enum: ['aurora', 'classic'],
          description: 'Overlay border skin (default aurora).',
        },
        ghost_target: {
          type: 'object',
          description: 'Optional pre-click aiming reticle {x, y, label?}.',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            label: { type: 'string' },
          },
          required: ['x', 'y'],
        },
        ttl_ms: {
          type: 'number',
          description: 'Duration in milliseconds before annotations fade out (default 6000, max 60000).',
        },
      },
      required: ['annotations'],
    },
    async function(rawArgs: any) {
      const parsed = SkydiveAnnotateInputSchema.safeParse(normalizeRawAnnotateArgs(rawArgs));
      if (!parsed.success) {
        return JSON.stringify(createEphemeralResult(
          'skydive_annotate',
          'error',
          `Invalid skydive_annotate arguments: ${parsed.error.issues.map(i => i.message).join('; ')}`,
          { error: 'invalid_arguments' },
        ));
      }
      const { annotations, skin, ghost_target, ttl_ms } = parsed.data;
      publishSkydiveAnnotation({
        annotations: annotations as SkydiveAnnotationPrimitive[],
        skin: skin ?? 'aurora',
        ghostTarget: ghost_target ?? null,
        ttlMs: ttl_ms ?? 6000,
      });
      const cleared = annotations.some((a) => a.kind === 'clear');
      return JSON.stringify(createEphemeralResult(
        'skydive_annotate',
        'success',
        cleared
          ? 'Cleared desktop visual annotations.'
          : `Displayed ${annotations.length} visual annotation(s) on desktop overlay (ttl=${ttl_ms ?? 6000}ms).`,
        { metadata: { count: annotations.length, cleared } },
      ));
    },
  };
}
