// PlanAhead's look, carried over from the original web app (web/index.html).
export const colors = {
  bg: '#F4F5F8',
  panel: '#FFFFFF',
  panel2: '#F1F2F6',
  border: '#E6E8EE',
  inputBorder: '#C9CEDB',
  text: '#1C2026',
  muted: '#6B7280',
  accent: '#4457E0',
  accentDark: '#3344B8',
  accentSoft: '#EEF0FD',
  good: '#1F9D6F',
  goodSoft: '#E6F6EF',
  bad: '#D6455A',
  badSoft: '#FDECED',
  amber: '#B4720F',
  amberSoft: '#FEF3E4',
  purple: '#8033D4',
  purpleSoft: '#F5EDFE',
  blue: '#2F5BD0',
  blueSoft: '#EAF1FF',
};

export const font = {
  regular: undefined as string | undefined,
  bold: undefined as string | undefined,
};

export const typeColors: Record<string, { bg: string; fg: string }> = {
  task: { bg: colors.accentSoft, fg: colors.accent },
  meeting: { bg: colors.purpleSoft, fg: colors.purple },
  followup: { bg: colors.amberSoft, fg: colors.amber },
  calendar: { bg: colors.panel2, fg: colors.muted },
};

export const statusColors: Record<string, { bg: string; fg: string; label: string }> = {
  scheduled: { bg: colors.panel2, fg: colors.muted, label: 'Scheduled' },
  done: { bg: colors.goodSoft, fg: colors.good, label: 'Done' },
  not_done: { bg: colors.badSoft, fg: colors.bad, label: 'Not done' },
  no_answer: { bg: colors.amberSoft, fg: colors.amber, label: 'No answer' },
  needs_followup: { bg: colors.blueSoft, fg: colors.blue, label: 'Follow-up set' },
  meeting_set: { bg: colors.purpleSoft, fg: colors.purple, label: 'Meeting set' },
};
