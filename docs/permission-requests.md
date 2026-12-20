# What agents ask permission for

The requests from two real runs of Keelfleet (a temperature converter built by two agents, and a bookmarks web app built by five), rated with the rules before and after the change that came out of them. 57 requests in all.

| What was asked | Requests | Now runs by itself | Still asks |
| --- | --- | --- | --- |
| Reading files and git history | 16 | 15 | 1 |
| Running the tests | 12 | 8 | 4 |
| Running a script of its own | 7 | 2 | 5 |
| Merging teammates' branches | 6 | 3 | 3 |
| Writing a file or script in one command | 4 | 0 | 4 |
| Starting the app, or calling it on localhost | 4 | 1 | 3 |
| Installing packages | 3 | 0 | 3 (you) |
| Throwing work away (`git branch -D`, `git checkout … -- src`) | 2 | 0 | 2 (you) |
| Looking at processes and ports | 2 | 2 | 0 |
| Committing to its own branch | 1 | 0 | 1 |
| **Total** | **57** | **31** | **26** |

A request with several parts is counted once, under its riskiest or main part; one part that needs an answer makes the whole chain ask. Four of the 26 were saved cut off at 4,000 characters, so they couldn't be rated again; such commands are now kept whole. Most scripts that still ask start the app, reach for a file Keelfleet couldn't read afterwards, or build a path at run time.

## Expected saving

In the five-agent run, teammates answered 37 of the 52 requests, each in their own conversation. An average step cost the Captain about 129,000 tokens ($0.068) and the Architect about 106,000 ($0.028), because the whole conversation is read again. That puts the answers at roughly 4.2 million tokens and $1.70, of 12.2 million and $7.26.

With these rules 12 of those 37 would still be asked, now in a short separate run of one to two thousand tokens plus the command. The expected saving is about 4 million tokens and $1.60 for a run like that one: a third of its tokens and a fifth of its cost. This is an estimate from averages, not a measurement; [benchmark.md](benchmark.md) holds the measured numbers.

The same run showed "no task" as 42% of the cost. Most of that was mislabelled work: a task begun and finished in a single turn was booked to nobody ($2.33 of $3.07). That is fixed, so the Usage view now shows it under the task.
