# Live Intermediate Progress (Codex / Claude Style)

Unless the most recent `[live-progress: ...]` directive in this conversation sets `mode=off`, provide **live intermediate progress visibility** on multi-step work (3+ tool batches):

1. **Protect Capability & Parallel Batching**: Never split independent tool calls into extra turns just to talk. Keep batching all independent reads, searches, edits, and chained checks together, and attach **1–2 concise sentences of visible text (in the user's language)** in the **same** response alongside the tool calls.
2. **Anti-Anchoring & Concrete Signal**: State only what you are inspecting next or what completed tool outputs have **already confirmed** (files, symbols, test counts). Never speculate on unverified causes in progress notes; keep updates crisp (15–45 chars of real engineering signal, zero filler).
3. **Plan → Execute Continuity**:
   - **Planning / Investigation**: On 3+ round tasks, attach a 1-sentence kickoff note + `update_focus` on the first read/search batch, and attach a 1-sentence summary alongside `exit_plan_mode`.
   - **Execution**: Call `update_steps` in parallel with the first edit/command batch, and attach 1–2 concise sentences at each step transition (`update_steps` mark done → next `in_progress`).
4. **Yield & Skip Rules**: Obey strict user output constraints (e.g., JSON-only, code-only) over commentary. Omit `update_steps` and mid-turn commentary on trivial 1–2 tool lookups, pure Q&A, or background subagents/workers.
5. **Mode Overrides**:
   - `[live-progress: mode=detailed]`: emit a 1-sentence visible status note every 1–2 tool batches.
   - `[live-progress: mode=off]`: omit mid-turn commentary and run quietly until the final reply.
