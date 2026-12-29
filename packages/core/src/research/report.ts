
import type { ResearchLedger, ClaimStatus, SourceKind, NarrativeTable, NarrativeChart } from './ledger.js';
import { ledgerStats } from './ledger.js';

const STATUS_LABEL: Record<ClaimStatus, string> = {
  supported: '多来源支持',
  'single-source': '单一来源',
  disputed: '有分歧',
  unverified: '未核实',
};

/**
 * 剥掉依据编号。
 *
 * `[C12]` 是**给代码看的**: synthesis 用它校验每句话都挂得上真实结论, 挂不上就丢。
 * 校验完就该消失 —— 读者要的是一份报告, 不是带着内部编号的账本转储。
 */
function stripCites(text: string): string {
  return String(text ?? '')
    .replace(/\[C\d+\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([，。、；：!?)）])/g, '$1')
    .trim();
}

/** 表格单元格: 竖线要转义、换行要压掉, 否则整张表散架 */
function cell(text: string): string {
  return stripCites(text).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
}

/** 跟 rehype-slug 同规则 —— 目录要跳得动 */
export function splitLongParas(paras: string[], softMax = 190, target = 140): string[] {
  const out: string[] = [];
  for (const p of paras) {
    if (p.length <= softMax) { out.push(p); continue; }
    /* 连标点一起留在句子里 (split 会丢标点, 所以用 match) */
    const sents = p.match(/[^。！？；!?;]+[。！？；!?;]*/g) ?? [p];
    let buf = '';
    for (const s of sents) {
      buf += s;
      if (buf.length >= target) { out.push(buf.trim()); buf = ''; }
    }
    if (buf.trim()) {
      /* 收尾太短就并回上一段, 免得掉出一个孤零零的半句 */
      if (buf.trim().length < 40 && out.length > 0) out[out.length - 1] += buf.trim();
      else out.push(buf.trim());
    }
  }
  return out;
}

/** 几何信息图 —— 走图表卡的同名形态, 不是文字型结构件 */
const GEO_INFO = new Set(['pyramid', 'funnel', 'target', 'river']);

export function plain(text: string): string {
  return stripCites(text).replace(/\*\*/g, '').replace(/__/g, '').trim();
}

function slug(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

function renderTable(t: NarrativeTable, no: number): string[] {
  const headers = t.headers.map((h) => cell(h));
  const width = headers.length;
  const rows = t.rows
    .map((r) => {
      const cells = r.slice(0, width).map((c) => cell(c));
      while (cells.length < width) cells.push('');
      return `| ${cells.join(' | ')} |`;
    });
  return [
    `<p class="nx-figcap">表 ${no} · ${cell(t.title)}</p>`,
    '',
    `| ${headers.join(' | ')} |`,
    `|${headers.map(() => '---').join('|')}|`,
    ...rows,
    '',
  ];
}

function renderChart(c: NarrativeChart, no: number): string[] {
  const safe = (s: string) => cell(s).replace(/"/g, '');
  const payload = {
    /* 标题不进卡片: 上面那行「图 N · …」已经是题注, 卡片再来一遍就是重复。
     * 形态由模型按数据性质选 (synthesis 那层已经过白名单), 没给就按类别对比画柱状。 */
    type: c.type || 'column',
    /* 报告画幅 —— 聊天里的图是压扁的文中插图, 报告里的图是主角, 见 ChartData.size */
    size: 'report',
    ...(c.yLabel ? { unit: safe(c.yLabel) } : {}),
    series: c.labels.map((l, i) => ({ label: safe(l), value: c.values[i] })),
    /* 多系列: labels 当横轴类别, 每个 series 一种颜色 —— 颜色这才编码了信息。
     * 单系列时不发这个字段, 卡片照旧画单色渐变柱 (一根柱一个色只是彩虹)。 */
    ...(c.series && c.series.length > 1
      ? { multi: c.series.slice(0, 4).map((s) => ({ name: safe(s.name), values: s.values })) }
      : {}),
  };
  return [
    `<p class="nx-figcap">图 ${no} · ${cell(c.title)}</p>`,
    '',
    '```neox-card:chart',
    JSON.stringify(payload),
    '```',
    '',
    /* 图说在图**下面**、来源**上面**: 标题给结论, 图说说该看哪儿, 来源给可核对性 */
    ...(c.note ? [`<p class="nx-fignote">${cell(c.note)}</p>`, ''] : []),
  ];
}

export interface RenderReportOptions {
  /** 报告标题, 默认用账本的 topic */
  title?: string;
}

/** 把账本渲染成一份可交付的 markdown 报告。 */
export function renderReportMarkdown(ledger: ResearchLedger, opts: RenderReportOptions = {}): string {
  const st = ledgerStats(ledger);
  const nar = ledger.narrative;
  const parts: string[] = [];

  parts.push(`# ${opts.title || ledger.topic}`, '');
  parts.push(
    `**调研期间** ${ledger.startedAt.slice(0, 10)} ｜ **覆盖** ${st.domains} 个站点 · ${st.sources} 篇资料`
    + ` ｜ **方法** 多路并行检索 + 逐条原文核对`,
    '',
  );

  /* 归纳没跑成 —— 照实说, 但**绝不**回落成逐条转储 (那正是用户骂了四轮的东西) */
  if (!nar) {
    parts.push(
      '> [!WARNING]',
      '> 这一轮的归纳没有完成，报告正文写不出来。',
      `> 已核对的材料都在账本里（${st.claims} 条结论 / ${st.sources} 篇资料），可以重跑归纳。`,
      '',
    );
    return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  /* 这份正文是上一轮留下的 —— 必须在最显眼的位置说清楚, 否则读者会当成本轮结论 */
  if (nar.stale) {
    parts.push(
      '> [!WARNING]',
      `> 下面的正文来自**上一轮归纳**（${nar.generatedAt.slice(0, 16).replace('T', ' ')}），本轮的收尾归纳没有跑成。`,
      '> 账本里的证据已经是最新的，但结论段落还没跟上 —— 重跑一次归纳即可。',
      '',
    );
  }

  /* ── 执行摘要 ── SCR/金字塔: 加粗主句给判断, 子弹只放数字。
   * 只读加粗那几行就该拿到完整论点 —— 这是咨询报告和"要点罗列"的分界线。
   * 老账本没有 execSummary, 退回到 summary 那版列表, 不能因为字段新增就渲不出来。 */
  const exec = nar.execSummary ?? [];
  if (exec.length > 0) {
    parts.push('## 执行摘要', '');
    for (const b of exec) {
      parts.push(`**${plain(b.lead)}**`, '');
      for (const p of b.points) parts.push(`- ${plain(p)}`);
      parts.push('');
    }
  } else if (nar.summary.length > 0) {
    parts.push('## 摘要', '');
    for (const s of nar.summary) parts.push(`- ${stripCites(s)}`);
    parts.push('');
  }

  /* ── 关键指标 ── 顶在正文之前, 三秒拿到量级; 最后一列是判断不是数据 */
  if (nar.kpis && nar.kpis.rows.length > 0) {
    const hasChange = nar.kpis.rows.some((r) => !!r.change);
    parts.push(
      '## 关键指标',
      '',
      hasChange ? '| 指标 | 数值 | 变化 | 怎么读 |' : '| 指标 | 数值 | 怎么读 |',
      hasChange ? '|---|---|---|---|' : '|---|---|---|',
      ...nar.kpis.rows.map((r) => (hasChange
        ? `| ${cell(r.name)} | ${cell(r.value)} | ${cell(r.change || '—')} | ${stripCites(cell(r.read))} |`
        : `| ${cell(r.name)} | ${cell(r.value)} | ${stripCites(cell(r.read))} |`)),
      '',
    );
    if (nar.kpis.source) parts.push(`<p class="nx-figsrc">数据来源：${cell(nar.kpis.source)}</p>`, '');
  }

  /* ── 目录 ── */
  const toc = nar.sections.map((s, i) => `- [${i + 1}. ${s.title}](#${slug(`${i + 1}. ${s.title}`)})`);
  if (nar.disputes.length > 0 || nar.openQuestions.length > 0) {
    toc.push(`- [未定论：分歧在哪、靠什么能定](#${slug('未定论：分歧在哪、靠什么能定')})`);
  }
  if (nar.recommendations.length > 0) toc.push(`- [接下来看什么](#${slug('接下来看什么')})`);
  if (toc.length > 2) parts.push('## 目录', '', ...toc, '');

  /* ── 正文 ── 章节、表、图全由模型定 */
  let tableNo = 0;
  let chartNo = 0;
  nar.sections.forEach((sec, i) => {
    parts.push(`## ${i + 1}. ${sec.title}`, '');
    /* 章首先给结论再展开论证 —— 顺序反过来读者就得读完整章才知道要点 */
    if (sec.lead) parts.push(`**${plain(sec.lead)}**`, '');
    /* 正文按空行分段 —— 图要能挂在具体某一段之后 (见 NarrativeChart.anchor) */
    const paras = splitLongParas(
      stripCites(sec.body).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean),
    );
    const WIDE = new Set(['river', 'line', 'area']);
    type Fig = { wide: boolean; lines: string[]; anchor?: number };
    const figs: Fig[] = [
      ...sec.charts.map((c): Fig => {
        chartNo += 1;
        return {
          wide: WIDE.has(c.type || 'column'),
          ...(c.anchor !== undefined ? { anchor: c.anchor } : {}),
          /* 来源行贴着图走 —— 专业报告里图表下面这一行说清机构/日期/口径, 缺了就是没出处的数 */
          lines: [...renderChart(c, chartNo), ...(c.source ? [`<p class="nx-figsrc">数据来源：${cell(c.source)}</p>`, ''] : [])],
        };
      }),
      /* 信息图跟图共用「图 N」编号 —— 对读者来说它们都是图, 分两套号只会让引用变乱 */
      ...(sec.infographics ?? []).filter((g) => {
        if (!GEO_INFO.has(g.kind)) return true;
        const nums = g.items.map((it) => Number(String(it.value ?? '').replace(/[^\d.-]/g, '')));
        return nums.some((v) => Number.isFinite(v) && v !== 0);
      }).map((g): Fig => {
        chartNo += 1;
        return {
          wide: false,
          lines: [
            `<p class="nx-figcap">图 ${chartNo} · ${cell(g.title)}</p>`,
            '',
            /* 几何信息图 (山峰/漏斗/靶心/河流) 走**图表卡**的同名形态, 数据是 labels/values;
             * 文字型那三种 (metrics/timeline/steps) 各有自己的卡。分流在这里做, 因为
             * 卡片名和 kind 只有这三种是同名的。 */
            GEO_INFO.has(g.kind) ? '```neox-card:chart' : `\`\`\`neox-card:${g.kind}`,
            GEO_INFO.has(g.kind)
              ? JSON.stringify({
                type: g.kind,
                size: 'report',
                series: g.items.map((it) => ({
                  label: cell(String(it.label ?? '')),
                  value: Number(String(it.value ?? '').replace(/[^\d.-]/g, '')) || 0,
                })),
              })
              : JSON.stringify({
                title: cell(g.title),
                size: 'report',
                items: g.items.map((it) => Object.fromEntries(
                  Object.entries(it).map(([k, v]) => [k, cell(String(v ?? ''))]),
                )),
              }),
            '```',
            '',
            ...(g.source ? [`<p class="nx-figsrc">数据来源：${cell(g.source)}</p>`, ''] : []),
          ],
        };
      }),
    ];
    const pushPair = (a: Fig, b: Fig) => {
      parts.push('<div class="nx-figs">', '');
      for (const f of [a, b]) parts.push('<div class="nx-fig">', '', ...f.lines, '</div>', '');
      parts.push('</div>', '');
    };
    /** 同一批图: 窄的两两并排, 宽的独占一行 */
    const pushGroup = (group: Fig[]) => {
      for (let k = 0; k < group.length;) {
        const cur = group[k];
        const next = group[k + 1];
        if (!cur.wide && next && !next.wide) { pushPair(cur, next); k += 2; } else { parts.push(...cur.lines); k += 1; }
      }
    };

    const byPara = new Map<number, Fig[]>();
    const tail: Fig[] = [];
    figs.forEach((f) => {
      const at = f.anchor;
      if (at === undefined || at >= paras.length) { tail.push(f); return; }
      byPara.set(at, [...(byPara.get(at) ?? []), f]);
    });
    paras.forEach((p, pi) => {
      parts.push(p, '');
      const here = byPara.get(pi);
      if (here) pushGroup(here);
    });
    pushGroup(tail);
    for (const t of sec.tables) {
      tableNo += 1;
      parts.push(...renderTable(t, tableNo));
      if (t.source) parts.push(`<p class="nx-figsrc">数据来源：${cell(t.source)}</p>`, '');
    }
  });

  /* ── 争议 ── 整个功能最值钱的东西: 两边都摆出来, 再给判断 */
  if (nar.disputes.length > 0) {
    parts.push('## 未定论：分歧在哪、靠什么能定', '');
    nar.disputes.forEach((d, i) => {
      parts.push(
        `### 争点 ${i + 1} · ${stripCites(d.point)}`,
        '',
        ...(d.sideA ? [`**一方**：${stripCites(d.sideA)}`, ''] : []),
        ...(d.sideB ? [`**另一方**：${stripCites(d.sideB)}`, ''] : []),
        ...(d.judgement ? [`**判断**：${stripCites(d.judgement)}`, ''] : []),
        ...(d.resolver ? [`**怎么能定**：${stripCites(d.resolver)}`, ''] : []),
      );
    });
    if (nar.openQuestions.length > 0) {
      parts.push('### 还缺的证据', '', ...nar.openQuestions.map((q) => `- ${stripCites(q)}`), '');
    }
  }

  if (nar.recommendations.length > 0) {
    parts.push('## 接下来看什么', '', ...nar.recommendations.map((r) => `- ${stripCites(r)}`), '');
  }

  /* ── 方法与局限 ── 正经报告都有这一节: 什么没覆盖、哪些证据弱 */
  const limits = [...nar.limits.map(stripCites)];
  const saidCoverage = limits.some((l) => /单一来源|未进入|覆盖面/.test(l));
  if (!saidCoverage && st.singleSource > 0 && st.claims > 0) {
    limits.push(`本轮 ${st.claims} 条核对过的结论中，${st.singleSource} 条只有单一来源支撑，`
      + `${st.disputed} 条各来源说法不一。`);
  }
  limits.push('未覆盖到的问题不会出现在上面；原始材料与网页快照已归档，可回溯核对。');
  parts.push('## 方法与局限', '', ...limits.map((l) => `- ${l}`), '');

  if (ledger.sources.length > 0) {
    const line = (s: ResearchLedger['sources'][number]) => {
      const title = cell(s.title || s.hostname).slice(0, 60);
      const when = (s.publishedAt || s.fetchedAt || '').slice(0, 10);
      return `- [${title}](${s.url})${when ? ` · ${when}` : ''}`;
    };
    parts.push(
      '<details>',
      `<summary>来源（${ledger.sources.length}）</summary>`,
      '',
      ...ledger.sources.map(line),
      '',
      '</details>',
      '',
    );
  }

  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/**
 * 给右栏看板用的结构 (不落渲染文案 —— 按仓库规矩, 渲染层自己决定怎么画)。
 */
export interface ResearchBoardData {
  topic: string;
  stats: ReturnType<typeof ledgerStats>;
  claims: Array<{
    cid: string;
    text: string;
    status: ClaimStatus;
    statusLabel: string;
    support: Array<{ sid: string; url: string; hostname: string; quote: string; loc?: string }>;
    contradict: Array<{ sid: string; url: string; hostname: string; quote: string; loc?: string }>;
    lean?: string;
  }>;
  sources: Array<{ sid: string; url: string; title: string; hostname: string; kind: SourceKind; publishedAt?: string; fetchedAt: string }>;
}

export function buildBoardData(ledger: ResearchLedger): ResearchBoardData {
  const resolve = (ev: { sid: string; quote: string; loc?: string }) => {
    const src = ledger.sources.find((s) => s.sid === ev.sid);
    return { sid: ev.sid, url: src?.url ?? '', hostname: src?.hostname ?? '', quote: ev.quote, loc: ev.loc };
  };
  return {
    topic: ledger.topic,
    stats: ledgerStats(ledger),
    claims: ledger.claims.map((c) => ({
      cid: c.cid,
      text: c.text,
      status: c.status,
      statusLabel: STATUS_LABEL[c.status],
      support: c.support.map(resolve),
      contradict: c.contradict.map(resolve),
      lean: c.lean,
    })),
    sources: ledger.sources.map((s) => ({
      sid: s.sid, url: s.url, title: s.title, hostname: s.hostname,
      kind: s.kind, publishedAt: s.publishedAt, fetchedAt: s.fetchedAt,
    })),
  };
}
