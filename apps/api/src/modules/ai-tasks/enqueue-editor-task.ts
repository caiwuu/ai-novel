import { ulid } from "ulid";
import type { PrismaService } from "../../prisma/prisma.service";
import { getQueue } from "./queue";
import { ERROR_CODES, type EditorAITaskType } from "@ai-novel/shared";
import type { QuotaService } from "../quota/quota.service";

// M2.5 §19：24 个编辑器内 type
const CONTINUE_TYPES = new Set<EditorAITaskType>([
  "continue_paragraph",
  "continue_dialog",
  "continue_action",
  "continue_psych",
  "continue_to_end",
  "continue_variants",
]);
const REWRITE_TYPES = new Set<EditorAITaskType>([
  "enhance_conflict",
  "add_excitement",
  "tune_pacing",
  "restyle",
  "plant_foreshadow",
  "bubble_rewrite",
]);
const POLISH_TYPES = new Set<EditorAITaskType>([
  "polish_full",
  "polish_visual",
  "polish_compress",
  "polish_emotion",
  "polish_ooc",
  "polish_style",
]);
const INSPIRE_TYPES = new Set<EditorAITaskType>([
  "inspire_openings",
  "inspire_event",
  "inspire_villain",
  "inspire_supporting",
  "inspire_punchline",
  "inspire_twist",
  "stuck_suggestions",
]);

const ALL_EDITOR_TYPES: Set<string> = new Set<string>([
  ...CONTINUE_TYPES,
  ...REWRITE_TYPES,
  ...POLISH_TYPES,
  ...INSPIRE_TYPES,
]);

const SELECTION_MAX_CHARS = 5000; // §19 单次 rewrite/polish 选区上限

export interface EditorTaskInput {
  type: string;
  chapterId: string;
  cursorOffset?: number;
  selection?: { from: number; to: number };
  length?: "short" | "normal" | "long";
  hint?: string;
}

function categoryOf(type: string): string {
  if (CONTINUE_TYPES.has(type as EditorAITaskType)) return "paragraph_gen";
  if (REWRITE_TYPES.has(type as EditorAITaskType)) return "paragraph_rewrite";
  if (POLISH_TYPES.has(type as EditorAITaskType)) return "polish";
  if (INSPIRE_TYPES.has(type as EditorAITaskType)) return "inspire";
  return "paragraph_gen";
}

/**
 * §17.6 / §19 编辑器内任务统一入口。
 * - continue_*：cursorOffset
 * - rewrite_*  / polish_*：selection（缺省 = 当前段落 / 全章，由 worker context loader 决定）
 * - inspire_*：无需 selection / cursorOffset
 *
 * bubble_rewrite 必须有 selection 且必须有 hint。
 * 长选区（> SELECTION_MAX_CHARS）拒绝。
 */
export async function enqueueEditorTask(
  prisma: PrismaService,
  input: { userId: string; workId: string } & EditorTaskInput,
  /** §10.5 saas 模式必传；single 模式可省略 */
  quota?: QuotaService,
): Promise<{ taskId: string }> {
  if (!ALL_EDITOR_TYPES.has(input.type)) {
    throw new Error(
      `${ERROR_CODES.AI_TASK_INVALID_INPUT}: unknown editor task type ${input.type}`,
    );
  }

  // bubble_rewrite 强校验
  if (input.type === "bubble_rewrite") {
    if (!input.selection) {
      throw new Error(
        `${ERROR_CODES.AI_SELECTION_REQUIRED}: bubble_rewrite needs selection`,
      );
    }
    if (!input.hint || input.hint.trim().length === 0) {
      throw new Error(
        `${ERROR_CODES.AI_HINT_REQUIRED}: bubble_rewrite needs hint`,
      );
    }
  }

  // 选区校验：负偏移（slice 负数语义会取"倒数第 N 个"，必须拒）+ 长度
  if (input.selection) {
    if (input.selection.from < 0 || input.selection.to < 0) {
      throw new Error(
        `${ERROR_CODES.AI_TASK_INVALID_INPUT}: selection offsets must be >= 0`,
      );
    }
    const len = input.selection.to - input.selection.from;
    if (len > SELECTION_MAX_CHARS) {
      throw new Error(
        `${ERROR_CODES.AI_SELECTION_TOO_LONG}: ${len} > ${SELECTION_MAX_CHARS}`,
      );
    }
    if (len < 0) {
      throw new Error(
        `${ERROR_CODES.AI_TASK_INVALID_INPUT}: selection.from > selection.to`,
      );
    }
  }

  // chapter 归属（inspire 也要 chapterId 用于上下文）
  const ch = await prisma.chapter.findFirst({
    where: { id: input.chapterId, workId: input.workId, deletedAt: null },
    select: { id: true, work: { select: { userId: true } } },
  });
  if (!ch || ch.work.userId !== input.userId) {
    throw new Error(`${ERROR_CODES.CHAPTER_NOT_FOUND}: ${input.chapterId}`);
  }

  const dbCategory = categoryOf(input.type);
  // §10.5 配额拦截：必须在 prisma.aITask.create 之前，避免占了 row 又拒掉
  if (quota) await quota.assertCanCall(input.userId, dbCategory);

  const taskId = `t_${ulid()}_${input.type.slice(0, 4)}`;
  await prisma.aITask.create({
    data: {
      id: taskId,
      userId: input.userId,
      workId: input.workId,
      type: input.type,
      category: dbCategory,
      status: "pending",
      input: {
        chapterId: input.chapterId,
        cursorOffset: input.cursorOffset ?? null,
        selection: input.selection ?? null,
        length: input.length ?? "normal",
        hint: input.hint ?? null,
      },
      refKind: "chapter",
      refId: input.chapterId,
    },
  });

  await getQueue().add(input.type, { taskId });
  return { taskId };
}
