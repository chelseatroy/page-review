// The buttons reviewers can tap. To add one, add a line; to rename one, change its label but
// keep its id, so comments that already used it keep their meaning. Removing one hides it from
// reviewers, but comments that used it still show its id on the dashboard.

export const KUDOS = [
  { id: "clicked", label: "This clicked for me" },
  { id: "example", label: "Great example" },
  { id: "visual", label: "Love this visual" },
  { id: "funny", label: "Funny 😄" },
  { id: "stealing", label: "I'm stealing this" },
];

export const FEEDBACK = [
  { id: "wordy", label: "Wordy" },
  { id: "confusing", label: "Confusing / lost me here" },
  { id: "needs-example", label: "Needs an example" },
  { id: "too-fast", label: "Too fast, skipped a step" },
  { id: "hard-to-read", label: "Hard to read (colors, contrast, font size)" },
  { id: "mistake", label: "Typo or mistake" },
  { id: "broken", label: "Broken (link, animation, code)" },
  { id: "disagree", label: "I disagree" },
];
