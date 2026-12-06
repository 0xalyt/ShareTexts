---
name: theory-of-mind
description: Build every output (code, docs, PR text, handoffs) for whoever reads it next, assuming they only have what ships with it. Use before finishing any change another agent or person will pick up.
---

# Theory of mind

Before and after you build, answer:
1. Who reads this next: Garv, a later agent, a subagent, you in a new session?
2. When will they see it, and what context will they not have?
3. Does it make sense to them without this session's history?

Rules:
- Describe how the system works now, not how it got here. History and reasons go in commit messages and PR descriptions.
- Names, invariants, file layout and error messages should explain themselves.
- Re-read the result as the next reader and cut anything that only makes sense to someone who watched you edit (comments or tests about deleted code, "new"/"old" labels).
