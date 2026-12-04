export function matchesPollSearch(poll, query) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const text = [poll.question, poll.category, poll.creator, ...(poll.choices || [])]
    .filter(Boolean).join(" ").toLocaleLowerCase();
  return terms.every((term) => text.includes(term));
}
