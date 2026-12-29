---
name: "Loop"
description: "让一件事一直推进: 固定间隔跑, 或者自己掌握节奏一轮接一轮跑; 常用的循环存成技能下次一句话再开"
description_en: "Keep a task moving: run it on a fixed interval, or self-paced one iteration after another; save a recurring loop as a skill to restart it later"
user-invocable: true
neox:
  category: agent
  aliases: [loop, 循环, 一直跑, 持续推进]
  dangerLevel: safe
---

## 用法

`/loop [间隔] <要做的事 | /某个技能>`

- `/loop 10m 看一下 CI 有没有过` —— 固定间隔
- `/loop 把 BACKLOG.md 里的条目一条条做完` —— 不写间隔 = 自己掌握节奏
- `/loop /backlog-runner` —— 循环跑一个已有技能

## 怎么跑

1. **先拆参数**: 开头是 `30s / 5m / 2h / 1d` 这类就是间隔, 剩下的是任务。任务以 `/` 开头就是技能名, 每一轮按那个技能执行。

2. **有间隔** → 用 `cron_create` 建一个重复任务 (prompt 就是这条任务; 间隔换成 cron, 不足 1 分钟按 1 分钟)。告诉用户建好了、下次什么时候跑、怎么停 (说「停掉 loop」或在定时任务里删)。然后**立刻跑第一轮**, 不要等第一个间隔。

3. **没写间隔 (自己掌握节奏)** → 现在就跑第一轮。每一轮结束前自己判断:
   - 还有现成的活 → `schedule_wakeup(delaySeconds: 0, ...)`, 这一轮一结束马上接下一轮。**不要**为了「看起来稳」设 5 分钟、10 分钟 —— 用户最烦的就是活干完了还在干等。
   - 在等外部的东西 (构建、部署、CI、别人回复) → 按它真实要多久选等待时间 (60~3600 秒), 而不是固定一个数。
   - 目标达成、或者卡在只有用户能拍板的事上 → 不再安排, 说清楚停在哪、为什么。
   每次唤醒的 prompt 写成**完整的下一轮指令** (含原任务原话 + 现在进行到哪), 因为下一轮可能已经是压缩过的上下文。

4. **每一轮只汇报变化**: 做了什么、结果、下一步。一两行, 不复述任务。

5. **停**: 用户说停、按了停止、或者发了新的不相干的事 → 不再续 (`cron_delete` 删掉对应任务; 自定节奏的不再 `schedule_wakeup`)。

## 存成技能

同一个循环用户以后还会开 (比如「按清单推进」「盯发版」), 第一轮跑完后问一句要不要存成技能。要的话按 skill-creator 的格式写到 `~/.neox/skills/<名字>/SKILL.md` (只跟这个项目有关就写到项目的 `.neox/skills/`): 写清楚每一轮做什么、看哪个文件判断进度、什么时候算完。之后用户说 `/loop /<名字>` 就能直接开。
