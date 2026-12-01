import { useRef } from "react";
import type { Rect, Source } from "../../../packages/protocol/types";
import { Field } from "../../../packages/ui/controls";
const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));
export function Region({
  source,
  rect,
  onChange,
}: {
  source: Source;
  rect: Rect;
  onChange: (r: Rect) => void;
}) {
  const outer = useRef<HTMLDivElement>(null),
    drag = useRef<{ x: number; y: number; rect: Rect; mode: string } | null>(
      null,
    );
  const { w, h } = source.display!;
  function xy(e: React.PointerEvent) {
    const b = outer.current!.getBoundingClientRect();
    return {
      x: clamp(Math.round(((e.clientX - b.left) * w) / b.width), 0, w),
      y: clamp(Math.round(((e.clientY - b.top) * h) / b.height), 0, h),
    };
  }
  return (
    <div className="region">
      <div
        className="map"
        ref={outer}
        style={{
          aspectRatio: w + "/" + h,
          backgroundImage: "url(" + source.thumbnail + ")",
        }}
        onPointerDown={(e) => {
          const p = xy(e);
          drag.current = {
            ...p,
            rect: { ...rect },
            mode: (e.target as HTMLElement).dataset.mode || "new",
          };
          outer.current!.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const p = xy(e),
            r = d.rect;
          if (d.mode === "move")
            onChange({
              ...r,
              x: clamp(r.x + p.x - d.x, 0, w - r.w),
              y: clamp(r.y + p.y - d.y, 0, h - r.h),
            });
          else if (d.mode === "size")
            onChange({
              ...r,
              w: clamp(p.x - r.x, 2, w - r.x),
              h: clamp(p.y - r.y, 2, h - r.y),
            });
          else {
            const x = clamp(Math.min(d.x, p.x), 0, w - 2),
              y = clamp(Math.min(d.y, p.y), 0, h - 2);
            onChange({
              x,
              y,
              w: clamp(Math.abs(d.x - p.x), 2, w - x),
              h: clamp(Math.abs(d.y - p.y), 2, h - y),
            });
          }
        }}
        onPointerUp={() => (drag.current = null)}
        onLostPointerCapture={() => (drag.current = null)}
      >
        <div
          className="selection"
          data-mode="move"
          style={{
            left: (100 * rect.x) / w + "%",
            top: (100 * rect.y) / h + "%",
            width: (100 * rect.w) / w + "%",
            height: (100 * rect.h) / h + "%",
          }}
        >
          <i data-mode="size" />
        </div>
      </div>
      <div className="grid four">
        {(["x", "y", "w", "h"] as const).map((key, i) => (
          <Field key={key} label={["左 X", "上 Y", "宽度", "高度"][i]}>
            <input
              type="number"
              value={rect[key]}
              onChange={(e) => {
                const n = Math.round(Number(e.target.value));
                const r = { ...rect };
                r[key] = clamp(
                  n,
                  key === "w" || key === "h" ? 2 : 0,
                  {
                    x: w - rect.w,
                    y: h - rect.h,
                    w: w - rect.x,
                    h: h - rect.y,
                  }[key],
                );
                onChange(r);
              }}
            />
          </Field>
        ))}
      </div>
      <small>坐标相对于此显示器左上角，单位为物理像素。</small>
    </div>
  );
}
