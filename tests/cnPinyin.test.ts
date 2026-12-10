import { describe, expect, it } from "vitest";
import {
  cnHasHanzi,
  cnPinyinFull,
  cnPinyinFullSurname,
  cnPinyinInitials,
  cnPinyinInitialsSurname,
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

  it("空格、标点与 emoji 不进键", () => {
    expect(cnPinyinFull("张 三")).toBe("zhangsan");
    expect(cnPinyinFull("张三·李")).toBe("zhangsanli");
    expect(cnPinyinFull("😀张三")).toBe("zhangsan");
    expect(cnPinyinInitials("😀张三")).toBe("zs");
  });

  it("多音字姓氏：首字按姓氏读音另生成一份", () => {
    expect(cnPinyinFull("单雄")).toBe("danxiong");
    expect(cnPinyinFullSurname("单雄")).toBe("shanxiong");
    expect(cnPinyinInitialsSurname("单雄")).toBe("sx");
    expect(cnPinyinFullSurname("查三")).toBe("zhasan");
    expect(cnPinyinFullSurname("曾小贤")).toBe("zengxiaoxian");
    // 非姓氏多音字不受影响（「乐」作名字首字仍可读 yue，多一条命中路径不算错）
    expect(cnPinyinFull("乐乐")).toBe("lele");
  });

  it("只对含汉字的名字生成键（纯英文 / 账号走原有匹配）", () => {
    expect(cnHasHanzi("张三")).toBe(true);
    expect(cnHasHanzi("Tom Lee")).toBe(false);
    expect(cnHasHanzi("zhangsan")).toBe(false);
    expect(cnHasHanzi("")).toBe(false);
  });
});
