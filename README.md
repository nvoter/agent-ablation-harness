# Agent Ablation Harness

Headless-обвязка для экспериментов с агентом дополнения Java-кода на подмножестве JavaBench из 100 gold-валидированных задач. Агент вызывает OpenAI-совместимый Chat Completions API и редактирует целевой Java-класс через tool calls.

Бенчмарк, использовавшийся для экспериментов, расположен в репозитории [`javabench-remaster-gold`](../javabench-remaster-gold).

## Экспериментальный план

Выполняется полный факторный план `2⁴ = 16` конфигураций:

| Фактор | Значения | Примечание |
| --- | --- | --- |
| `fb` | `0`, `1` | доступ агента к обратной связи компилятора |
| `b` | `3`, `8` | максимальное число итераций агентного цикла |
| `mem` | `0`, `1` | память похожих изменений (QKV) |
| `rag` | `0`, `1` | добавление связанного контекста исходного кода |

Имена конфигураций имеют вид `fb1_b8_mem1_rag0`.

## Требования

- Node.js 20 или новее;
- Python 3.9 или новее;
- JDK 21;
- Maven;
- доступ к OpenAI-совместимому endpoint и API-ключ.

## Установка

Расположите оба репозитория рядом:

```text
lab/
├── javabench-remaster-gold/
└── agent-ablation-harness/
```

В корне `agent-ablation-harness` выполните:

```bash
cd bench
npm ci
cd ..
python3 -m venv .venv
source .venv/bin/activate
pip install -r bench/requirements.txt
```

Укажите расположение benchmark-репозитория и инструменты:

```bash
export BENCH_JAVABENCH_ROOT="../javabench-remaster-gold"
export BENCH_PYTHON="$PWD/.venv/bin/python"
export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
export BENCH_JAVA_HOME="$JAVA_HOME"
export PATH="$JAVA_HOME/bin:$PATH"
# The benchmark evaluator must match the clean, code-only protocol.
export BENCH_SKIP_CHECKSTYLE=1
export BENCH_TEST_TIMEOUT_SECONDS=600
```

## Настройка модели

По умолчанию используется OpenAI API и модель `gpt-5.4-nano`:

```bash
read -rs "BENCH_KEY?OpenAI API key: "
echo
export BENCH_API_KEY="$BENCH_KEY"
unset BENCH_KEY
```

При необходимости можно заменить endpoint и модель:

```bash
export BENCH_BASE_URL="https://example.org/v1/chat/completions"
export BENCH_MODEL="имя-модели"
```

## Проверка окружения

Перед полным экспериментом запустите:

```bash
node bench/run-ablation.js --check
node bench/run-ablation.js --probe
```

Первая команда проверяет 100 gold-валидированных задач, Java 21, Maven и Python. Вторая дополнительно проверяет API и корректность tool calling.

## Генерация и оценка

Задайте отдельную папку результатов:

```bash
export BENCH_RESULTS_DIR="$PWD/experiments/run-001"
```

Запуск только генерации:

```bash
node bench/run-ablation.js --generate-only
```

Запуск только оценки уже сгенерированных samples:

```bash
node bench/run-ablation.js --score-only
```

Чтобы оценивать уже полностью сгенерированные конфигурации параллельно с генерацией, в отдельном терминале:

```bash
node bench/score-ready.cjs
```

Для итоговой агрегации результатов:

```bash
node bench/aggregate-scores.cjs
```

Скрипт создаёт `report.md`, `report.csv` и `results.json` в `BENCH_RESULTS_DIR`.

## Чистый агент и датасет K/V

Для базового прогона без feedback, QKV-памяти, RAG и ограничения числа
model calls используется отдельный сценарий. Он сохраняет по одной записи на
задачу с ключом `K` (изменение) и после оценки добавляет `V` (компиляция и
тесты):

```bash
node bench/utils/run_agent.cjs \
  --output "$PWD/runs/gpt54nano-agent-unbounded-subset100/samples.jsonl"

node bench/utils/run_agent.cjs \
  --output "$PWD/runs/gpt54nano-agent-unbounded-subset100/samples.jsonl" \
  --score --without-checkstyle --test-timeout 600
```

Второй вызов создаёт рядом `score.json`, `kv.jsonl` и `memory_corpus.jsonl`.
Файлы результатов (`runs/`, `experiments/`, traces и API-ключи) намеренно не
входят в репозиторий; их следует архивировать вместе с `manifest.json` для
factorial-прогона либо `samples.jsonl.config.json` для чистого агента.

## Полезные утилиты

- `watch-responses.cjs` — показывает готовые checkpoint-ответы без остановки генерации;
- `score-ready.cjs` — оценивает завершённые конфигурации, не дожидаясь конца всего прогона;
- `summarize-score.cjs` и `summarize-all-scores.cjs` — выводят компактную сводку метрик;
- `aggregate-scores.cjs` — формирует финальную таблицу, условные эффекты feedback/budget и маржинальные эффекты QKV/RAG.
