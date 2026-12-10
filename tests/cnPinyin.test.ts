import { describe, expect, it } from "vitest";
import {
  cnPinyinFull,
  cnPinyinInitials,
} from "../utils/cn-pinyin.uts";

/**
 * 选人页拼音搜索的数据与算法契约。
 *
 * 表是按码点顺序铺开的长字符串，切分/偏移一旦错位就会整体串味（曾经出现过
 * 分段拼接丢分隔空格，导致「张」查出 jue），所以这里把常用字的读音钉死。
 */
describe("汉字拼音键", () => {
  it("全拼与首字母", () => {
    expect(cnPinyinFull("张三")).toBe("zhangsan");
    expect(cnPinyinInitials("张三")).toBe("zs");
    expect(cnPinyinFull("欧阳娜娜")).toBe("ouyangnana");
    expect(cnPinyinInitials("欧阳娜娜")).toBe("oynn");
  });

  it("表按码点偏移对齐（回归：分段拼接丢空格会整体错位）", () => {
    // 覆盖表首、表中、表尾与常见姓氏
    for (const [name, full] of [
      ["一", "yi"],
      ["张", "zhang"],
      ["李", "li"],
      ["王", "wang"],
      ["刘", "liu"],
      ["陈", "chen"],
      ["杨", "yang"],
      ["赵", "zhao"],
      ["黄", "huang"],
      ["周", "zhou"],
      ["龘", "da"],
    ] as [string, string][]) {
      expect(cnPinyinFull(name)).toBe(full);
    }
  });

  it("中英混排：英文连续段全拼保留、首字母只取首字符", () => {
    expect(cnPinyinFull("Tom Lee")).toBe("tomlee");
    expect(cnPinyinInitials("Tom Lee")).toBe("tl");
    expect(cnPinyinFull("李 Tom")).toBe("litom");
    expect(cnPinyinInitials("李 Tom")).toBe("lt");
  });

});
