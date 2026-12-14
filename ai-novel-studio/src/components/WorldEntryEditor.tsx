"use client";

import { useEffect, useState } from "react";
import { apiWorldEntries, type WorldEntrySummary } from "@/lib/api";
import { DiscardConfirm } from "@/components/ui/discard-confirm";
import { formatApiError } from "@/lib/format-error";
import { WORLD_CATEGORY_META, WORLD_CATEGORY_ORDER } from "@/lib/format";
import type { CreateWorldEntryInput, WorldCategory } from "@ai-novel/shared";

const LIMITS = {
  title: 80,
  summary: 500,
  desc: 4000,
  rule: 200,
} as const;

interface FormState {
  category: WorldCategory;
  title: string;
  summary: string;
  desc: string;
  rules: string[];
  pinned: boolean;
  forbidden: boolean;
  timelineYear: string;
}

function emptyForm(defaultCat: WorldCategory): FormState {
  return {
    category: defaultCat,
    title: "",
    summary: "",
    desc: "",
    rules: [],
    pinned: false,
    forbidden: false,
    timelineYear: "",
  };
}

function formFromEntry(e: WorldEntrySummary): FormState {
  return {
    category: e.category,
    title: e.title,
    summary: e.summary ?? "",
    desc: e.desc ?? "",
    rules: [...e.rules],
    pinned: e.pinned,
    forbidden: e.forbidden,
    timelineYear: e.timelineYear ?? "",
  };
}

/**
 * 通用世界观条目表单。
 * - mode=create：调 apiWorldEntries.create
 * - mode=edit：调 update；可清空字段显式发 null
 */
export function WorldEntryEditorDialog({
  mode,
  workId,
  defaultCategory,
  initial,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  workId: string;
  defaultCategory: WorldCategory;
  initial?: WorldEntrySummary;
  onClose: () => void;
  onSaved: (e: WorldEntrySummary) => void;
}) {
  const [baseline] = useState<FormState>(() =>
    initial ? formFromEntry(initial) : emptyForm(defaultCategory),
  );
  const [form, setForm] = useState<FormState>(baseline);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 「详细描述」上限 4000 字，是全项目最大的输入框，误触遮罩的代价太高
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const dirty = !sameForm(form, baseline);

  const requestClose = () => {
    if (submitting) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || submitting) return;
      if (confirmDiscard) {
        setConfirmDiscard(false);
        return;
      }
      if (dirty) {
        setConfirmDiscard(true);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submitting, onClose, dirty, confirmDiscard]);

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const setRule = (i: number, value: string) => {
    setForm((prev) => ({
      ...prev,
      rules: prev.rules.map((r, idx) => (idx === i ? value : r)),
    }));
  };

  const addRule = () => {
    setForm((prev) => ({ ...prev, rules: [...prev.rules, ""] }));
  };

  const removeRule = (i: number) => {
    setForm((prev) => ({
      ...prev,
      rules: prev.rules.filter((_, idx) => idx !== i),
    }));
  };

  const submit = async () => {
    const title = form.title.trim();
    if (title.length === 0) {
      setError("标题不能为空");
      return;
    }
    if (title.length > LIMITS.title) {
      setError(`标题不能超过 ${LIMITS.title} 字`);
      return;
    }
    const cleanRules = form.rules
      .map((r) => r.trim())
      .filter((r) => r.length > 0);
    const tooLong = cleanRules.find((r) => r.length > LIMITS.rule);
    if (tooLong) {
      setError(`单条规则不能超过 ${LIMITS.rule} 字`);
      return;
    }

    const summary = form.summary.trim();
    const desc = form.desc.trim();

    setSubmitting(true);
    setError(null);
    try {
      let saved: WorldEntrySummary;
      if (mode === "create") {
        const payload: CreateWorldEntryInput = {
          category: form.category,
          title,
          rules: cleanRules,
          pinned: form.pinned,
          forbidden: form.forbidden,
        };
        if (summary) payload.summary = summary;
        if (desc) payload.desc = desc;
        if (form.timelineYear.trim()) payload.timelineYear = form.timelineYear.trim();
        saved = await apiWorldEntries.create(workId, payload);
      } else {
        // 编辑时必须显式发 null 才能清空：字段缺席会被 Prisma 当成"不修改"
        saved = await apiWorldEntries.update(initial!.id, {
          category: form.category,
          title,
          rules: cleanRules,
          summary: summary || null,
          desc: desc || null,
          pinned: form.pinned,
          forbidden: form.forbidden,
          timelineYear: form.timelineYear.trim() || null,
        });
      }
      onSaved(saved);
    } catch (e) {
      setError(formatApiError(e, { fallback: "保存失败，请重试" }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="w-[600px] max-h-[90vh] flex flex-col bg-panel rounded-xl shadow-xl">
        <div className="px-5 pt-5 pb-3 border-b border-border-soft">
          <div className="text-[15px] font-semibold text-text">
            {mode === "create" ? "新建世界观条目" : `编辑「${initial?.title}」`}
          </div>
          <div className="text-[12px] text-text-mute mt-0.5">
            分类与标题为必填；规则按一条一行，AI 一致性检查会按规则逐条比对。
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
          {/* 分类 */}
          <div className="block">
            <FieldLabel text="分类" required />
            <div className="mt-1 grid grid-cols-5 gap-1.5">
              {WORLD_CATEGORY_ORDER.map((c) => {
                const meta = WORLD_CATEGORY_META[c];
                const active = form.category === c;
                return (
                  <button
                    type="button"
                    key={c}
                    onClick={() => update("category", c)}
                    disabled={submitting}
                    className={`h-9 rounded-md text-[12px] transition-colors ${
                      active
                        ? `${meta.color} ring-1 ring-current`
                        : "bg-bg text-text-soft hover:bg-border"
                    } disabled:opacity-50`}
                  >
                    {meta.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 标题 */}
          <label className="block">
            <FieldLabel
              text="标题"
              required
              count={form.title.length}
              max={LIMITS.title}
            />
            <input
              autoFocus
              value={form.title}
              onChange={(e) => update("title", e.target.value)}
              disabled={submitting}
              maxLength={LIMITS.title}
              placeholder={`例如：${form.category === "power" ? "破阵九境" : form.category === "race" ? "白衣阁" : form.category === "geo" ? "落星谷" : form.category === "rule" ? "禁咒不可逆" : "落星之夜"}`}
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 h-9 text-[13px] outline-none focus:border-brand"
            />
          </label>

          {/* 年代：时间线视图按它排序。历史类必显；其它分类已填过时也显示，免得改分类后值"消失" */}
          {(form.category === "history" || form.timelineYear) && (
            <label className="block">
              <FieldLabel text="年代" count={form.timelineYear.length} max={40} hint="时间线按它排序，如「三百年前」「断灵纪元 12 年」" />
              <input
                value={form.timelineYear}
                onChange={(e) => update("timelineYear", e.target.value)}
                disabled={submitting}
                maxLength={40}
                placeholder="例如：十年前 / 公元前 300 年 / 天启三年"
                className="mt-1 w-full bg-bg border border-border rounded-md px-3 h-9 text-[13px] outline-none focus:border-brand"
              />
            </label>
          )}

          {/* 一句话简介 */}
          <label className="block">
            <FieldLabel
              text="一句话简介"
              count={form.summary.length}
              max={LIMITS.summary}
              hint="列表卡片上展示"
            />
            <textarea
              value={form.summary}
              onChange={(e) => update("summary", e.target.value)}
              disabled={submitting}
              maxLength={LIMITS.summary}
              rows={2}
              placeholder="一句话讲清这个设定的核心"
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 py-2 text-[12.5px] outline-none focus:border-brand resize-y"
            />
          </label>

          {/* 详细描述 */}
          <label className="block">
            <FieldLabel
              text="详细描述"
              count={form.desc.length}
              max={LIMITS.desc}
              hint="供 AI 上下文检索"
            />
            <textarea
              value={form.desc}
              onChange={(e) => update("desc", e.target.value)}
              disabled={submitting}
              maxLength={LIMITS.desc}
              rows={5}
              placeholder="完整设定描述，可以包含背景、原理、后果、相关人物等"
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 py-2 text-[12.5px] outline-none focus:border-brand resize-y"
            />
          </label>

          {/* 规则列表 */}
          <div className="block">
            <FieldLabel
              text="硬性规则"
              hint={`${form.rules.length} 条 · 一致性检查按条比对`}
            />
            <div className="mt-1 space-y-1.5">
              {form.rules.map((r, i) => (
                <div key={i} className="flex items-start gap-2">
                  <span className="mt-2 w-5 text-[11px] text-text-mute text-center shrink-0">
                    {i + 1}.
                  </span>
                  <textarea
                    value={r}
                    onChange={(e) => setRule(i, e.target.value)}
                    disabled={submitting}
                    maxLength={LIMITS.rule}
                    rows={1}
                    placeholder="例如：踏入禁地者必死"
                    className="flex-1 bg-bg border border-border rounded-md px-3 py-1.5 text-[12.5px] outline-none focus:border-brand resize-none"
                  />
                  <button
                    type="button"
                    onClick={() => removeRule(i)}
                    disabled={submitting}
                    className="mt-1 w-7 h-7 rounded-md bg-bg hover:bg-danger/10 text-text-mute hover:text-danger text-[14px] disabled:opacity-50"
                    aria-label="删除规则"
                  >
                    ×
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={addRule}
                disabled={submitting}
                className="w-full h-8 rounded-md border border-dashed border-border text-[12px] text-text-mute hover:text-brand hover:border-brand transition-colors disabled:opacity-50"
              >
                + 添加规则
              </button>
            </div>
          </div>

          {/* 置顶 / 禁忌：新建时也能直接设，不必建完再编辑一次 */}
          {(
            <div className="space-y-2">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={form.pinned}
                  onChange={(e) => update("pinned", e.target.checked)}
                  disabled={submitting}
                  className="h-4 w-4 accent-brand"
                />
                <span className="text-[12.5px] text-text-soft">
                  置顶（AI 上下文优先注入此条目）
                </span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={form.forbidden}
                  onChange={(e) => update("forbidden", e.target.checked)}
                  disabled={submitting}
                  className="h-4 w-4 accent-[#ef4444]"
                />
                <span className="text-[12.5px] text-text-soft">
                  禁忌（红色标识；写作页右栏「禁忌」分组可快速翻阅）
                </span>
              </label>
            </div>
          )}

        </div>

        {/* 错误留在按钮旁边，别放进可滚动区底部——小屏上会滚出视口 */}
        {error && (
          <div className="px-5 pt-2 text-[12px] text-danger">{error}</div>
        )}

        <div className="px-5 py-3 border-t border-border-soft flex items-center justify-end gap-2">
          <button
            onClick={requestClose}
            disabled={submitting}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            onClick={submit}
            disabled={submitting}
            className="px-4 h-9 rounded-lg bg-brand hover:bg-brand-strong text-white text-[12.5px] font-medium disabled:opacity-60"
          >
            {submitting
              ? "保存中…"
              : mode === "create"
                ? "创建条目"
                : "保存修改"}
          </button>
        </div>
      </div>

      {confirmDiscard && (
        <DiscardConfirm
          onKeep={() => setConfirmDiscard(false)}
          onDiscard={onClose}
        />
      )}
    </div>
  );
}

function sameForm(a: FormState, b: FormState): boolean {
  return (
    a.category === b.category &&
    a.title === b.title &&
    a.summary === b.summary &&
    a.desc === b.desc &&
    a.pinned === b.pinned &&
    a.forbidden === b.forbidden &&
    a.timelineYear === b.timelineYear &&
    a.rules.length === b.rules.length &&
    a.rules.every((r, i) => r === b.rules[i])
  );
}

export function DeleteWorldEntryDialog({
  entry,
  onClose,
  onDeleted,
}: {
  entry: WorldEntrySummary;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 编辑弹窗有 Esc，删除框没有的话同一套弹窗里就是两种键盘行为
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submitting, onClose]);

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await apiWorldEntries.remove(entry.id);
      onDeleted();
    } catch (e) {
      setError(formatApiError(e, { fallback: "删除失败，请重试" }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="w-[440px] bg-panel rounded-xl shadow-xl p-5">
        <div className="text-[15px] font-semibold text-text">
          删除条目「{entry.title}」？
        </div>
        <div className="mt-2 text-[12.5px] text-text-soft leading-relaxed">
          删除后无法恢复；该条目不会再被 AI 一致性检查参考。
        </div>
        {error && <div className="mt-2 text-[12px] text-danger">{error}</div>}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            disabled={submitting}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft disabled:opacity-60"
          >
            取消
          </button>
          <button
            onClick={submit}
            disabled={submitting}
            className="px-3 h-9 rounded-lg bg-danger hover:opacity-90 text-white text-[12.5px] font-medium disabled:opacity-60"
          >
            {submitting ? "删除中…" : "删除"}
          </button>
        </div>
      </div>
    </div>
  );
}

function FieldLabel({
  text,
  required,
  count,
  max,
  hint,
}: {
  text: string;
  required?: boolean;
  count?: number;
  max?: number;
  hint?: string;
}) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-[12px] text-text-soft">
        {text}
        {required && <span className="text-danger ml-0.5">*</span>}
      </span>
      {count != null && max != null ? (
        <span
          className={`text-[10.5px] ${count >= max ? "text-danger" : "text-text-mute"}`}
        >
          {count}/{max}
        </span>
      ) : hint ? (
        <span className="text-[10.5px] text-text-mute">{hint}</span>
      ) : null}
    </div>
  );
}
