import type { AgenticChatRequest } from './agenticRuntime.js';

/** Only the user's own words may release ask_user or grant target consent. */
export function turnIntent(request: Pick<AgenticChatRequest,
  'prompt' | 'userInput' | 'isContinue' | 'isResume' | 'isRetry' | 'prepareOnly'
>) {
  const answered = request.isResume === true && !request.prompt;
  const recovery = answered || request.isContinue === true || request.isRetry === true;
  const input = (request.userInput ?? request.prompt ?? '').trim();
  const userText = request.prepareOnly || recovery || input.startsWith('[NEOX_') ? '' : input;
  return { recovery, answered, userText };
}

