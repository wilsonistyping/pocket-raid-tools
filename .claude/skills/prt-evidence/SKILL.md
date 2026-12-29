---
name: prt-evidence
description: Investigate missing or repeated combat events, disputed performance numbers and claims about what a regression test covers in Pocket Raid Tools.
---

Use the evidence for the claim in question.

- **Combat logs.** Trace a missing event from report spell ID through the query filter to its displayed row. Check variants across forms and patches. Compare source, target and event type before merging nearby timestamps. Count presses and applications separately.
- **Performance.** Match the measured bundle to the revision that shipped. Keep runs from discarded experiments separate. Check the requested percentile for each interaction and supported workload. Mark gaps as unmeasured.
- **Regression coverage.** Identify the action the test takes and the observation that would fail. A second entry point or a similar end state can take a different path. When execution is in scope, break just that behavior in an isolated copy and confirm the test fails for that reason.
