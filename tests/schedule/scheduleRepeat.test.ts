import { describe, expect, it } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

const words: Record<string, string> = {
  "Mobile.Discover.weekdaySun": "周日",
  "Mobile.Discover.weekdayMon": "周一",
  "Mobile.Discover.weekdayTue": "周二",
  "Mobile.Discover.weekdayWed": "周三",
  "Mobile.Discover.weekdayThu": "周四",
  "Mobile.Discover.weekdayFri": "周五",
  "Mobile.Discover.weekdaySat": "周六",
  "Mobile.Discover.scheduleRepeatCustomDay": "每{n}天重复",
  "Mobile.Discover.scheduleRepeatCustomWeek": "每{n}周的{weekday}重复",
  "Mobile.Discover.scheduleRepeatCustomMonth": "每{n}个月的{day}日重复",
  "Mobile.Discover.scheduleRepeatCustomYear": "每{n}年重复",
};

function interpolate(template: string, params: Map<string, string | number> | Record<string, string | number>): string {
  let text = template;
  const entries = params instanceof Map ? Array.from(params.entries()) : Object.entries(params);
  for (const [key, value] of entries) {
    text = text.split(`{${key}}`).join(`${value}`);
  }
  return text;
}

function loadRepeat() {
  return loadUtsClass(
    "utils/scheduleRepeat.uts",
    `({
      REPEAT_UNIT_DAY,
      REPEAT_UNIT_WEEK,
      REPEAT_UNIT_MONTH,
      REPEAT_UNIT_YEAR,
      scheduleRepeatCustomKey,
      scheduleRepeatParseCustom,
      scheduleRepeatLabel,
      scheduleRepeatDto,
      scheduleRepeatModeFromRule,
      scheduleRepeatMatchesDay,
    })`,
    {
      emptyI18nParams: () => ({}),
      getCurrentLanguage: () => "zh-CN",
      translateFn: (key: string, params: Map<string, string | number>) => interpolate(words[key] ?? key, params ?? {}),
      toI18nParams: (map: Map<string, string | number>) => map,
      CalendarRepeatDto: class {
        freq: string | null = null;
        interval: number | null = null;
        weekdays: number[] | null = null;
        setPos: number | null = null;
        untilDate: string | null = null;
      },
      CalendarRepeatFreqEnum: {
        DAILY: "DAILY",
        WEEKLY: "WEEKLY",
        MONTHLY: "MONTHLY",
        YEARLY: "YEARLY",
      },
    },
  );
}

describe("自定义重复", () => {
  const start = "2026-12-25";

  it("按天 / 周 / 月 / 年生成回显文案，周和月锚定开始日期", () => {
    const api = loadRepeat();
    expect(api.scheduleRepeatLabel(api.scheduleRepeatCustomKey(api.REPEAT_UNIT_DAY, 3), start)).toBe("每3天重复");
    expect(api.scheduleRepeatLabel(api.scheduleRepeatCustomKey(api.REPEAT_UNIT_WEEK, 2), start)).toBe("每2周的周五重复");
    expect(api.scheduleRepeatLabel(api.scheduleRepeatCustomKey(api.REPEAT_UNIT_MONTH, 4), start)).toBe("每4个月的25日重复");
    expect(api.scheduleRepeatLabel(api.scheduleRepeatCustomKey(api.REPEAT_UNIT_YEAR, 5), start)).toBe("每5年重复");
  });

  it("提交接口时写入对应 freq、interval，周规则带上开始日星期几", () => {
    const api = loadRepeat();
    const day = api.scheduleRepeatDto(api.scheduleRepeatCustomKey(api.REPEAT_UNIT_DAY, 3), start);
    expect(day.freq).toBe("DAILY");
    expect(day.interval).toBe(3);

    const week = api.scheduleRepeatDto(api.scheduleRepeatCustomKey(api.REPEAT_UNIT_WEEK, 2), start);
    expect(week.freq).toBe("WEEKLY");
    expect(week.interval).toBe(2);
    expect(week.weekdays).toEqual([5]);

    const month = api.scheduleRepeatDto(api.scheduleRepeatCustomKey(api.REPEAT_UNIT_MONTH, 4), start);
    expect(month.freq).toBe("MONTHLY");
    expect(month.interval).toBe(4);

    const year = api.scheduleRepeatDto(api.scheduleRepeatCustomKey(api.REPEAT_UNIT_YEAR, 5), start);
    expect(year.freq).toBe("YEARLY");
    expect(year.interval).toBe(5);
  });

  it("服务端 interval>1 回显为自定义 key，interval=1 仍走原固定选项", () => {
    const api = loadRepeat();
    expect(api.scheduleRepeatModeFromRule("DAILY", [], 0, 3)).toBe("custom:day:3");
    expect(api.scheduleRepeatModeFromRule("WEEKLY", [5], 0, 2)).toBe("custom:week:2");
    expect(api.scheduleRepeatModeFromRule("MONTHLY", [], 0, 4)).toBe("custom:month:4");
    expect(api.scheduleRepeatModeFromRule("YEARLY", [], 0, 5)).toBe("custom:year:5");
    expect(api.scheduleRepeatModeFromRule("DAILY", [], 0, 1)).toBe("daily");
    expect(api.scheduleRepeatModeFromRule("WEEKLY", [5], 0, 1)).toBe("weekly5");
  });

  it("本地展开按间隔命中周期日", () => {
    const api = loadRepeat();
    const dayKey = api.scheduleRepeatCustomKey(api.REPEAT_UNIT_DAY, 3);
    expect(api.scheduleRepeatMatchesDay(dayKey, start, 5, 12, 25, start)).toBe(true);
    expect(api.scheduleRepeatMatchesDay(dayKey, start, 1, 12, 28, "2026-12-28")).toBe(true);
    expect(api.scheduleRepeatMatchesDay(dayKey, start, 6, 12, 26, "2026-12-26")).toBe(false);

    const weekKey = api.scheduleRepeatCustomKey(api.REPEAT_UNIT_WEEK, 2);
    expect(api.scheduleRepeatMatchesDay(weekKey, start, 5, 1, 8, "2027-01-08")).toBe(true);
    expect(api.scheduleRepeatMatchesDay(weekKey, start, 5, 1, 1, "2027-01-01")).toBe(false);

    const monthKey = api.scheduleRepeatCustomKey(api.REPEAT_UNIT_MONTH, 2);
    expect(api.scheduleRepeatMatchesDay(monthKey, start, 5, 2, 25, "2027-02-25")).toBe(true);
    expect(api.scheduleRepeatMatchesDay(monthKey, start, 1, 1, 25, "2027-01-25")).toBe(false);

    const yearKey = api.scheduleRepeatCustomKey(api.REPEAT_UNIT_YEAR, 2);
    expect(api.scheduleRepeatMatchesDay(yearKey, start, 5, 12, 25, "2028-12-25")).toBe(true);
    expect(api.scheduleRepeatMatchesDay(yearKey, start, 6, 12, 25, "2027-12-25")).toBe(false);
  });
});
