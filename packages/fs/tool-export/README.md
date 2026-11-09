# @coridis/tool-export

面向模型的 `export_rows` 工具（消费 `ctx.fs`）。

| 参数 | 说明 |
|---|---|
| `rows` | 行数组，每行是「字段名 → 值」 |
| `path` | 输出路径，相对路径以 `fs-local` 的 `cwd` 为基准 |
| `format` | `csv`（默认）或 `json` |
| `columns` | 列顺序，省略时取第一行的键 |

CSV 以 UTF-8 BOM 开头——Excel 双击打开中文不乱码。含逗号、引号或换行的单元格会按
RFC 4180 加引号并转义。

落盘走 `ctx.fs.writeText`，由 provider 决定是否原子写（`fs-local` 是先写临时文件再改名）。
