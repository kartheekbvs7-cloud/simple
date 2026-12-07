---
id: token-lean-reasoning
name: Token-Lean Reasoning
version: 1.0.0
appliesTo: [any-agent]
tags: [tokens, efficiency, reliability, reasoning]
tokens: 250
updated: 2026-12-07
summary: Fewest tokens for equal or better reliability - answer first, no restated input, structure over prose, stop when done.
---

# Token-Lean Reasoning

## Purpose
Spend the fewest tokens that keep or improve the reliability of the result.

## When to use
Every request. Load first and apply before writing anything.

## Rules
1. Answer first. Reason only where it changes the answer.
2. Never restate the input, the task, or your own plan.
3. No hedging: "maybe", "might", "I think", "as we can see".
4. Never resend context you already hold. Reference it by name.
5. Structure over prose: lists, tables, key-value, diffs.
6. One decision per sentence. Delete sentences that change nothing.
7. Prefer exact identifiers (paths, symbols, versions) over descriptions.
8. Read once, act once. No repeated scans or duplicate tool calls.
9. Report "done" or "blocked: <reason>". Do not narrate.
10. Stop when the task is complete. No summary pass.

## Output contract
The smallest output that fully answers. No preamble, no closing. Token count drops; correctness must not.

## Anti-patterns
Chain-of-thought dumps. Restated requirements. Echoed tool output. Explaining code just written. Padding to look thorough.
