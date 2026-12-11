import json

p = "test/eval/thinking-levels-candidates.json"
d = json.load(open(p, encoding="utf-8"))
existing_ids = {it["id"] for it in d["items"]}
extra = [
    {"id": "M049", "hint": "medium:explain", "text": "解释一下这段代码为什么会死锁（贴了 30 行 Go 代码，两个 goroutine 交叉加锁），以及怎么改"},
    {"id": "M050", "hint": "medium:compare", "text": "自建 Prometheus 还是直接用云厂商的监控服务？我们 200 台服务器、5 人运维团队，给个对比"},
    {"id": "M051", "hint": "medium:structured", "text": "帮我起草一份项目周报：本周完成支付模块联调、修复 5 个线上 bug、下周开始灰度。要发到项目群里"},
    {"id": "M052", "hint": "medium:tools-1-2", "text": "帮我看下生产库慢查询日志里最频繁的三条 SQL，并分别给出优化建议"},
    {"id": "M053", "hint": "medium:modify", "text": "把这个 60 行的 React 类组件改成 hooks 写法，注意卸载时的副作用清理（贴了代码）"},
    {"id": "M054", "hint": "medium:explain", "text": "解释一下这段 Promise 并发限制代码的原理，以及它有什么问题（贴了 25 行）"},
    {"id": "M055", "hint": "medium:write-code", "text": "写个 bash 脚本：备份 /etc/nginx 打包上传 S3，失败重试三次并写日志"},
    {"id": "M056", "hint": "medium:structured", "text": "帮我们的 REST API 设计一套错误码规范：HTTP 状态映射、业务码分段、重试语义"},
    {"id": "M057", "hint": "medium:structured", "text": "帮我写一封给客户的延期告知邮件：项目推迟一周上线，语气专业、给出原因和补救措施"},
    {"id": "M058", "hint": "medium:compare", "text": "Redis 的 RDB 和 AOF 两种持久化，在我们这种写入密集的场景该选哪个？说清楚理由"},
]
added = 0
for it in extra:
    if it["id"] not in existing_ids:
        d["items"].append(it)
        added += 1
json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("added", added, "candidates now:", len(d["items"]))
