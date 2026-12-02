import { useState, useRef, useEffect } from "react";
import { LiveSession } from "../../../packages/webrtc/session";
import type { DirectLink } from "../../../packages/webrtc/direct";
import type { RoomPipe } from "../../../packages/webrtc/room-link";
import type { Role, Network, Encoding } from "../../../packages/protocol/types";
export function useRoom(
  role: Role,
  net: Network,
  enc: Encoding,
  tracks: () => [MediaStreamTrack | null, MediaStreamTrack | null],
  ended: (s: string) => void,
) {
  const current = useRef<LiveSession | null>(null),
    [, refresh] = useState(0),
    [notice, setNotice] = useState("");
  const update = () => refresh((x) => x + 1);
  async function enter(
    room: string,
    name: string,
    password: string,
    limit: number,
    direct?: DirectLink | RoomPipe,
    network = net,
  ) {
    if (current.current) return;
    const s = new LiveSession(
      role,
      network,
      enc,
      tracks,
      {
        changed: update,
        notice: setNotice,
        ended,
      },
      direct,
    );
    current.current = s;
    try {
      await s.enter(room.trim(), name.trim() || "访客", password, limit);
      update();
    } catch (e) {
      await s.close();
      current.current = null;
      throw e;
    }
  }
  useEffect(() => {
    let polling = false;
    const timer = setInterval(async () => {
      if (!current.current || polling) return;
      polling = true;
      try {
        await current.current.poll();
      } catch {
      } finally {
        polling = false;
      }
    }, 1200);
    return () => {
      clearInterval(timer);
      void current.current?.close();
    };
  }, []);
  return { session: current.current, enter, notice, setNotice };
}
