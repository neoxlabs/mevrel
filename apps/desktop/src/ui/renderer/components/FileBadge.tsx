import React from 'react';
import data from '../assets/icons/file-badge-icons.json';
import './file-badge.css';

type IconSet = { icons: Record<string, { body: string; width?: number; height?: number }>; aliases?: Record<string, { parent: string }>; width?: number; height?: number };
const SET = data as unknown as IconSet;

function bodyOf(name: string): { body: string; w: number; h: number } | null {
  const ic = SET.icons[name] ?? (SET.aliases?.[name] ? SET.icons[SET.aliases[name].parent] : undefined);
  if (!ic) return null;
  return { body: ic.body, w: ic.width ?? SET.width ?? 16, h: ic.height ?? SET.height ?? 16 };
}

const BY_NAME: Array<[RegExp, string]> = [
  [/^package(-lock)?\.json$/i, 'nodejs'],
  [/^(pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|cargo\.lock|poetry\.lock)$/i, 'lock'],
  [/^\.git(ignore|attributes|modules)$/i, 'git'],
  [/^(dockerfile|docker-compose\.ya?ml)$|^dockerfile\./i, 'docker'],
  [/^readme(\.\w+)?$/i, 'readme'],
  [/^(license|licence)(\.\w+)?$/i, 'license'],
  [/^changelog(\.\w+)?$/i, 'changelog'],
  [/^\.env(\..+)?$/i, 'env'],
  [/^makefile$/i, 'makefile'],
  [/^vite\.config\./i, 'vite'],
  [/^tailwind\.config\./i, 'tailwindcss'],
];

const BY_EXT: Record<string, string> = {
  dart: 'dart', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'react-ts', jsx: 'react',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', py: 'python', ipynb: 'jupyter',
  md: 'markdown', mdx: 'markdown', json: 'json', jsonc: 'json', css: 'css', scss: 'sass', sass: 'sass', less: 'less',
  html: 'html', htm: 'html', java: 'java', go: 'go', rs: 'rust', swift: 'swift', kt: 'kotlin', kts: 'kotlin',
  vue: 'vue', svelte: 'svelte', astro: 'astro', yaml: 'yaml', yml: 'yaml', toml: 'toml', xml: 'xml',
  sh: 'console', bash: 'console', zsh: 'console', fish: 'console', ps1: 'console', bat: 'console',
  c: 'c', h: 'h', cpp: 'cpp', cc: 'cpp', hpp: 'hpp', cs: 'csharp', php: 'php', rb: 'ruby', lua: 'lua',
  r: 'r', scala: 'scala', ex: 'elixir', exs: 'elixir', hs: 'haskell', zig: 'zig', nix: 'nix', tf: 'terraform',
  proto: 'proto', gradle: 'gradle', sql: 'database', db: 'database', sqlite: 'database', prisma: 'prisma',
  graphql: 'graphql', gql: 'graphql', sol: 'solidity',
  svg: 'svg', png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', ico: 'image', bmp: 'image', avif: 'image', heic: 'image',
  pdf: 'pdf', doc: 'word', docx: 'word', rtf: 'word', xls: 'table', xlsx: 'table', csv: 'table', tsv: 'table',
  ppt: 'powerpoint', pptx: 'powerpoint', key: 'powerpoint',
  zip: 'zip', gz: 'zip', tgz: 'zip', rar: 'zip', '7z': 'zip', tar: 'zip',
  mp3: 'audio', wav: 'audio', m4a: 'audio', flac: 'audio', ogg: 'audio',
  mp4: 'video', mov: 'video', webm: 'video', mkv: 'video', avi: 'video',
  ttf: 'font', otf: 'font', woff: 'font', woff2: 'font',
  log: 'log', txt: 'document', text: 'document', ini: 'settings', conf: 'settings', cfg: 'settings',
  pem: 'certificate', crt: 'certificate', jar: 'jar', exe: 'exe', apk: 'android', lottie: 'lottie',
};

export function fileBadgeIconName(fileName: string): string {
  const base = (fileName || '').split(/[/\\]/).pop() || '';
  for (const [re, name] of BY_NAME) if (re.test(base)) return name;
  const ext = base.includes('.') ? (base.split('.').pop() || '').toLowerCase() : '';
  return BY_EXT[ext] ?? 'document';
}

export const FileBadge: React.FC<{ name: string; size?: number; className?: string }> = ({ name, size = 20, className }) => {
  const icon = bodyOf(fileBadgeIconName(name)) ?? bodyOf('document');
  const inner = Math.round(size * 0.62);
  return (
    <span className={`nx-file-badge${className ? ` ${className}` : ''}`} style={{ width: size, height: size }} aria-hidden="true">
      {icon && (
        <svg viewBox={`0 0 ${icon.w} ${icon.h}`} width={inner} height={inner} dangerouslySetInnerHTML={{ __html: icon.body }} />
      )}
    </span>
  );
};
