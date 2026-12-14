"use client";

import * as React from "react";
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";

type RootProps = React.ComponentPropsWithoutRef<
  typeof ScrollAreaPrimitive.Root
> & {
  viewportClassName?: string;
};

export const ScrollArea = React.forwardRef<
  React.ElementRef<typeof ScrollAreaPrimitive.Root>,
  RootProps
>(({ className, viewportClassName, children, ...props }, ref) => (
  <ScrollAreaPrimitive.Root
    ref={ref}
    className={`relative overflow-hidden ${className ?? ""}`}
    {...props}
  >
    {/*
      Radix Viewport 内部会渲染一个 div[style*="display:table"]，
      会在垂直滚动区里把 text-ellipsis / min-w-0 / truncate 全部撑爆。
      用 [&>div]:!block + [&>div]:!min-w-0 强行改回 block 流，
      保证内部的 flex-1 min-w-0 + truncate 链路能正常工作。
    */}
    <ScrollAreaPrimitive.Viewport
      className={`h-full w-full rounded-[inherit] [&>div]:!block [&>div]:!min-w-0 ${viewportClassName ?? ""}`}
    >
      {children}
    </ScrollAreaPrimitive.Viewport>
    <ScrollBar />
    <ScrollBar orientation="horizontal" />
    <ScrollAreaPrimitive.Corner />
  </ScrollAreaPrimitive.Root>
));
ScrollArea.displayName = "ScrollArea";

export const ScrollBar = React.forwardRef<
  React.ElementRef<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>,
  React.ComponentPropsWithoutRef<
    typeof ScrollAreaPrimitive.ScrollAreaScrollbar
  >
>(({ className, orientation = "vertical", ...props }, ref) => (
  <ScrollAreaPrimitive.ScrollAreaScrollbar
    ref={ref}
    orientation={orientation}
    className={`flex touch-none select-none transition-opacity duration-150 data-[state=hidden]:opacity-0 ${
      orientation === "vertical"
        ? "h-full w-[3px] py-1"
        : "h-[3px] w-full flex-col px-1"
    } ${className ?? ""}`}
    {...props}
  >
    <ScrollAreaPrimitive.ScrollAreaThumb
      className={`relative flex-1 rounded-full bg-[rgba(155,155,170,0.45)] hover:bg-[rgba(120,120,140,0.7)] transition-colors ${
        orientation === "vertical" ? "w-[3px] mx-auto" : "h-[3px] my-auto"
      }`}
    />
  </ScrollAreaPrimitive.ScrollAreaScrollbar>
));
ScrollBar.displayName = "ScrollBar";
