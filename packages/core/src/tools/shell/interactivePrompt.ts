
const PROMPT_PATTERNS: RegExp[] = [
  /Enter:\s*confirm/i,                 // @clack/prompts (create-vite / create-astro / …)
  /↑\/↓ to navigate/i,
  /Use arrow[- ]keys/i,                // inquirer
  /\((?:y\/N|Y\/n|y\/n|yes\/no)\)\s*$/i,
  /\[(?:y\/N|Y\/n|y\/n)\]\s*$/i,
  /Ok to proceed\?\s*(?:\(y\))?\s*$/i, // npx 装包确认
  /Press (?:any key|enter) to continue/i,
  /^\s*\?\s.+›\s*.*$/m,                // prompts 库: "? Project name: › my-app"
  /(?:password|passphrase)[^\n]*:\s*$/i,
];

/** 只看最后几行, 已经答完滚上去的提问不算。 */
export function looksLikeInputPrompt(output: string): boolean {
  if (!output) return false;
  const tail = output.split('\n').slice(-8).join('\n').trimEnd();
  return PROMPT_PATTERNS.some((re) => re.test(tail));
}

export const INPUT_PROMPT_NEXT =
  'It is waiting for an interactive answer: background commands run in a terminal and nobody will type one. '
  + 'Stop it with bash_kill and rerun with the options that skip the questions (most scaffolders take the project name, a template flag, or --yes as arguments).';
