---
name: browser-check
description: Check a web page headless at phone width, with keyboard and console errors. Use when the project has a web UI.
license: MIT
---
# Browser check

The project has browser tests of its own? Run those first. Otherwise use the browser Keelfleet found: its path is in
`$KEELFLEET_BROWSER`, so start `process.env.KEELFLEET_BROWSER` in your script, with a profile folder in `$KEELFLEET_SCRATCH`.
Empty? Then there is none: check the HTML and the routes with the project's test tools, and write "Browser check: skipped, no
browser" in your verdict. Never look for a browser on the computer, and don't install one.

One script that starts the app on a free port, opens the page headless and always stops both. Write all the checks into it
before the first run. To change it, write the whole file again, never patch it with `sed`. Two runs at most, and one final one.

## Check
- **Loads**: the page answers 200, its main content shows, and the console has no errors or failed requests.
- **Main path**: do the one thing the page is for, from start to finish. Reload: is the result still there?
- **Phone width**: 375 wide. Nothing is cut off, nothing scrolls sideways, buttons can be hit.
- **Keyboard**: Tab reaches every control in a sensible order, focus is visible, Enter and Escape do what people expect.
- **States**: empty list, an error from the server, a very long text.
- **Labels**: every input and icon button has a name a screen reader can say.
- **Text from users** shows as text: enter `<b>x</b>` and look for the characters.

Wait for something to appear, never for a fixed time. Take a picture only when you need to show a problem.

This counts as one probe script. Report it in the verdict with what you saw:
`PASS <commit>: browser check at 375 and 1280 px, 0 console errors, keyboard works. Probes: 1`.
For a FAIL name the width, the steps, and what was on the page.
