---
mode: agent
description: Run the REQ-XXX agentic pipeline via the supervisor agent.
model: claude-opus-4.6
tools: ['edit','search','runCommands','runTasks']
---

# /run-pipeline

Activate the **supervisor** agent and run its loop. Reads
`config/loop.config.json`, builds the story queue, and runs
planning -> codegen -> testgen -> rfc per story with HIL gates, budget
enforcement, self-heal, and stage-scoped Composite Context packets.

Usage:
  /run-pipeline req=REQ-XXX
  /run-pipeline req=REQ-XXX story=A-01
  /run-pipeline resume
  /run-pipeline req=REQ-XXX --max-story-tokens=150000 --spend-cap=8

Commands during the loop: APPROVE | REVISE <feedback> | SKIP | PAUSE | HALT | STATUS
