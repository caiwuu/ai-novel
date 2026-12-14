/** 体检问题分类的中文名（/analyze 与右栏共用） */
export const ISSUE_CATEGORY_LABEL: Record<string, string> = {
  ooc: "角色行为偏离设定",
  rule_break: "违反世界规则",
  foreshadow_lost: "伏笔遗失",
  pacing_low: "节奏偏慢",
  dialog_overflow: "对话过多",
  core_drift: "内核漂移",
  excitement_lack: "缺少兑现时刻",
  goal_unclear: "本章目标不清",
  timeline_break: "时间线断裂",
  pov_break: "视角越界",
};

export function issueCategoryLabel(c: string): string {
  return ISSUE_CATEGORY_LABEL[c] ?? c;
}
