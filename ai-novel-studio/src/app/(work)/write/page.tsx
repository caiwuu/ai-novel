import { Suspense } from "react";
import { WriteShell } from "./WriteShell";

export default function WritePage() {
  return (
    <Suspense
      fallback={
        <div className="flex-1 flex items-center justify-center text-text-mute text-[13px]">
          正在加载工作区…
        </div>
      }
    >
      <WriteShell />
    </Suspense>
  );
}
