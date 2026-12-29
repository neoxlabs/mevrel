/**
 * PPT preview engine seam. Mevrel Open ships without the PPTX engine:
 * parsePptx rejects, the surface panel shows "preview unavailable" and
 * deliverable cards fall back to their illustration.
 */
import type React from 'react';

export type SlideModel = Record<string, unknown>;

export interface PresentationModel {
  slides: SlideModel[];
  slideWidth: number;
  slideHeight: number;
}

export async function parsePptx(_buf: ArrayBuffer): Promise<PresentationModel> {
  throw new Error('PPT preview is not available in this build. Open the file in another app.');
}

export const SlideView: React.FC<{
  slide: SlideModel;
  presentation: PresentationModel;
  containerWidth: number;
  thumbnail?: boolean;
}> = () => null;
