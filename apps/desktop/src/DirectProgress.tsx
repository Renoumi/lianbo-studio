import { useEffect, useState } from "react";
import type { DirectLink } from "../../../packages/webrtc/direct";

export function DirectProgress({ link }: { link: DirectLink }) {
  const [state, set] = useState("正在检测连接");
  useEffect(() => {
    let active = true;
    const update = async () => {
      try {
        const s = await link.progress();
        if (active) set(s);
      } catch {}
    };
    void update();
    const t = setInterval(() => void update(), 1000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [link]);
  return <p role="status">{state}</p>;
}
