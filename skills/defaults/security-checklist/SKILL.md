---
name: security-checklist
description: Check inputs, sign-in, secrets, file and network access, dependencies. Use when a diff touches risky areas.
license: MIT
---
# Security checklist

Go through the parts the diff touches, and skip the rest. Read the code path from the outside in: where does a stranger's
value enter, and where does it end up?

- **Input**: checked on the server for type, length and range? Used in SQL, a shell command, HTML, a path or a regular
  expression only through the safe form (parameters, argument lists, escaping)?
- **Sign-in and rights**: every new route checks who is asking, and that this record is theirs? Passwords hashed with a slow
  hash? Sessions expire, and cookies are HttpOnly, Secure and SameSite?
- **Changing and deleting**: protected against a request from another site? Can one user delete or change another's data by
  trying ids? Is a delete limited to what was meant?
- **Money and numbers**: whole cents, no negative or huge values, rounding in one place?
- **Secrets**: none in code, tests, logs, error texts or the repository? Read from the environment?
- **Files**: names from users can't leave the folder (`..`, absolute paths, links)? Size and type limited? CSV cells that
  start with `=`, `+`, `-` or `@` made harmless on export?
- **Network**: does the code fetch an address a user chose? Are there timeouts? Does anything listen on more than localhost
  without a reason?
- **Dependencies**: a new one is needed, known, pinned in the lockfile, and runs no install script you can't explain?
- **Errors**: no stack traces, queries or paths shown to users?

For each problem give: file and line, what an attacker sends, what they get, the smallest fix. Rank it by what could really
happen here. "Could be better" is optional, not a FAIL.

Reading is enough for almost all of this. One small probe script per risky area, and only as many as the request allows.
Never attack anything but this project's own code on this computer.
