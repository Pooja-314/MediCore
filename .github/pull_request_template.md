## Summary
<!-- What and why -->

## Type of change
- [ ] Feature  - [ ] Bug fix  - [ ] Refactor  - [ ] Docs/CI

## Sensitive-change checklist (required review by a second engineer)
- [ ] Touches **access control** (`permissions.ts`, `access.ts`, auth middleware, route `authorize()` lists)
- [ ] Touches **clinical data structures** (`schema.prisma`, `prisma/migrations/**`)
- [ ] Touches **AI artifacts** (prompts, tool registry, intents, guardrails, evaluation sets, model config)
- [ ] Touches **billing/payment** logic or idempotency

If any box above is checked:
- [ ] Migration reviewed for data loss, locking and rollback plan
- [ ] Authorization tests added/updated (positive + denied case)
- [ ] AI evaluation tests updated; prompt version bumped
- [ ] No secrets or real patient data in the diff

## Test evidence
<!-- paste CI link or local test output -->
