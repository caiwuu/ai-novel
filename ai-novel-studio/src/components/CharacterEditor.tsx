"use client";

import { useEffect, useState } from "react";
import { apiCharacters, type CharacterSummary } from "@/lib/api";
import { DiscardConfirm } from "@/components/ui/discard-confirm";
import { formatApiError } from "@/lib/format-error";
import { ROLE_DECOR } from "@/lib/format";
import type {
  CharacterRoleType,
  CreateCharacterInput,
} from "@ai-novel/shared";

const ROLE_OPTIONS: CharacterRoleType[] = [
  "hero",
  "heroine",
  "ally",
  "villain",
  "mystery",
  "other",
];

const LIMITS = {
  name: 80,
  intro: 1000,
  desire: 500,
  flaw: 500,
  arc: 1000,
  alias: 40,
} as const;

interface FormState {
  name: string;
  roleType: CharacterRoleType;
  age: string;
  aliases: string[];
  intro: string;
  desire: string;
  flaw: string;
  arc: string;
}

function emptyForm(): FormState {
  return {
    name: "",
    roleType: "other",
    age: "",
    aliases: [],
    intro: "",
    desire: "",
    flaw: "",
    arc: "",
  };
}

function formFromCharacter(c: CharacterSummary): FormState {
  return {
    name: c.name,
    roleType: c.roleType,
    age: c.age != null ? String(c.age) : "",
    aliases: [...c.aliases],
    intro: c.intro ?? "",
    desire: c.desire ?? "",
    flaw: c.flaw ?? "",
    arc: c.arc ?? "",
  };
}

/**
 * 通用人物表单：mode=create 时调 apiCharacters.create，mode=edit 时调 update。
 * onSaved 回调把后端返回的 CharacterSummary 上抛，让父组件刷新列表 / 选中。
 */
export function CharacterEditorDialog({
  mode,
  workId,
  initial,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  workId: string;
  initial?: CharacterSummary;
  onClose: () => void;
  onSaved: (c: CharacterSummary) => void;
}) {
  const [baseline] = useState<FormState>(() =>
    initial ? formFromCharacter(initial) : emptyForm(),
  );
  const [form, setForm] = useState<FormState>(baseline);
  const [aliasDraft, setAliasDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 表单里有 4 个 textarea（简介 1000 / 欲望 500 / 缺陷 500 / 弧光 1000），
  // 点遮罩是 modal 上最容易误触的动作，丢一整份输入不可撤销
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const dirty = !sameForm(form, baseline) || aliasDraft.trim().length > 0;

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

  const addAlias = () => {
    const v = aliasDraft.trim();
    if (!v) return;
    if (v.length > LIMITS.alias) {
      setError(`别名长度不能超过 ${LIMITS.alias} 字`);
      return;
    }
    if (form.aliases.includes(v)) {
      setAliasDraft("");
      return;
    }
    setForm((prev) => ({ ...prev, aliases: [...prev.aliases, v] }));
    setAliasDraft("");
    setError(null);
  };

  const removeAlias = (a: string) => {
    setForm((prev) => ({
      ...prev,
      aliases: prev.aliases.filter((x) => x !== a),
    }));
  };

  const submit = async () => {
    const name = form.name.trim();
    if (name.length === 0) {
      setError("姓名不能为空");
      return;
    }
    if (name.length > LIMITS.name) {
      setError(`姓名不能超过 ${LIMITS.name} 字`);
      return;
    }
    let age: number | null = null;
    if (form.age.trim().length > 0) {
      const n = Number(form.age);
      if (!Number.isFinite(n) || n < 0 || n > 1000 || !Number.isInteger(n)) {
        setError("年龄需为 0-1000 的整数");
        return;
      }
      age = n;
    }

    const intro = form.intro.trim();
    const desire = form.desire.trim();
    const flaw = form.flaw.trim();
    const arc = form.arc.trim();

    setSubmitting(true);
    setError(null);
    try {
      let saved: CharacterSummary;
      if (mode === "create") {
        // 新建时空字段直接不下发，让后端保持列默认值
        const payload: CreateCharacterInput = {
          name,
          roleType: form.roleType,
          aliases: form.aliases,
        };
        if (age !== null) payload.age = age;
        if (intro) payload.intro = intro;
        if (desire) payload.desire = desire;
        if (flaw) payload.flaw = flaw;
        if (arc) payload.arc = arc;
        saved = await apiCharacters.create(workId, payload);
      } else {
        // 编辑时必须显式发 null 才能清空：字段缺席会被 Prisma 当成"不修改"
        saved = await apiCharacters.update(initial!.id, {
          name,
          roleType: form.roleType,
          aliases: form.aliases,
          age,
          intro: intro || null,
          desire: desire || null,
          flaw: flaw || null,
          arc: arc || null,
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
      <div className="w-[560px] max-h-[90vh] flex flex-col bg-panel rounded-xl shadow-xl">
        <div className="px-5 pt-5 pb-3 border-b border-border-soft">
          <div className="text-[15px] font-semibold text-text">
            {mode === "create" ? "新建人物" : `编辑「${initial?.name}」`}
          </div>
          <div className="text-[12px] text-text-mute mt-0.5">
            姓名与角色类型为必填，其它字段稍后也可在详情中补全。
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
          {/* 姓名 */}
          <label className="block">
            <FieldLabel text="姓名" required count={form.name.length} max={LIMITS.name} />
            <input
              autoFocus
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submit();
                }
              }}
              disabled={submitting}
              maxLength={LIMITS.name}
              placeholder="如：苏离"
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 h-9 text-[13px] outline-none focus:border-brand"
            />
          </label>

          {/* 角色类型 */}
          <div className="block">
            <FieldLabel text="角色类型" required />
            <div className="mt-1 grid grid-cols-6 gap-1">
              {ROLE_OPTIONS.map((r) => {
                const active = form.roleType === r;
                const decor = ROLE_DECOR[r];
                return (
                  <button
                    type="button"
                    key={r}
                    onClick={() => update("roleType", r)}
                    disabled={submitting}
                    className={`h-9 rounded-md text-[12px] transition-colors ${
                      active
                        ? `${decor.tagColor} ring-1 ring-current`
                        : "bg-bg text-text-soft hover:bg-border"
                    } disabled:opacity-50`}
                  >
                    {decor.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 年龄 + 别名 */}
          <div className="grid grid-cols-5 gap-3">
            <label className="col-span-1 block">
              <FieldLabel text="年龄" />
              <input
                value={form.age}
                onChange={(e) => update("age", e.target.value)}
                disabled={submitting}
                type="number"
                min={0}
                max={1000}
                placeholder="—"
                className="mt-1 w-full bg-bg border border-border rounded-md px-3 h-9 text-[13px] outline-none focus:border-brand"
              />
            </label>
            <div className="col-span-4 block">
              <FieldLabel text="别名" hint={`${form.aliases.length} 项`} />
              <div className="mt-1 flex flex-wrap gap-1.5 items-center bg-bg border border-border rounded-md px-2 py-1.5 min-h-[36px]">
                {form.aliases.map((a) => (
                  <span
                    key={a}
                    className="inline-flex items-center gap-1 px-2 h-6 rounded bg-brand-soft text-brand text-[11.5px]"
                  >
                    {a}
                    <button
                      type="button"
                      onClick={() => removeAlias(a)}
                      disabled={submitting}
                      className="text-brand/60 hover:text-brand"
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  value={aliasDraft}
                  onChange={(e) => setAliasDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === ",") {
                      e.preventDefault();
                      addAlias();
                    } else if (
                      e.key === "Backspace" &&
                      aliasDraft.length === 0 &&
                      form.aliases.length > 0
                    ) {
                      removeAlias(form.aliases[form.aliases.length - 1]);
                    }
                  }}
                  onBlur={addAlias}
                  disabled={submitting}
                  maxLength={LIMITS.alias}
                  placeholder={form.aliases.length === 0 ? "回车 / 逗号添加" : ""}
                  className="flex-1 min-w-[80px] bg-transparent text-[12.5px] outline-none"
                />
              </div>
            </div>
          </div>

          {/* 简介 */}
          <label className="block">
            <FieldLabel text="人物简介" count={form.intro.length} max={LIMITS.intro} />
            <textarea
              value={form.intro}
              onChange={(e) => update("intro", e.target.value)}
              disabled={submitting}
              maxLength={LIMITS.intro}
              rows={3}
              placeholder="一两句话概括身份 / 出场状态 / 外形特征"
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 py-2 text-[12.5px] outline-none focus:border-brand resize-y"
            />
          </label>

          {/* 欲望 / 缺陷 / 弧光 */}
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <FieldLabel text="想要什么（欲望 / 目标）" count={form.desire.length} max={LIMITS.desire} />
              <textarea
                value={form.desire}
                onChange={(e) => update("desire", e.target.value)}
                disabled={submitting}
                maxLength={LIMITS.desire}
                rows={3}
                placeholder="他/她想要什么？"
                className="mt-1 w-full bg-bg border border-border rounded-md px-3 py-2 text-[12.5px] outline-none focus:border-brand resize-y"
              />
            </label>
            <label className="block">
              <FieldLabel text="内心缺陷" count={form.flaw.length} max={LIMITS.flaw} />
              <textarea
                value={form.flaw}
                onChange={(e) => update("flaw", e.target.value)}
                disabled={submitting}
                maxLength={LIMITS.flaw}
                rows={3}
                placeholder="阻碍他/她的内在弱点"
                className="mt-1 w-full bg-bg border border-border rounded-md px-3 py-2 text-[12.5px] outline-none focus:border-brand resize-y"
              />
            </label>
          </div>

          <label className="block">
            <FieldLabel text="成长弧线（从哪里走到哪里）" count={form.arc.length} max={LIMITS.arc} />
            <textarea
              value={form.arc}
              onChange={(e) => update("arc", e.target.value)}
              disabled={submitting}
              maxLength={LIMITS.arc}
              rows={3}
              placeholder="人物在故事中的成长/转变路径"
              className="mt-1 w-full bg-bg border border-border rounded-md px-3 py-2 text-[12.5px] outline-none focus:border-brand resize-y"
            />
          </label>
        </div>

        {/* 错误必须留在提交按钮旁边：放在可滚动区底部时，小屏上它会在视口外，
            用户只会觉得"点了没反应" */}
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
                ? "创建人物"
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
    a.name === b.name &&
    a.roleType === b.roleType &&
    a.age === b.age &&
    a.intro === b.intro &&
    a.desire === b.desire &&
    a.flaw === b.flaw &&
    a.arc === b.arc &&
    a.aliases.length === b.aliases.length &&
    a.aliases.every((x, i) => x === b.aliases[i])
  );
}

export function DeleteCharacterDialog({
  character,
  onClose,
  onDeleted,
}: {
  character: CharacterSummary;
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
      await apiCharacters.remove(character.id);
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
          删除人物「{character.name}」？
        </div>
        <div className="mt-2 text-[12.5px] text-text-soft leading-relaxed">
          删除后无法恢复。已写好的章节正文不会被改动，但
          <span className="text-text">
            TA 在关系图上的所有连线、以及出场统计会一并删除
          </span>
          。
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
