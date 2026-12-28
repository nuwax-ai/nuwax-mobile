import { expect, it } from "vitest";
import {
  changeLocationShare, newLocationShare, shareClock, shareElapsed, shareMemberCount, shareTimeRange,
} from "@/utils/im/imLocationSharing";

it("参与者退出只移除自己，再加入时仍沿用原共享的时间", () => {
  const invite = newLocationShare(7, 1000, false);
  expect(shareMemberCount(invite)).toBe(2);
  const joined = changeLocationShare(invite, 7, "join", 3000)!;
  expect(shareMemberCount(joined)).toBe(3);
  expect(changeLocationShare(joined, 7, "join", 4000)).toBeNull();
  expect(changeLocationShare(joined, 7, "end", 4000)).toBeNull();
  const left = changeLocationShare(joined, 7, "leave", 5000)!;
  expect(shareMemberCount(left)).toBe(2);
  const rejoined = changeLocationShare(left, 7, "join", 7000)!;
  expect(shareClock(rejoined, 7000)).toBe("00:06");
  expect(shareClock(rejoined, 3662000)).toBe("01:01:01");
  expect(shareElapsed(rejoined, 0)).toBe(0);
});

it("发起人结束后冻结原卡，重新发起获得独立房间，迟到的旧操作无效", () => {
  const start = new Date(2026, 11, 18, 18, 12).getTime();
  const joined = changeLocationShare(newLocationShare(1, start, false), 1, "join", start)!;
  const left = changeLocationShare(joined, 1, "leave", start + 500)!;
  const ended = changeLocationShare(left, 1, "hostEnded", start + 480000)!;
  expect(ended.peakMembers).toBe(3);
  expect(shareMemberCount(ended)).toBe(0);
  expect(shareTimeRange(ended)).toBe("18:12–18:20");
  const now = start + 900000;
  expect(changeLocationShare(ended, 1, "join", now)).toBeNull();
  const next = changeLocationShare(ended, 1, "restart", now)!;
  expect(next).toMatchObject({ id: 2, owner: true, joined: true, startedAt: now });
  expect(changeLocationShare(next, 1, "end", now)).toBeNull();
  expect(changeLocationShare(next, 2, "restart", now)).toBeNull();
  expect(changeLocationShare(next, 2, "end", now + 1000)!.joined).toBe(false);
  expect(shareClock(ended, now)).toBe("08:00");
});
