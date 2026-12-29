/**
 * Office document tools edition seam. Mevrel Open is the coding product: it ships
 * without the Word / spreadsheet writing tools and their delivery gate.
 * Reading spreadsheets (sheet_describe / sheet_get_range) is still available.
 */
import type { Tool } from '@mevrel/kernel/types/index.js';
import type { ToolPack } from './packs/toolPack.js';

export const WORD_TOOLS: Tool[] = [];

export const SHEET_WRITE_TOOLS: Tool[] = [];

export const OFFICE_WRITER_TOOL_NAMES: ReadonlySet<string> = new Set();

export const OFFICE_PACKS: ToolPack[] = [];

export type OfficeDeliveryCheck = { blocked: Record<string, unknown> } | { selfCheck: Record<string, unknown> };

export async function checkOfficeDelivery(_kind: string, _absPath: string): Promise<OfficeDeliveryCheck | null> {
  return null;
}
