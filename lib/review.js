// H4: who may approve or reject a task at its current review stage. The same rules apply to both, so a
// reviewer can't send back a task that is waiting for someone else (the human, the manager, another reviewer).
// task: { agentId, status, stage, reviewerId }. reviewer: { id, level, roleKey }. nameOf(id): an agent's name, or null.
// Returns null when allowed, or { status, error }.
function reviewError(task, reviewer, action, nameOf = () => null) {
  if (task.agentId === reviewer.id) return { status: 403, error: 'You cannot review your own task.' };
  if ((task.builtBy || []).includes(reviewer.id)) return { status: 403, error: 'You built a part of this, so someone else reviews it.' };
  if (task.status === 'review' && ['integrate', 'integrated'].includes(task.stage)) { // a finished slice (lib/slices.js)
    if (action === 'reject' && reviewer.level === 'manager') return null;
    return { status: 409, error: action === 'reject' ? 'This is a slice of a bigger task. Post a FAIL comment on the integration task; the Captain sends the slice back.' : 'This is a slice of a bigger task: it is approved together with the others, once they are integrated.' };
  }
  if (task.status !== 'review') return { status: 409, error: `Task is "${task.status}", not waiting for review.` };
  if (task.stage === 'checks') return { status: 409, error: 'Keelfleet is still checking this task. Try again when it is routed.' };
  if (task.stage === 'human' || task.stage === 'merge') return { status: 403, error: 'This task is waiting for the human\'s approval.' };
  const other = task.reviewerId && task.reviewerId !== reviewer.id && nameOf(task.reviewerId);
  if (task.stage === 'reviewer' && other && reviewer.level !== 'manager') return { status: 403, error: `This task is waiting for ${other}'s review.` };
  if (task.stage === 'manager' && reviewer.level !== 'manager') return { status: 403, error: 'This task is waiting for the manager\'s final approval.' };
  if (reviewer.roleKey === 'reviewer' && task.stage === 'lead') return { status: 403, error: `As reviewer, post findings with crew comment; the tech lead gives first-level ${action === 'reject' ? 'review' : 'approval'}.` };
  return null;
}

// M13: which branch an approved merge goes into.
// - With no choice (into empty): the branch the agent started from (base), and only when that is what the main
//   folder has checked out; otherwise an error that offers the checked-out branch (canInto). Nothing surprising
//   happens without a choice.
// - With a choice (into): any local branch. The checked-out one is merged in the main folder; any other is merged
//   without switching your folder (Keelfleet uses a temporary worktree). branches: the project's local branches;
//   own: the agent's own branch, which can't be merged into itself.
// Returns { target, checkedOut } or { error, canInto }.
function mergeTarget({ base, current, into, name = 'This agent', branches = null, own = null }) {
  if (into) {
    if (own && into === own) return { error: `That is ${name}'s own branch. Pick the branch its work should go into.` };
    if (branches && !branches.includes(into)) return { error: `There is no branch called ${into} in the project.` };
    return { target: into, checkedOut: into === current };
  }
  if (!current || current === 'HEAD') return { error: 'The main project folder is not on a branch (detached HEAD). Check out a branch, or choose the branch to merge into.' };
  const want = base && base !== 'HEAD' ? base : current;
  if (want === current) return { target: current, checkedOut: true };
  return { error: `${name}'s work started from ${base}, but the main project folder has ${current} checked out. Choose ${base} to merge there without switching your folder, or merge into ${current}.`, canInto: current };
}

module.exports = { reviewError, mergeTarget };
