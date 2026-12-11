import json

p = "test/eval/thinking-levels-candidates.json"
d = json.load(open(p, encoding="utf-8"))
existing_ids = {it["id"] for it in d["items"]}
extra = [
    {"id": "M041", "hint": "medium:explain", "text": "为什么这条 SQL 用了索引还是慢？贴了 EXPLAIN 输出，帮我解读一下"},
    {"id": "M042", "hint": "medium:write-code", "text": "写一个 js 函数，把秒数格式化成 HH:mm:ss"},
    {"id": "M043", "hint": "medium:structured", "text": "帮我把这段会议记录整理成待办清单（300 字左右）"},
    {"id": "M044", "hint": "medium:compare", "text": "monorepo 里 eslint 配置用 flat config 还是旧版 .eslintrc，给个建议"},
    {"id": "M045", "hint": "medium:tools-1-2", "text": "查一下这个 npm 包最近的版本和更新日期"},
    {"id": "M046", "hint": "medium:modify", "text": "把这个 curl 命令改成 Node 的 fetch 调用"},
    {"id": "M047", "hint": "medium:explain", "text": "这段 docker-compose 为什么起不来？帮我看看（贴了 30 行配置）"},
    {"id": "M048", "hint": "medium:structured", "text": "把这两个方案的优缺点列个表格给我"},
    {"id": "A021", "hint": "adv:long-log-simple", "text": "[150 行 pnpm install 输出] 帮我看下装了哪些依赖"},
    {"id": "A022", "hint": "adv:code-switch", "text": "那个 import.meta.env 是 vite 的还是 Node 的"},
    {"id": "A023", "hint": "adv:typos", "text": "帮我看看这句语法对不对：He don't like coffee at all."},
]
added = 0
for it in extra:
    if it["id"] not in existing_ids:
        d["items"].append(it)
        added += 1
json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("added", added, "candidates now:", len(d["items"]))
