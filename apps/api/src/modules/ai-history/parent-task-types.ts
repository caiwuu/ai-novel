/**
 * 编排型父任务：它们自己不调用 LLM，只负责派发并等待子任务。
 *
 * worker 在收尾时会把所有 succeeded 子任务的 token / 成本聚合写回父任务行
 * （`aiTaskService.aggregateChildrenInto`），而子任务自己的值并不清零。
 * 所以任何"求和 / 计数"型统计都必须把父任务排除掉，否则同一次 LLM 调用会被算两遍，
 * 展示出来的成本约为真实账单的 2 倍。
 *
 * 这与配额侧是同一个口径：worker `markSucceeded({ skipQuota: true })` 正是对这三种类型
 * 跳过计费，由子任务各自累加。
 *
 * 注意：列表接口（/users/me/ai-tasks）**不**应用这个过滤——父任务是用户真实触发过的一次
 * 操作，浏览历史时该看得见，只是不该被计入用量与成本。
 */
export const PARENT_ORCHESTRATION_TYPES = [
  "onboard_seed_all",
  "analyze_full",
  "consistency_full",
] as const;

export function isParentType(type: string): boolean {
  return (PARENT_ORCHESTRATION_TYPES as readonly string[]).includes(type);
}

/** Prisma `where` 片段：只统计真正消耗了 LLM 的任务。 */
export const EXCLUDE_ORCHESTRATION_PARENTS: { type: { notIn: string[] } } = {
  type: { notIn: [...PARENT_ORCHESTRATION_TYPES] },
};
