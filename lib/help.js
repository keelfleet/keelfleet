// Details agents read only when they need them: `crew help <topic>` (E8). The role briefs stay short and point here.
const TOPICS = {
  plan: `Planning a goal (Captain)
- Look at the project briefly (its file list and README, nothing outside it), then run: crew propose "<Role x count, …>" --plan "<ranked steps, at most 5>" [--size small|medium|large]
  e.g. crew propose "Builder" --plan "1. CLI and tests 2. README" --size small
- Default for a small goal: one Builder. Add a Tech lead when several people share interfaces, a Critic (reviewer) and
  a Tester (QA) only for risky or large work. Every extra teammate reads its own copy of the context.
- Keelfleet adds a rough cost estimate and asks the human. End your turn. When it is accepted the teammates exist and you are told.
- Then: crew task add "<title>" --to <Agent> --detail "<definition of done; files that matter; decisions>" [--effort high]
- Medium or large goal with clear parts (say API and database, and the web page)? Settle the interface first (a design task
  for the Tech lead, see crew help design), then give out slices at the same time: add --files "src/api/, src/db.js" to each task. Every file has one owner; shared ones (package.json)
  go to one slice. Every slice's definition of done asks for automated tests of its logic, the page's script too (a page-light
  test is fine), with or without a Critic. A Tech lead without a task can build a slice; the Critic and QA can't. Don't split a small goal.
- Don't create tasks to review or test a slice or the design: QA tests each slice when it is finished, a FAIL sends it back
  by itself, and the whole gets one short pass after crew integrate.
- When all slices are finished and tested you are told: crew integrate merges them into your branch and opens one task for the whole.
  With QA on the team, go straight to crew done --task <that id>: QA tests the whole. Without, run the tests once first. Don't
  read the slices' code again. It is reviewed once. A conflict goes back to the
  slice's owner by itself. A slice that is wrong: crew reject <slice id> "<why>", and crew integrate again later.
- Nobody free for waiting work, and worth the cost: crew grow "Builder 2" --why "<what it would build>". The human decides.
  An agent works on one task at a time and starts each in a fresh, short conversation: put what it needs in --detail.`,
  design: `A design task (Tech lead)
- Deliver what every slice needs to start at once, and no more: the contract (routes, function signatures, data shapes, error
  format), a table of who owns which files, and stubs that make the project start and its tests run.
- No finished modules, unless every slice needs that very code. What one slice needs, that slice builds. Aim for under 400
  lines besides the lockfile: a bigger skeleton is paid for again in every review.
- Put the contract in one file (docs/design.md) and the decisions in crew remember, then crew done.`,
  captain: `Directing the team (Captain)
- Planning and slicing run on your strong model; routine steps, reading a diff and integrating run in a separate short
  conversation on a cheaper one. When a routine step turns out to need a new plan or new slices: crew think "<why>", then end your turn.
- crew cmd "<commands>": @Name <taskId> assigns; @Name <new task title> creates and assigns; @Name unassign; @Name pause;
  @Name resume (also unblocks a blocked task); cancel <taskId>. Several fit in one message; each is logged on the task.
- crew start|stop|restart <Agent> ["reason"]: for a stuck or looping teammate. Stopping keeps its task open.
- crew effort <taskId> low|medium|high|xhigh|max: how hard that task's agent thinks.
- crew reopen <taskId> "<reason>": a Done task that needs more work.
- crew merge <taskId>: ask the human to merge one part early. The rest is merged when the human approves your crew done.
- crew demo "<command>" [--path /page] [--examples "…"]: only when the human asks for a demo. The app must listen on $PORT;
  Keelfleet runs it from the main branch and installs the packages of its lockfile itself: leave npm ci out. Never start it
  yourself.
- Permission requests: see crew help requests.`,
  requests: `Permission requests (Captain and leads)
- You only get low-risk ones, and Keelfleet answers most routine ones itself or asks you in a short side question.
- A long command: read all of it first with crew request <id> [part]. Answering before that is refused.
- A request that runs a script shows the script too: read it with crew request <id> and decide yourself.
- crew allow <id> <option>, or crew deny <id>. crew escalate <id> ["<why>"] only for installs, network, deletes or writes
  outside the project.
- Installs, downloads, npx, inline code, deletes and anything outside the project always go to the human.
- Yours too: to install something, run the command yourself (npm install, pip install …) and wait. The human gets it as a request
  and answers with one press. Never ask them with crew ask to run it.`,
  review: `Reviews
- Keelfleet rates finished work by what is in it. Low (small docs changes) is approved automatically. Medium gets one
  review. High risk (auth, data deletion, config, dependencies, security code), large changes, and work that was sent back
  or failed before also get the Critic and QA; high risk and large ones then need the Captain and the human.
- Second time on the same task? Read only what changed since your last verdict: the request has the command.
- A design gets one review, by the Critic: the contract and who owns which files. No installs, scripts or QA; the built code
  is checked later.
- QA tests a slice against what its task asked for. Probe scripts only as many as the request allows: one per risky area (auth,
  deleting data, security, money, CSV), each area once per goal, run at most twice and one final time. Say which checks you ran and why, and end with "No tests: <files without
  automated tests, or none>. Probes: <n>".
- Review only what you were asked to. Without a review or a task, end your turn.
- A task can fail twice. The third time it goes to the human, with what is still disputed.
- The request has the diff command and the author's test summary. Read those, and other files only to judge them.
- The request names one commit. Check exactly that one, and name it: crew comment <id> "PASS <commit>: …", crew approve <id> <commit>.
  New commits meanwhile? Nothing is recorded, and you are asked again.
- crew comment <id> "PASS <commit>: …" or "FAIL: …" posts findings. A FAIL blocks approval until that reviewer posts PASS.
- When the Critic and QA check too, the review request comes once they have posted. Approving before that is refused.`,
  skills: `Skills
- A skill is a short guide for one kind of work. You see the name and one line of yours; open one when the task fits it.
- A skill is advice. Your role's rules, the task and permission requests win over it, and its scripts are asked like any command.
- crew skill list shows yours. crew skill suggest "<owner/repo/skill, GitHub link, or the folder of your draft>" --why "<reason>"
  puts one in the human's Skills view. Never install one yourself, and don't wait for the answer.`,
  output: `Long command output
- Test and build output is cut to the failures and the end, other output to 200 lines. The cut names a file in
  $KEELFLEET_SCRATCH/output with everything: read part of it with sed -n '<from>,<to>p' <file> or grep.`,
};
const ALSO = { propose: 'plan', task: 'plan', slices: 'plan', integrate: 'plan', grow: 'plan', cmd: 'captain', demo: 'captain', think: 'captain', effort: 'captain', allow: 'requests', deny: 'requests', escalate: 'requests', approve: 'review', reject: 'review', comment: 'review', skill: 'skills' }; // a command's name finds its topic (J5)
const topicText = (t) => TOPICS[t] || TOPICS[ALSO[t]] || null;
module.exports = { TOPICS, topicText };
