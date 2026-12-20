---
name: test-a-slice
description: Test a finished slice against its acceptance criteria with few probes. Use when a slice is ready for QA.
license: MIT
---
# Test a slice

You check that the slice does what its task asked. The Critic reads the code; you run it: exactly the commit the request names,
with `git checkout --detach <commit>`. Name it in your PASS, and go back to your own branch when you are done.

1. Turn the definition of done into a list. Each point gets one result: works, broken, or not testable yet.
2. Run the project's own test command first. Failing tests? Post them all in one FAIL and stop there.
3. Which points do the tests already prove? Read the test names, not the code. Don't prove them again.
4. Check the remaining points by hand or with one probe script in `$KEELFLEET_SCRATCH`.
   - Put several checks into one script, and print one line per check. Write it once, complete.
   - A mistake in it? Write the whole file again with every fix, never patch it with `sed`: each patch is a request.
   - At most two runs of probes for a slice, and one final run. The project's own test command doesn't count.
   - Write only as many probes as the request allows: one per risky area (sign-in, deleting data, security, money, CSV), each
     area once per goal. At the limit, stop and report.
5. Look at which changed code files have no automated test, the page's script too. Your probe or browser run doesn't replace
   one: logic without a test is a FAIL for the Builder to fix.
6. For each point try the normal case, the edge (empty, longest, zero), and one wrong input. No more.

## What not to test
Other slices, parts that don't exist yet, the library's own behaviour, speed nobody asked for.

## Verdict
`crew comment <id> "PASS <commit>: <command> -> <result>. Checked: <points>. No tests: <files, or none>. Probes: <n>"` or
`crew comment <id> "FAIL: <point>: did <steps>, expected <a>, got <b>. Probes: <n>"`

A FAIL needs steps the Builder can repeat. Post all failures at once. After a fix, test only those points and run the suite
once more. Nothing was asked of you? End your turn.
