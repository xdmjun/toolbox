---
name: task-dispatcher
description: Use at the start of a non-trivial multi-phase task (new feature, refactor, debugging campaign, parallel batch) to pick a playbook, copy its steps into the todo list, and route to the right toolbox skill for each phase. Skip it for trivial single-step work — use the host's default flow instead.
metadata:
  zh-name: 任务调度器
---

# Task Dispatcher

## Overview

One entry point that composes the toolbox's individual skills into ordered
playbooks. Match the task to a playbook, open a todo list whose first items are
the playbook's steps copied verbatim, then load the skill each step names when
that step starts.

**Announce at start:** "I'm using the task-dispatcher skill to pick a playbook
for this task."

## When to Use / Not Use

- Use when the task spans multiple phases, or you are unsure which skills to
  chain and in what order.
- Do NOT use for trivial work (one-line fix, single lookup, quick question) or
  when the user's request already names the exact workflow.

## Playbooks

Match top-down; the first playbook whose shape fits wins. If none fits, run the
host's default flow and load skills ad hoc.

| # | Task shape | Playbook (ordered steps) |
|---|-----------|--------------------------|
| 1 | Concrete error text / stack / failing test | systematic-debugging → fix → verification-before-completion |
| 2 | New behavior, requirements already clear | writing-plans → executing-plans (or subagent-driven-development when subagents are available) → requesting-code-review → verification-before-completion |
| 3 | New behavior, idea still vague | brainstorming → writing-plans → executing-plans → verification-before-completion |
| 4 | Behavior-preserving restructure | test-driven-development (safety net first) → writing-plans → executing-plans → verification-before-completion |
| 5 | Read-only question (how / why / where) | No write skills: knowledge base first, then code-search tools; report findings with file:line pointers |
| 6 | 2+ independent tasks | dispatching-parallel-agents → aggregate results → verification-before-completion |
| 7 | Work is done, needs landing | finishing-a-development-branch |

## The Process

1. Match the task to a playbook (top-down, first fit).
2. Create the todo list: playbook steps copied verbatim as the first items,
   followed by task-specific items you already know.
3. When a step starts, load the skill it names and announce it. Skill selection
   INSIDE a step still follows the routing rules (`routing-decisions.md` /
   jev-router) when several skills could match.
4. Verify each step's exit condition before marking it completed.
5. If the task changes shape mid-run (bug found while building a feature),
   re-match to a new playbook and REPLACE the remaining todo items — do not
   silently continue the old plan.

## Relationship to Other Routing Layers

- `routing-decisions.md` (JEV calibration + skill arbitration table) decides
  WHICH single skill fires for a given signal — it stays authoritative inside
  each step and takes precedence over this skill's table on conflict.
- This skill only decides the ORDER and CHAINING of skills for a multi-phase
  task. It never overrides a loaded skill's own stop/ask rules.

## Remember

- Steps reference skills that already exist in this toolbox; do not invent names.
- verification-before-completion is mandatory in every playbook that writes code.
- Stop and ask when the task matches no playbook AND still spans multiple phases.
