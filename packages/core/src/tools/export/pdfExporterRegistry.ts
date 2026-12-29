
export interface PdfExportOptions {
  html: string;
  /** 绝对路径 —— 边界校验由调用方做完再进来 */
  savePath: string;
  pageSize?: 'A4' | 'A3' | 'A5' | 'Letter' | 'Legal';
  landscape?: boolean;
  margins?: { top?: number; bottom?: number; left?: number; right?: number };
}

export interface PdfExportResult {
  success: boolean;
  file_path?: string;
  size?: number;
  error?: string;
}

export type PdfExporter = (options: PdfExportOptions) => Promise<PdfExportResult>;

let globalPdfExporter: PdfExporter | null = null;

export function setPdfExporter(executor: PdfExporter | null): void {
  globalPdfExporter = executor;
}

export function getPdfExporter(): PdfExporter | null {
  return globalPdfExporter;
}
