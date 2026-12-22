---
description: TypeScript conventions for component filenames, props, types, and type safety.
globs: '*.ts, *.tsx'
alwaysApply: false
---

- Always define a named `type` for component props above the component. Never use inline object types for props. Name it after the component: `type ChatPanelProps = { ... }`.
- Use kebab-case for all source filenames, including components, hooks, utilities, and tests: `chat-panel.tsx`, `use-chat.ts`, `chat-panel.test.tsx`. Follow the file naming and reference rules in the root `AGENTS.md` when renaming or deleting files. Keep component and props identifiers in PascalCase (`ChatPanel`, `ChatPanelProps`) and hooks/functions in camelCase (`useChat`).
- Never use `any`. Use `unknown` when the type is truly unknown, then narrow it.
- Never cast with `as any`. Prefer proper typing or `as unknown as T` with a comment explaining why.
- Reuse existing types from `lib/types.ts` instead of redefining equivalent shapes.
- Prefer `type` over `interface` for consistency.
- Use `import type` for type-only imports.
- Use `undefined` by default for missing values. Use `null` only when `undefined` cannot express the intended behavior, such as explicitly clearing a field in a JSON patch.
- Avoid `T | null | undefined` and `field?: T | null`. When both mean “missing”, normalize them to one value at the boundary.
- Never give `null` and `undefined` different meanings in the same variable or field. Use a discriminated union for distinct states like `loading`, `empty`, and `selected`. Keep any distinction required by an external contract at the boundary.
