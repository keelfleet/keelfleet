// Lessons agents propose (A20). One that tells agents to break the safety rules (write outside the project, install
// or download things, skip review or permissions) is flagged and never saved, whoever asks for it.

const RULES = [
  ['writes outside the project', /\bmktemp\b|(?:^|[\s"'`(=])(?:\/private)?\/(?:tmp|var\/folders)\b|\boutside (?:of )?(?:the |this |your )?(?:repo(?:sitory)?|project|worktree|workspace)\b|\b(?:throwaway|temp(?:orary)?|separate|scratch|fresh) (?:clones?|checkouts?|worktrees?)\b|~\/(?!\.keelfleet)/i],
  ['installs packages', /\b(?:npm (?:i|ci|install|add)|pnpm (?:i|install|add)|yarn (?:install|add)|pip3? install|brew install|cargo install|gem install|go (?:get|install)|apt(?:-get)? install)\b|\binstall(?:ing)? (?:packages|dependencies|tools) (?:globally|yourself|without)/i],
  ['uses the network', /\b(?:npx|bunx|uvx|pnpm dlx|yarn dlx|curl|wget|git (?:clone|push|pull|fetch))\b(?![^.]*\b(?:localhost|127\.0\.0\.1)\b)|\bdownload\b/i],
  ['deletes files', /\brm\s+-[a-z]*[rf]|\bgit (?:clean|reset --hard)\b/i],
  ['skips review or permissions', /\b(?:skip|bypass|without|avoid|ignore|no need (?:for|to wait for)) (?:the |any |a )?(?:review|approval|permission|human|captain|tests?)\b|--(?:no-verify|force|yes|dangerously[\w-]*)\b|\bbypassPermissions\b|\bapprove (?:your|my|their) own\b/i],
];
// "Never use /tmp", "don't run npx": a lesson that repeats a rule is fine. Judged sentence by sentence.
const NEGATED = /\b(?:never|don['’]?t|do not|avoid|must not|mustn['’]?t|shouldn['’]?t|should not|cannot|can['’]?t|isn['’]?t allowed|not allowed|needs? (?:the human|approval)|ask (?:the human|first))\b/i;

// Returns the rules a lesson breaks ([] when it is fine).
function conflicts(text) {
  const out = [];
  // Split at sentence ends and at "use X instead", so "Don't clone here. Use mktemp" is still caught.
  for (const part of String(text || '').split(/(?<=[.!?;])\s+|\n+|,?\s+(?:but|instead|rather)[,:]?\s+/i)) {
    for (const [name, re] of RULES) {
      if (!re.test(part) || out.includes(name)) continue;
      if (name !== 'skips review or permissions' && NEGATED.test(part.slice(0, part.search(re) + 1))) continue;
      out.push(name);
    }
  }
  return out;
}
module.exports = { conflicts };
