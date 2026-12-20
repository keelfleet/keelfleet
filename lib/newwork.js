// When the human messages the Captain, is it new work (A10)? Then Keelfleet puts it on the board as a top-level
// task, so it is tracked like any other. Questions, answers, approvals and steering stay plain chat.
// The message starts (after "please", "can you", "next,"…) with a verb that asks for something to be made or changed.

const LEAD_IN = /^(?:(?:hi|hey|hello|ok(?:ay)?|great|good|thanks|thank you|perfect|nice|cool|now|next|then|also|and|so|captain|team|please|pls|kindly|new (?:task|project|work|feature)|task|feature|todo)\b[\s,:;.!–-]*)+/i;
const ASKS = /^(?:(?:can|could|would|will) (?:you|we|the team|someone)(?: please)?|i(?:'d| would)? (?:want|need|like)(?: (?:you|the team|us))?(?: to)?|we (?:want|need|should|must)(?: (?:you|the team))?(?: to)?|let(?:'s| us)|have (?:the team|someone|the builder)|get (?:the team|someone) to|your (?:next )?(?:task|job) is to|go ahead and|start (?:by )?|begin )\s*/i;
const WORK = /^(?:build|create|make|add|implement|develop|write|design|code|fix|refactor|rewrite|redesign|port|migrate|integrate|set ?up|convert|extend|improve|optimi[sz]e|support|replace|remove|rename|document|prototype|scaffold|generate|ship|update|upgrade|change|move|test|investigate|research|automate|deploy)(?:ing)?\b/i;
// "a Walmart orders API": the thing itself, after "I need" / "we want".
const THING = /^(?:a|an|another|some|the|new)\s+\S+/i;
const NOT_WORK = /^(?:make sure|create (?:a )?(?:demo|summary|status)|update me|write (?:me )?(?:a )?(?:summary|status|report back)|add (?:me|them|him|her) to|change of plans?|move on|test (?:it|this|that)\b.{0,20}$|fix (?:it|that|this)[.!]?$|make it so[.!]?$|support that|remove (?:it|that|this)[.!]?$)/i;

// Returns the task's title, or null when the message isn't new work.
function newWork(text) {
  const all = String(text || '').trim(); if (!all) return null;
  const first = all.split('\n').map((l) => l.trim()).find(Boolean).replace(/^[#>*\-\s]+/, '');
  let s = first.replace(LEAD_IN, ''); let wanted = false;
  for (let i = 0; i < 2; i++) { const m = ASKS.exec(s); if (!m) break; wanted = true; s = s.slice(m[0].length).replace(/^(?:please|now)\s+/i, ''); }
  if (NOT_WORK.test(s)) return null;
  const work = WORK.test(s) || (wanted && THING.test(s) && !/\b(?:demo|status|summary|update|answer|look|moment|break)\b/i.test(s));
  if (!work) return null;
  if (s.split(/\s+/).length < 2) return null;
  // The first sentence, without its full stop, capitalised.
  const title = s.split(/(?<=[a-z0-9)"'][.!?])\s+(?=[A-Z])/)[0].replace(/[.!?:]+$/, '').trim();
  const t = title.length > 120 ? `${title.slice(0, 117).replace(/\s+\S*$/, '')}…` : title;
  return t[0].toUpperCase() + t.slice(1);
}
module.exports = { newWork };
