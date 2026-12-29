import { describe, expect, it } from 'vitest';
import { composerModelKinds, preferredImageModel, incompatibleChatSelection, imageCommand } from '../composerModelKinds';

const model = (provider:string, name:string) => ({id:provider + ':' + name,name,providerId:provider});
const chat = model('subscription','deepseek-v4-flash'), image = model('subscription','gpt-image-2'), byokImage = model('custom','gpt-image-2'), speech = model('subscription','whisper');
describe('composer candidates and dispatch targets by model kind', () => {
  it('a chat-only catalog has no usable image model (including stale saved choices)', () => {
    const kinds = composerModelKinds([chat]);
    expect(kinds.chat).toEqual([chat]); expect(kinds.image).toEqual([]);
    expect(preferredImageModel(kinds.image, chat.id)).toBeNull();
  });
  it('image-/speech-only catalogs cannot provide chat candidates or a usable current chat selection', () => {
    for (const input of [[image],[speech],[speech,image]]) {
      const kinds = composerModelKinds(input);
      expect(kinds.chat).toEqual([]);
      expect(incompatibleChatSelection(input,kinds.chat,input[0])).toBe(true);
      expect(incompatibleChatSelection(input,kinds.chat,null)).toBe(true);
    }
  });
  it('retains recognized image models, exact remembered provider, and a valid chat choice', () => {
    const input=[speech,chat,image,byokImage], kinds=composerModelKinds(input);
    expect(kinds.chat).toEqual([chat]);
    expect(kinds.image).toEqual([image,byokImage]);
    expect(preferredImageModel(kinds.image, byokImage.id)).toBe(byokImage);
    expect(preferredImageModel(kinds.image, chat.id)).toBe(image);
    expect(incompatibleChatSelection(input, kinds.chat, chat)).toBe(false);
    expect(incompatibleChatSelection(input, kinds.chat, byokImage)).toBe(true);
  });
  it('recognizes inline image generation before a chat chip rerenders', () => {
    expect(imageCommand.test('/image a moon')).toBe(true);
    expect(imageCommand.test('/图片 画一张图')).toBe(true);
    expect(imageCommand.test('/imagesList')).toBe(false);
  });
});
