---
# ── Required ──────────────────────────────────────────────
name: skill-name-kebab-case
description: >
  One or two sentences explaining what this skill does and when
  a staff member should use it. Be specific about the trigger.

# ── Optional metadata ─────────────────────────────────────
version: 0.1.0
author: Your Name
tags: [category, audience, workflow]
audience: staff          # e.g. teachers, admins, counselors, all
model_hints:
  temperature: 0.2
  max_tokens: 800
inputs:
  - name: input_name
    type: string
    required: true
    description: What this input is.
outputs:
  - name: output_name
    type: markdown
    description: What the skill produces.
---

# Skill Name

## Purpose
A short paragraph describing the problem this skill solves and the
outcome it produces.

## When to use
- Use this skill when ...
- Also useful for ...
- **Do not** use this skill for ...

## Inputs
| Name | Type | Required | Description |
|------|------|----------|-------------|
| `input_name` | string | yes | What this input is. |
| `optional_input` | string | no | Defaults to ... |

## Instructions
Step-by-step guidance the skill should follow. Write these as
imperative instructions to the model or to the staff member.

1. Read the provided input carefully.
2. Identify the key facts that must be included.
3. Draft the response following the output format below.
4. Check for tone, accuracy, and student-data privacy before returning.

## Output format
Describe exactly what the output should look like. Include a fenced
example or a markdown skeleton.

```markdown
## Summary
...

## Details
...