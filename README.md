# self-aware-app

Một runtime ứng dụng fullstack **tự sửa lỗi và tự phát triển**:

- **Tự sửa lỗi:** Observer đọc log và healthcheck, gom các lỗi giống nhau thành *incident*. Healer agent nhờ LLM viết bản vá kèm test tái hiện lỗi, chạy thử bản vá ở một cổng riêng, đạt yêu cầu mới đưa lên bản chạy thật.
- **Tự phát triển:** Control UI nhận yêu cầu bằng ngôn ngữ tự nhiên, LLM viết PRD để người duyệt và sửa, sau đó Builder agent viết code và test, kiểm tra, rồi đưa lên bản chạy thật.
- **Một image nhẹ:** gồm Bun và git (khoảng 100 MB). Database chọn bằng `DATABASE_URL`: SQLite trên PVC, Postgres hoặc MongoDB.

```
┌──────────────────────── Pod ────────────────────────┐
│ Supervisor (PID 1, supervisor/main.ts)              │
│  ├─ App process (:3000)  ← bun --hot /workspace     │
│  ├─ Candidate (:3001)    ← git worktree, bản vá thử │
│  ├─ Observer: log → incident, healthcheck           │
│  ├─ Healer:  incident → patch + test → promote      │
│  ├─ Builder: NL → PRD → code + test → promote       │
│  └─ Control UI (:7000)                              │
│ LLM gateway: Anthropic SDK | OpenAI-compatible      │
└──────── PVC: /workspace (git) + /data (DB) ─────────┘
```

## Luồng một thay đổi

1. LLM nhận toàn bộ source (các file text được git theo dõi) cùng nhiệm vụ, rồi trả về JSON `{summary, files[]}` chứa nội dung đầy đủ của từng file.
2. Supervisor tạo một **git worktree** mới từ `HEAD` và ghi các file vào đó.
3. Chạy `bun test` trên DB tách biệt `CANDIDATE_DATABASE_URL`, mặc định là SQLite trong bộ nhớ.
4. **Smoke run:** khởi động bản thử ở `:3001`, yêu cầu `/healthz` và `/` trả về bình thường và log không có lỗi.
5. Nếu đạt thì commit, rồi `git merge --ff-only` vào `/workspace`. App đang chạy với `bun --hot` sẽ tự nạp lại.
6. Nếu không đạt, output lỗi được gửi lại cho LLM. Tối đa `MAX_ATTEMPTS` lần.

Mỗi thay đổi là một commit, nên có thể revert ở tab **History**. PRD đã duyệt được lưu kèm code tại `docs/prd/`.

## Chạy local

Cần [Bun](https://bun.sh) ≥ 1.2 và git.

```bash
bun install && (cd app && bun install)
cp .env.example .env        # điền ANTHROPIC_API_KEY (hoặc cấu hình provider openai)
bun run dev
```

- Ứng dụng: http://localhost:3000
- Control UI: http://localhost:7000

Dữ liệu runtime nằm trong `.runtime/`, gồm `workspace/` (git repo của app đang chạy) và `data/`.

## Docker / Kubernetes

```bash
docker compose up --build                    # SQLite
docker compose --profile postgres up --build # kèm Postgres; đặt DATABASE_URL trong .env
```

Trên Kubernetes, xem `k8s/self-aware-app.yaml`: 2 PVC, `replicas: 1`, Control UI chỉ mở trong cluster (dùng `kubectl port-forward`).

## Cấu hình

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `LLM_PROVIDER` | `anthropic` | `anthropic` (Claude qua SDK chính thức) hoặc `openai` (GPT, vLLM, Ollama…) |
| `LLM_MODEL` | `claude-opus-5-5` khi dùng anthropic | Model sử dụng |
| `LLM_BASE_URL`, `LLM_API_KEY` | | Dùng cho provider `openai` |
| `ANTHROPIC_API_KEY` | | Dùng cho provider `anthropic` |
| `DATABASE_URL` | `sqlite://$DATA_DIR/app.db` | `sqlite://…`, `postgres://…`, `mongodb://…` |
| `CANDIDATE_DATABASE_URL` | `sqlite://:memory:` | DB dùng khi test bản vá |
| `CONTROL_TOKEN` | | **Bắt buộc khi deploy.** Header `x-control-token` |
| `AUTO_HEAL` | `true` | Tự động vá khi một lỗi lặp lại `HEAL_THRESHOLD` lần |
| `MAX_ATTEMPTS` | `3` | Số lần thử tối đa cho mỗi thay đổi |

## Cấu trúc

```
supervisor/          control plane, không bị LLM sửa
  main.ts            PID 1: seed workspace, chạy app, nối observer với healer
  process.ts         chạy và khởi động lại process app/candidate
  observer.ts        log ring buffer, gom lỗi theo signature, healthcheck
  workspace.ts       git: seed, worktree, promote, history, revert
  llm.ts             LLM gateway
  agents/            pipeline.ts (luồng chung), healer.ts, builder.ts, prompts.ts
  control.ts, ui/    Control UI và API
app/                 bản seed của ứng dụng, được copy vào /workspace ở lần chạy đầu
  server.ts, db.ts, public/, tests/, AGENTS.md (quy ước cho LLM)
```

## Bảo mật và giới hạn

- Control UI và các agent **chạy code do LLM sinh ra** bên trong pod, nên phải đặt `CONTROL_TOKEN` và không public cổng 7000.
- Process app không nhận được các secret của supervisor như API key LLM hay `CONTROL_TOKEN`.
- LLM **không được thêm npm dependency**, vì pod không chạy `bun install` lúc runtime.
- Toàn bộ source được gửi cho LLM, giới hạn bởi `CONTEXT_CHAR_LIMIT`. Khi app lớn hơn cần thêm bước chọn file liên quan.
- Chỉ chạy một replica, vì workspace là một git repo được sửa tại chỗ.
