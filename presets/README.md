# preset：内置的轻量装配

一个 preset 就是一组覆盖行，按需关掉或改写默认装配里的插件。

## 可用 preset

| 名字 | 用途 |
|---|---|
| `base` | 默认，不加载任何覆盖层，26 个插件全开 |
| `minimal` | 只留内核、模型与文件读写，关掉抓取与采集相关插件 |

```bash
dsh --profile minimal          # 交互模式，精简装配
dsh --profile minimal --dump-config   # 只看合并结果
```

## 写法

覆盖行与 `cordis.yml` / `search.yml` 语法一致，同 `id` 整行替换，新 `id` 追加；
`disabled: true` 用来关掉某一行：

```yaml
- id: tool-web
  disabled: true
```

组合顺序：`cordis.yml` → `search.yml` → `presets/<名字>.yml` → `--patch`。
被 `disabled` 标记的行在组合结束后统一过滤，因此 preset 只是声明，不是分支。

## 为什么不做成「一套完整配置的副本」

复制一份完整装配，等于把 26 行维护两遍；改一个默认值要同步多处。
覆盖行的方式只有差异，读的人一眼能看出 preset 改了什么。
