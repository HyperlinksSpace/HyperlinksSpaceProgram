Эмиль, привет! Вот краткий технический roadmap по AI-инженерии.

Цель за 1–3 месяца: ученик сам собирает production-shaped вертикаль — ingest → hybrid retrieve → plan/router → generate → safe tools/intents → eval → deploy smoke. Резюме и поиск работы в этот план не входят.

Срок по умолчанию: 8 недель (~2 месяца), 15–20 ч/нед. Слабее база — те же milestone на 12 недель. Уже сильный backend — сжатие до 4–5 недель с урезанным capstone.

Метод: Lead by Example. Каждая неделя = рабочий код + короткий разбор «что сломалось / как измерили». Проверка на созвоне по контрактам и прод-симптомам, не по слайдам. LangChain не как старт: сначала руки (router → retrieve → generate), фреймворк потом опционально.

Порядок:

1) LLM API, токены, streaming, structured JSON.
Практика: POST /ask + POST /extract с валидацией схемы.
Проверка: демо двух эндпоинтов; ученик сам ломает JSON/timeout и показывает recovery.

2) Embeddings, chunking, базовый RAG + citations.
Практика: корпус 15–50 реальных доков; 20 golden Q→source.
Проверка: hit@k скриптом; 5 blind-промптов от меня; когда RAG должен отказать.

3) Hybrid (keyword + dense), route-then-retrieve; память отдельно от корпуса.
Практика: сравнение keyword / dense / hybrid; роутер retrieve | direct | tool | refuse.
Проверка: таблица recall/latency; adversarial (опечатки, «ignore docs», пустой индекс).

4) Tool/intent слой без framework-lock.
Практика: 4–6 схем; allowlist; UI-actions[]; опасные операции только с confirm.
Проверка: невалидные args не исполняются; 3 intent e2e + 1 отказ.

5) Hybrid composer: дешёвый planner + cloud generate; Auto-лестница.
Практика: Auto / local-only / pinned model; degrade при падении sidecar/ключа.
Проверка: 10 промптов — качество + cost/latency; kill-тесты.

6) Evals и регрессия.
Практика: 40–50 goldens; CLI --verify; логи route/retrieve/model/latency.
Проверка: я гоняю --verify на чистом clone; порог или явный baseline→delta.

7) Serving + smoke.
Практика: FastAPI (или аналог), health/status, деплой, README reproduce.
Проверка: 3 smoke на публичный URL; 15 мин — поднять локально только по README.

8) Capstone hardening.
Практика: сшивка всего + injection/secrets basics.
Проверка: live 45–60 мин — happy path → сломанный env → цифры eval + 1–2 стр. design note.

Итог (definition of done):
— публичный demo URL + репо без секретов
— hybrid RAG + router/plan + safe actions + хотя бы один degrade path
— eval-отчёт с последнего коммита
— ученик объясняет каждый hop без слайдов

Ready, если зелёные: retrieval script, cited answers, validated intents, --verify, deploy smoke, ownership на созвоне.

Опора на мой путь: тот же класс задач, что в Hyperlinks Space / TinyModel — hybrid FAQ RAG, JSON intent router, sidecar POST /v1/plan, Universal Brain, transmitter (auto / Tiny Model / fixed), safe actions[] для UI, golden ub_eval_runner, verify-gates. Ученик строит свой репо; мои публичные репо — как эталон и разбор, не как «посидел рядом».

Готов созвониться и пройти roadmap live, либо сразу разобрать, как встроить его в ваш процесс по Go/фронту (те же gate’ы: демо → контракт → smoke).
