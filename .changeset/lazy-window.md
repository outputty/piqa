---
"@outputty/piqa": patch
---

A session that asks no question loads neither the window (glimpseui) nor its page renderer (highlight.js, marked): both are imported at the session's first question, or when it resumes a stored set, which saves about 90 MB in each idle pi session.
