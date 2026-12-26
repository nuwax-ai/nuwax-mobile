# expandable-description

单行省略的描述。文字超出一行时，在省略号后显示无背景的「展开」；展开后显示全文和「收起」。

技能弹窗、专家弹窗的默认列表描述使用本组件。搜索里的简版描述仍保持单行省略。

## 用法

```uvue
<expandable-description :text="item.description" tone="skill" />
```

`tone` 取 `skill` 或 `expert`，只影响上边距和行高。

## 示例

发现页侧边栏打开「技能」或「专家」后即可看到默认列表。H5：`/m/` 进入发现页，打开侧边栏中的技能或专家。
