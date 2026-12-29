import { isChatModelInfo, isImageModelInfo } from '../../utils/modelKind';

type Entry = { id: string; name: string };
export function composerModelKinds<T extends Entry>(models: readonly T[]) {
  return { chat: models.filter(isChatModelInfo), image: models.filter(isImageModelInfo) };
}
export function preferredImageModel<T extends Entry>(images: readonly T[], remembered: string | null): T | null {
  return images.find(m => m.id === remembered) ?? images[0] ?? null;
}
export function incompatibleChatSelection<T extends Entry>(models: readonly T[], chat: readonly T[], selected?: Entry | null) {
  // An empty catalog/ordinary unresolved default still uses the existing login/loading flow.
  if (models.length && !chat.length) return true;
  if (!selected || selected.id.startsWith('default:')) return false;
  return !isChatModelInfo(selected) || (models.some(m => m.id === selected.id) && !chat.some(m => m.id === selected.id));
}
export const imageCommand = /^\/(?:图片|image)(?:\s+|$)/i;
export function modelKindHint(image: boolean, canPickChat: boolean, zh: boolean): string {
  if (image) return zh ? '当前没有可用的图像生成模型' : 'No image generation model is available';
  if (canPickChat) return zh ? '请选择可用的对话模型' : 'Select an available chat model';
  return zh ? '当前没有可用的对话模型' : 'No chat model is available';
}
