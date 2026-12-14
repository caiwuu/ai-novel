"use client";

/**
 * 未保存内容的二次确认，挂在编辑弹窗之上。
 *
 * 点遮罩是 modal 上最容易误触的动作，而人物 / 世界观编辑器里单次输入量都很大
 * （最大的「详细描述」上限 4000 字），无提示地丢弃整份表单是不可撤销的损失。
 * 这一层的遮罩点击只回到编辑器，不会连带把内容也丢掉。
 */
export function DiscardConfirm({
  onKeep,
  onDiscard,
}: {
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-black/30"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onKeep();
      }}
    >
      <div className="w-[360px] bg-panel rounded-xl shadow-xl p-5">
        <div className="text-[14px] font-semibold text-text">
          放弃未保存的修改？
        </div>
        <div className="mt-2 text-[12.5px] text-text-soft leading-relaxed">
          这份表单里的内容还没有保存，关闭后无法恢复。
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={onKeep}
            className="px-3 h-9 rounded-lg bg-bg hover:bg-border text-[12.5px] text-text-soft"
          >
            继续编辑
          </button>
          <button
            onClick={onDiscard}
            className="px-3 h-9 rounded-lg bg-danger hover:opacity-90 text-white text-[12.5px] font-medium"
          >
            放弃修改
          </button>
        </div>
      </div>
    </div>
  );
}
