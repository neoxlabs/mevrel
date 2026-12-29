import React from 'react';
import { StarterGlyph } from './composerCommandIcons';
import cExplain from './starters-art/c-explain.webp?inline';
import cBug from './starters-art/c-bug.webp?inline';
import cFeature from './starters-art/c-feature.webp?inline';
import cTest from './starters-art/c-test.webp?inline';
import cReview from './starters-art/c-review.webp?inline';
import cNewapp from './starters-art/c-newapp.webp?inline';

export interface Starter {
  key: string;
  title: [string, string];
  sub: [string, string];
  text: [string, string];
  /** 要先给文件 */
  file?: boolean;
  art: string;
}

export const CODE_STARTERS: Starter[] = [
  {
    key: 'explain', art: cExplain,
    title: ['了解这个项目', 'Explain this project'],
    sub: ['结构、入口、怎么跑起来', 'Layout, entry points, how to run it'],
    text: ['带我了解这个项目：目录结构、主要模块各干什么、入口在哪、怎么在本地跑起来。', 'Walk me through this project: folder layout, what each main module does, the entry points, and how to run it locally.'],
  },
  {
    key: 'bug', art: cBug,
    title: ['修一个 bug', 'Fix a bug'],
    sub: ['说现象，它去查根因再改', 'Describe it; it finds the root cause'],
    text: ['有个 bug：【在这里写现象，比如点保存没反应 / 报什么错】。先找到根因，再修，修完跑一下相关测试。', 'There’s a bug: 【what happens, e.g. clicking save does nothing / the error message】. Find the root cause, fix it, then run the related tests.'],
  },
  {
    key: 'feature', art: cFeature,
    title: ['加一个功能', 'Add a feature'],
    sub: ['先出方案，你点头再写', 'Plans first, codes after you agree'],
    text: ['我想加一个功能：【在这里写要什么】。先看看现有代码，给我一个改动方案（改哪些文件、怎么做），我确认后再写。', 'I want to add: 【what you need】. Read the existing code, propose a plan (which files, what changes), and wait for my OK before coding.'],
  },
  {
    key: 'test', art: cTest,
    title: ['补测试', 'Write tests'],
    sub: ['给关键逻辑补上并跑通', 'Cover the key logic and run them'],
    text: ['给【在这里写模块或文件】补单元测试，覆盖正常和边界情况，用项目现有的测试框架，写完跑通。', 'Add unit tests for 【module or file】, covering normal and edge cases, using the project’s existing test setup, and make them pass.'],
  },
  {
    key: 'review', art: cReview,
    title: ['审一下改动', 'Review my changes'],
    sub: ['看没提交的代码，挑问题', 'Checks uncommitted code for problems'],
    text: ['帮我审一下还没提交的改动：有没有 bug、边界没处理、写法能更简单的地方，按严重程度列出来。', 'Review my uncommitted changes: bugs, unhandled edge cases, anything that could be simpler, ranked by severity.'],
  },
  {
    key: 'newapp', art: cNewapp,
    title: ['从零做个小应用', 'Build a small app'],
    sub: ['说想要什么，做出能跑的', 'Describe it, get something that runs'],
    text: ['帮我从零做一个【在这里写，比如记账网页 / 番茄钟小工具】，技术栈你来选简单的，做完告诉我怎么运行。', 'Build me a 【e.g. budgeting web page / pomodoro timer】 from scratch. Pick a simple stack and tell me how to run it.'],
  },
];

/** 一排起手卡片 (Code / 办公两套共用这一个网格) */
export const StarterGrid: React.FC<{ isZh: boolean; list: readonly Starter[]; gridKey: string }> = ({ isZh, list, gridKey }) => {
  const pick = (s: Starter) => {
    const text = isZh ? s.text[0] : s.text[1];
    try {
      window.dispatchEvent(new CustomEvent('neox:composer-fill', { detail: { text, focus: true, selectBlank: true, pickFile: s.file === true } }));
    } catch { /* 输入框不在也无妨 */ }
  };
  return (
    <div className="atl-empty-stage__below work-starters" role="list" aria-label={isZh ? '从一件事开始' : 'Start with one task'}>
      <div className="work-starters__head">
        <p className="work-starters__label">{isZh ? '不知道怎么说？点一个，改改【】里的字就能发' : 'Not sure what to say? Pick one, edit the 【】 parts, and send'}</p>
      </div>
      <div className="work-starters__grid" key={gridKey}>
        {list.map((s) => (
          <button key={s.key} type="button" role="listitem" className="work-starters__card" data-starter={s.key} onClick={() => pick(s)}>
            <span className="work-starters__glyph" aria-hidden="true">
              <StarterGlyph id={s.key} size={15} />
            </span>
            <span className="work-starters__text">
              <span className="work-starters__title">{isZh ? s.title[0] : s.title[1]}</span>
              <span className="work-starters__sub">{isZh ? s.sub[0] : s.sub[1]}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

/** Code 模式首屏的起手卡片 */
export const CodeStarters: React.FC<{ isZh: boolean }> = ({ isZh }) => <StarterGrid isZh={isZh} list={CODE_STARTERS} gridKey="code" />;
